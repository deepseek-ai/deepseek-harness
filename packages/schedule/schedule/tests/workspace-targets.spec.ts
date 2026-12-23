/**
 * Creation targets stored before version 3 named their Workspace by a directory. Each receives the id of the one
 * Workspace that starts there, on its own and whenever a Host start finds one; until then a delivery attaches its
 * Session to that Workspace. A directory target stored by version 3 names no Workspace.
 */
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
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { agentFor, gatedScheduleBackend, harness, seededTask, seedTasks, storedUnit } from './harness.ts'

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

/** Stored creation values that name a Workspace, as version 3 writes them. */
const inWorkspace = (workspaceId: string, agentPreset?: string) => ({
  destination: { kind: 'workspace', workspaceId }, ...(agentPreset === undefined ? {} : { agentPreset }),
})
/** Stored creation values that name a directory, as version 3 writes them. */
const inDirectory = (cwd: string) => ({ destination: { kind: 'directory', cwd } })

/** One stored row whose creation target holds `create`. */
function row(name: string, kind: 'new_once' | 'new', create: object) {
  const id = brandString<ScheduleId>(name)
  return [name, { record: createRRuleScheduleRecord(id, name, 'Do work', RRULE, NOW), target: { kind, create } }] as const
}

/**
 * Write a store and describe a Workspace registry beside it.
 * @param rows - stored rows by id.
 * @param starting - ids of the Workspaces that start in each directory; the map may change between Hosts.
 *   `/missing` cannot be inspected, and no Workspace starts in a directory the map lacks.
 * @param version - the version that wrote the store.
 * @returns the file, its bytes, a Host opener, readers of the stored unit, the registry with the Sessions attached
 *   through it, and the Host's observations.
 */
async function store(
  rows: readonly (readonly [string, unknown])[], starting: Record<string, string[]> = { [SITE]: ['project'] },
  version: 2 | 3 = 2,
) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-workspace-targets-'))
  roots.push(root)
  const file = join(root, 'schedule.json')
  const bytes = JSON.stringify({ unit: { name: 'schedule', version }, global: null, tables: { tasks: Object.fromEntries(rows) } }, null, 2)
  await writeFile(file, bytes)
  /** Ids of the Sessions attached to any Workspace of the registry, in order. */
  const attached: string[] = []
  const workspace = (id: string, path: string) => ({
    id: brandString<WorkspaceId>(id), defaultEnvironmentId: path, sessionIds: [],
    attachSession: async (sessionId: string) => { attached.push(sessionId) },
  })
  const all = () => Object.entries(starting).flatMap(([path, ids]) => ids.map(id => workspace(id, path)))
  // The fixture names each environment by its main directory.
  const findByMainDirectory = vi.fn(async (path: string) => {
    if (path === '/missing') throw new Error(`ENOENT: ${path}`)
    return all().filter(candidate => candidate.defaultEnvironmentId === path)
  })
  const registry = {
    findByMainDirectory, get: (id: string) => all().find(candidate => candidate.id === id), archivedSessionIds: [],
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
  const targets = async () => Object.fromEntries(Object.entries((await saved()).tables.tasks).map(([id, task]) => [id, task.target]))
  return { file, bytes, open, saved, targets, registry, starting, findByMainDirectory, seen, attached }
}

/** A stored row that is due when its Host starts, so the first delivery pass creates its Session from `create`. */
function dueRow(create: object) {
  const record = createRRuleScheduleRecord(
    brandString<ScheduleId>('due'), 'due', 'Do work', 'DTSTART:20260915T090000Z\nRRULE:FREQ=DAILY', NOW - 86_400_000,
  )
  return ['due', { record, target: { kind: 'new', create } }] as const
}

/**
 * Let a Host create the Session of its due task and deliver the reminder to it.
 * @param host - Host whose first delivery pass has not run yet.
 * @param beforeSession - runs when the creation request arrives, before the Session exists.
 * @returns the creation request. The reminder is sent after the Session joined its Workspace or joined none.
 */
async function delivered(host: Awaited<ReturnType<typeof harness>>, beforeSession: () => void = () => {}) {
  const agents = new Map<string, Awaited<ReturnType<typeof agentFor>>>()
  host.resolve.mockImplementation(async (id) => {
    const agent = agents.get(id)
    return agent === undefined ? { error: new RemoteError('session/not-found', `missing ${id}`, { sessionId: id }) } : { agent }
  })
  host.createSession.mockImplementation(async (request) => {
    beforeSession()
    const { sessionId } = request
    if (sessionId === undefined) throw new Error('expected a reserved Session id')
    agents.set(sessionId, await agentFor(host.ctx, sessionId))
    return { sessionId }
  })
  await vi.advanceTimersByTimeAsync(0)
  await vi.waitFor(() => { expect(host.createSession).toHaveBeenCalledOnce() })
  const request = host.createSession.mock.calls[0]![0]
  await vi.waitFor(() => { expect(agents.get(request.sessionId ?? '')?.followup).toHaveBeenCalledOnce() })
  return request
}

/** Resolve after every delivery pass that was queued before the call; the missing task changes nothing. */
async function settled(host: Awaited<ReturnType<typeof harness>>): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  await host.service.run({ id: brandString<ScheduleId>('no-such-task') })
}

/** Request for a task whose creation target holds `create`. */
const request = (create: Record<string, string>) => ({
  title: 'Later', prompt: 'Do work', timing: { kind: 'rrule', rrule: RRULE }, target: { kind: 'new', create },
} as const)

it('gives each directory target the id of the one Workspace that starts there at the first delivery pass of a Host', async () => {
  const test = await store([
    row('once', 'new_once', { cwd: SITE, agentPreset: 'minimal' }), row('each', 'new', { cwd: SITE }), row('bare', 'new', {}),
  ])
  const host = await test.open()
  await settled(host)
  expect((await test.saved()).unit).toEqual({ name: 'schedule', version: 3 })
  expect(await test.targets()).toEqual({
    // Decoding reserves the Session of a `new_once` target that names none.
    once: { kind: 'new_once', sessionId: expect.stringMatching(/^session-schedule-/) as string, create: inWorkspace('project', 'minimal') },
    each: { kind: 'new', create: inWorkspace('project') },
    bare: { kind: 'new', create: {} },
  })
  // The catalog reports the Workspace id, and the rewrite is no user edit.
  expect(await host.service.view({ id: brandString<ScheduleId>('each') })).toMatchObject({ target: { kind: 'new', create: { workspaceId: 'project' } } })
  expect(await host.service.view({ id: brandString<ScheduleId>('each') })).not.toHaveProperty('updatedAt')
  expect(test.seen.changed).toHaveBeenCalledOnce()

  // A later pass of the same Host looks nothing up again.
  const lookups = test.findByMainDirectory.mock.calls.length
  await settled(host)
  expect(test.findByMainDirectory).toHaveBeenCalledTimes(lookups)
})

it('leaves the stored bytes as they are when no target changes, and looks again at the next Host start', async () => {
  const test = await store([
    row('bare', 'new', {}),
    row('elsewhere', 'new', { cwd: '/elsewhere' }), row('unreadable', 'new', { cwd: '/missing' }), row('shared', 'new', { cwd: '/shared' }),
  ], { '/shared': ['project', 'twin'] })
  const first = await test.open()
  await settled(first)
  // No Workspace starts in one directory, another cannot be inspected, and the registry order chooses none of two.
  expect(await readFile(test.file, 'utf8')).toBe(test.bytes)
  expect(test.seen.warn.mock.calls).toEqual([['schedule: task unreadable keeps the directory "/missing" as its target: Error: ENOENT: /missing']])
  expect(test.seen.changed).not.toHaveBeenCalled()
  await first.ctx.fiber.dispose()

  // Such a directory still names its Workspace: once exactly one starts there, the next Host start records its id.
  test.starting['/elsewhere'] = ['arrived']
  test.starting['/shared'] = ['twin']
  const second = await test.open()
  await settled(second)
  expect(await test.targets()).toMatchObject({
    elsewhere: { kind: 'new', create: inWorkspace('arrived') },
    shared: { kind: 'new', create: inWorkspace('twin') },
    unreadable: { kind: 'new', create: { cwd: '/missing' } },
  })
})

it('decides each task on its own: a directory target that version 3 stores names no Workspace and changes no other task', async () => {
  const test = await store([row('old', 'new', { cwd: '/shared' })], { [SITE]: ['project'], '/shared': ['left', 'right'] })
  const first = await test.open()
  await settled(first)
  expect(await readFile(test.file, 'utf8')).toBe(test.bytes)

  // Storing a directory target looks no Workspace up and leaves the earlier target as it is.
  const lookups = test.findByMainDirectory.mock.calls.length
  const created = await first.service.remoteCreate(request({ cwd: SITE }))
  expect(created.target).toEqual({ kind: 'new', create: { cwd: SITE } })
  expect(test.findByMainDirectory).toHaveBeenCalledTimes(lookups)
  expect(await test.targets()).toMatchObject({
    old: { kind: 'new', create: { cwd: '/shared' } },
    [created.id]: { kind: 'new', create: inDirectory(SITE) },
  })
  await first.ctx.fiber.dispose()

  // At the next Host start the earlier target finds its one Workspace; the new one keeps its directory, although
  // a Workspace starts there.
  test.starting['/shared'] = ['left']
  const second = await test.open()
  await settled(second)
  expect(await test.targets()).toMatchObject({
    old: { kind: 'new', create: inWorkspace('left') },
    [created.id]: { kind: 'new', create: inDirectory(SITE) },
  })
  expect(test.findByMainDirectory.mock.calls.slice(lookups)).toEqual([['/shared']])
})

it('keeps the stored form of an earlier directory when an edit repeats the reported target, and replaces it when the target changes', async () => {
  const test = await store([row('old', 'new', { cwd: '/shared', agentPreset: 'minimal' })], { '/shared': ['left', 'right'] })
  const host = await test.open()
  await settled(host)
  const id = brandString<ScheduleId>('old')
  const reported = { kind: 'new', create: { cwd: '/shared', agentPreset: 'minimal' } } as const
  expect(await host.service.view({ id })).toMatchObject({ target: reported })
  await host.service.edit({ id, action: 'update', patch: { title: 'Renamed', target: reported } })
  // The directory still names its Workspace for a later Host start.
  expect(await test.targets()).toMatchObject({ old: { kind: 'new', create: { cwd: '/shared', agentPreset: 'minimal' } } })

  await host.service.edit({ id, action: 'update', patch: { target: { kind: 'new', create: { cwd: '/elsewhere' } } } })
  expect(await test.targets()).toMatchObject({ old: { kind: 'new', create: inDirectory('/elsewhere') } })
})

it('upgrades nothing on a Host without a Workspace registry, and a later Host that mounts one upgrades the same targets', async () => {
  const test = await store([row('old', 'new', { cwd: SITE })])
  const bare = await test.open(false)
  await settled(bare)
  expect(await readFile(test.file, 'utf8')).toBe(test.bytes)
  // A directory target stored meanwhile changes nothing about the earlier one.
  await bare.service.remoteCreate(request({ cwd: SITE }))
  expect(await test.targets()).toMatchObject({ old: { kind: 'new', create: { cwd: SITE } } })
  await bare.ctx.fiber.dispose()

  const web = await test.open()
  await settled(web)
  expect(await test.targets()).toMatchObject({ old: { kind: 'new', create: inWorkspace('project') } })
})

it('attaches a Session to the Workspace its stored directory names when the registry becomes ready during the delivery', async () => {
  // The task is due at once, so the first delivery pass runs before any registry exists.
  const test = await store([dueRow({ cwd: SITE })])
  const host = await test.open(false)
  // The registry becomes ready after the pass skipped its upgrade and before the Session exists.
  const request = await delivered(host, () => { host.ctx.provide('workspaceRegistry', test.registry) })
  // The Session was created by directory, and still belongs to the Workspace that directory names.
  expect(request).toMatchObject({ cwd: SITE })
  expect(test.attached).toEqual([request.sessionId])
})

it('leaves the Session of a stored directory target outside every Workspace on a Host without a registry', async () => {
  const test = await store([dueRow({ cwd: SITE })])
  const host = await test.open(false)
  const request = await delivered(host)
  expect(request).toMatchObject({ cwd: SITE })
  expect(test.attached).toEqual([])
  expect(test.seen.warn).not.toHaveBeenCalled()
})

it('looks no Workspace up for a directory target that version 3 stored', async () => {
  // A Workspace starts in the directory; the target names the directory, not the Workspace.
  const test = await store([dueRow(inDirectory(SITE))], undefined, 3)
  const host = await test.open()
  const request = await delivered(host)
  expect(request).toMatchObject({ cwd: SITE })
  expect(test.findByMainDirectory).not.toHaveBeenCalled()
  expect(test.attached).toEqual([])
  expect(await test.targets()).toMatchObject({ due: { kind: 'new', create: inDirectory(SITE) } })
})

it.each([
  ['no Workspace starts', '/elsewhere'],
  ['several Workspaces start', '/shared'],
])('attaches the Session of a stored directory target to no Workspace when %s in its directory', async (_case, directory) => {
  const test = await store([dueRow({ cwd: directory })], { [SITE]: ['project'], '/shared': ['left', 'right'] })
  const host = await test.open()
  const request = await delivered(host)
  expect(request).toMatchObject({ cwd: directory })
  expect(test.attached).toEqual([])
  // The target keeps its directory for a later Host start.
  expect(await test.targets()).toMatchObject({ due: { kind: 'new', create: { cwd: directory } } })
  expect(test.seen.warn).not.toHaveBeenCalled()
})

it('reports a target that cannot be written and upgrades it before a later delivery pass', async () => {
  const pool = new MemoryMediaPool()
  let refuse = true
  const backend = gatedScheduleBackend(pool, {
    putRecord: async () => { if (refuse) throw new Error('disk full') },
  })
  const record = createRRuleScheduleRecord(brandString<ScheduleId>('old'), 'old', 'Do work', RRULE, NOW)
  const workspace = { id: brandString<WorkspaceId>('project'), defaultEnvironmentId: 'env' }
  const warn = vi.fn<(message: string) => void>()
  const changed = vi.fn()
  const host = await harness({
    pool, backend, onContext: ctx => contexts.push(ctx),
    beforeService: async (ctx, facility) => {
      refuse = false
      await seedTasks(facility, [seededTask(record, { kind: 'new', create: { cwd: SITE } })])
      refuse = true
      ctx.provide('workspaceRegistry', { findByMainDirectory: async () => [workspace], get: () => workspace, archivedSessionIds: [] })
      vi.spyOn(ctx.logger, 'warn').mockImplementation(warn)
      ctx.on('schedule/changed', changed)
    },
  })
  await settled(host)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('schedule: stored creation targets keep their directories until the next delivery pass:'))
  // A rejected pass may have written some targets, so it announces a change.
  expect(changed).toHaveBeenCalled()
  expect(await host.service.view({ id: record.id })).toMatchObject({ target: { kind: 'new', create: { cwd: SITE } } })

  refuse = false
  await settled(host)
  expect(await host.service.view({ id: record.id })).toMatchObject({ target: { kind: 'new', create: { workspaceId: 'project' } } })
})
