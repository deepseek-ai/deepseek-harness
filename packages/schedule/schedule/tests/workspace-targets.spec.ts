/** Stored creation targets that named their Workspace by a directory receive its id once per store. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { createRRuleScheduleRecord } from '../src/domain.ts'
import type { ScheduleId } from '../src/types.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { gatedScheduleBackend, harness, seededTask, seedTasks, storedUnit } from './harness.ts'

const roots: string[] = []
const contexts: Context[] = []
const NOW = Date.parse('2026-09-16T00:00:00.000Z')
/** A rule whose first occurrence lies a day ahead, so no delivery interferes. */
const RRULE = 'DTSTART:20260917T090000Z\nRRULE:FREQ=DAILY'
const SITE = '/work'

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** One stored row whose creation target holds `create`. */
function row(name: string, kind: 'new_once' | 'new', create: Record<string, string>) {
  const id = brandString<ScheduleId>(name)
  return [name, { record: createRRuleScheduleRecord(id, name, 'Do work', RRULE, NOW), target: { kind, create } }] as const
}

/**
 * Write a version 2 store and describe a Workspace registry over it.
 * @param rows - stored rows by id.
 * @param starting - ids of the Workspaces that start in `SITE`; `/missing` cannot be inspected, and no Workspace starts elsewhere.
 * @returns the file, its bytes, a Host opener, readers of the stored unit, the registry's path lookups, and the Host's observations.
 */
async function store(rows: readonly (readonly [string, unknown])[], starting: readonly string[] = ['project']) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-workspace-targets-'))
  roots.push(root)
  const file = join(root, 'schedule.json')
  const bytes = JSON.stringify({ unit: { name: 'schedule', version: 2 }, global: null, tables: { tasks: Object.fromEntries(rows) } }, null, 2)
  await writeFile(file, bytes)
  const workspaces = starting.map(id => ({ id: brandString<WorkspaceId>(id), defaultEnvId: 'env' }))
  const resolveByPath = vi.fn(async (path: string) => {
    if (path === '/missing') throw new Error(`ENOENT: ${path}`)
    return path === SITE ? workspaces[0] : undefined
  })
  const registry = {
    resolveByPath, list: () => workspaces, get: (id: string) => workspaces.find(workspace => workspace.id === id),
    envProfiles: { mainDirectory: () => SITE }, archivedSessionIds: [],
  }
  /** Warnings and task-change announcements of the Host opened last, observed from before its first delivery pass. */
  const seen = { warn: vi.fn<(message: string) => void>(), changed: vi.fn() }
  const open = (withRegistry = true): ReturnType<typeof harness> => harness({
    direct: true, backend: new JsonStorageBackend(root), onContext: ctx => contexts.push(ctx),
    beforeService: async (ctx: Context) => {
      if (withRegistry) ctx.provide('workspaceRegistry', registry)
      vi.spyOn(ctx.logger, 'warn').mockImplementation(seen.warn)
      ctx.on('schedule/changed', seen.changed)
    },
  })
  const saved = async () => storedUnit(await readFile(file, 'utf8'))
  /** The stored unit once the delivery pass at Host start has recorded the upgrade. */
  const upgraded = async () => {
    await vi.waitFor(async () => { expect((await saved()).global).toEqual({ workspaceTargetsAdopted: true }) })
    return saved()
  }
  return { file, bytes, open, saved, upgraded, resolveByPath, seen }
}

/** Resolve after every delivery pass that was queued before the call; the missing task changes nothing. */
async function settled(host: Awaited<ReturnType<typeof harness>>): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  await host.service.run({ id: brandString<ScheduleId>('no-such-task') })
}

it('gives each directory target the id of the one Workspace that starts there before the first delivery pass, and records it', async () => {
  const test = await store([
    row('once', 'new_once', { cwd: SITE, agentPreset: 'minimal' }), row('each', 'new', { cwd: SITE }),
    row('placed', 'new', { workspaceId: 'kept' }), row('bare', 'new', {}),
  ])
  const host = await test.open()
  await vi.advanceTimersByTimeAsync(0)
  const document = await test.upgraded()
  expect(document.unit).toEqual({ name: 'schedule', version: 3 })
  expect(Object.fromEntries(Object.entries(document.tables.tasks).map(([id, task]) => [id, task.target]))).toEqual({
    // Decoding reserves the Session of a `new_once` target that names none.
    once: { kind: 'new_once', sessionId: expect.stringMatching(/^session-schedule-/) as string, create: { workspaceId: 'project', agentPreset: 'minimal' } },
    each: { kind: 'new', create: { workspaceId: 'project' } },
    placed: { kind: 'new', create: { workspaceId: 'kept' } },
    bare: { kind: 'new', create: {} },
  })
  // The catalog reports the same targets, and the rewrite is no user edit.
  expect((await host.service.view({ id: brandString<ScheduleId>('each') }))).toMatchObject({ target: { kind: 'new', create: { workspaceId: 'project' } } })
  expect((await host.service.view({ id: brandString<ScheduleId>('each') }))).not.toHaveProperty('updatedAt')
  await settled(host)
  expect(test.seen.changed).toHaveBeenCalledOnce()
})

it('never looks a directory up again: a directory target written afterwards stays one across restarts', async () => {
  const test = await store([row('old', 'new', { cwd: SITE })])
  const first = await test.open()
  await vi.advanceTimersByTimeAsync(0)
  await test.upgraded()
  const lookups = test.resolveByPath.mock.calls.length
  expect(lookups).toBe(1)
  const later = await first.service.remoteCreate({
    title: 'Later', prompt: 'Do work', timing: { kind: 'rrule', rrule: RRULE }, target: { kind: 'new', create: { cwd: SITE } },
  })
  await first.ctx.fiber.dispose()

  const second = await test.open()
  await settled(second)
  expect(test.resolveByPath).toHaveBeenCalledTimes(lookups)
  expect((await second.service.view({ id: later.id }))).toMatchObject({ target: { kind: 'new', create: { cwd: SITE } } })
})

it('keeps a directory that no Workspace starts in, that several do, or that cannot be inspected, and still records the upgrade', async () => {
  const test = await store([row('elsewhere', 'new', { cwd: '/elsewhere' }), row('unreadable', 'new', { cwd: '/missing' })])
  const host = await test.open()
  await vi.advanceTimersByTimeAsync(0)
  const document = await test.upgraded()
  expect(document.tables.tasks.elsewhere?.target).toEqual({ kind: 'new', create: { cwd: '/elsewhere' } })
  expect(document.tables.tasks.unreadable?.target).toEqual({ kind: 'new', create: { cwd: '/missing' } })
  await settled(host)
  expect(test.seen.warn.mock.calls).toEqual([['schedule: task unreadable keeps the directory "/missing" as its target: Error: ENOENT: /missing']])
  expect(test.seen.changed).not.toHaveBeenCalled()

  // The registry order never chooses among Workspaces that start in one directory.
  const twins = await store([row('shared', 'new', { cwd: SITE })], ['project', 'twin'])
  await twins.open()
  await vi.advanceTimersByTimeAsync(0)
  expect((await twins.upgraded()).tables.tasks.shared?.target).toEqual({ kind: 'new', create: { cwd: SITE } })
})

it('upgrades nothing on a Host without a Workspace registry, and upgrades when a later Host mounts one', async () => {
  const test = await store([row('old', 'new', { cwd: SITE })])
  const bare = await test.open(false)
  await settled(bare)
  expect(await readFile(test.file, 'utf8')).toBe(test.bytes)
  await bare.ctx.fiber.dispose()

  await test.open()
  await vi.advanceTimersByTimeAsync(0)
  const document = await test.upgraded()
  expect(document.tables.tasks.old?.target).toEqual({ kind: 'new', create: { workspaceId: 'project' } })
})

it('reports a row that cannot be written and upgrades it before a later delivery pass', async () => {
  const pool = new MemoryMediaPool()
  let refuse = true
  const backend = gatedScheduleBackend(pool, {
    putRecord: async () => { if (refuse) throw new Error('disk full') },
  })
  const record = createRRuleScheduleRecord(brandString<ScheduleId>('old'), 'old', 'Do work', RRULE, NOW)
  const workspace = { id: brandString<WorkspaceId>('project'), defaultEnvId: 'env' }
  const warn = vi.fn<(message: string) => void>()
  const host = await harness({
    pool, backend, onContext: ctx => contexts.push(ctx),
    beforeService: async (ctx, facility) => {
      refuse = false
      await seedTasks(facility, [seededTask(record, { kind: 'new', create: { cwd: SITE } })])
      refuse = true
      ctx.provide('workspaceRegistry', {
        resolveByPath: async () => workspace, list: () => [workspace], get: () => workspace,
        envProfiles: { mainDirectory: () => SITE }, archivedSessionIds: [],
      })
      vi.spyOn(ctx.logger, 'warn').mockImplementation(warn)
    },
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('schedule: stored creation targets keep their directories until the next delivery pass:'))
  expect(await host.service.view({ id: record.id })).toMatchObject({ target: { kind: 'new', create: { cwd: SITE } } })

  refuse = false
  // Any later pass through the delivery FIFO runs the upgrade again.
  await host.service.run({ id: record.id }).catch(() => {})
  expect(await host.service.view({ id: record.id })).toMatchObject({ target: { kind: 'new', create: { workspaceId: 'project' } } })
})
