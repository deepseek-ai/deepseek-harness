/**
 * Stored creation targets that named their Workspace by a directory receive its id; the store is written only when
 * a target changes, and the upgrade ends when a directory target is stored. Until then a delivery attaches the
 * Session of such a target to the one Workspace that starts in its directory.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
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
const CLOSED = { workspaceAdoptionClosed: true }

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
 * Write a store and describe a Workspace registry beside it.
 * @param rows - stored rows by id.
 * @param starting - ids of the Workspaces that start in each directory; the map may change between Hosts.
 *   `/missing` cannot be inspected, and no Workspace starts in a directory the map lacks.
 * @param global - the store's global value: null for a version 2 store, or the value of a version 3 store.
 * @returns the file, its bytes, a Host opener, readers of the stored unit, the registry with the Sessions attached
 *   through it, and the Host's observations.
 */
async function store(
  rows: readonly (readonly [string, unknown])[], starting: Record<string, string[]> = { [SITE]: ['project'] },
  global: typeof CLOSED | null = null,
) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-workspace-targets-'))
  roots.push(root)
  const file = join(root, 'schedule.json')
  const unit = { name: 'schedule', version: global === null ? 2 : 3 }
  const bytes = JSON.stringify({ unit, global, tables: { tasks: Object.fromEntries(rows) } }, null, 2)
  await writeFile(file, bytes)
  /** Ids of the Sessions attached to any Workspace of the registry, in order. */
  const attached: string[] = []
  const workspace = (id: string, path: string) => ({
    id: brandString<WorkspaceId>(id), defaultEnvironmentId: path, sessionIds: [],
    attachSession: async (sessionId: string) => { attached.push(sessionId) },
  })
  const all = () => Object.entries(starting).flatMap(([path, ids]) => ids.map(id => workspace(id, path)))
  const resolveByPath = vi.fn(async (path: string) => {
    if (path === '/missing') throw new Error(`ENOENT: ${path}`)
    return all().find(candidate => candidate.defaultEnvironmentId === path)
  })
  const registry = {
    resolveByPath, list: all, get: (id: string) => all().find(candidate => candidate.id === id),
    // The fixture names each environment by its main directory.
    environments: { mainDirectory: (environmentId: string) => environmentId }, archivedSessionIds: [],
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
  return { file, bytes, open, saved, targets, registry, starting, resolveByPath, seen, attached }
}

/** A stored row that is due when its Host starts, so the first delivery pass creates its Session from `create`. */
function dueRow(create: Record<string, string>) {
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
    row('once', 'new_once', { cwd: SITE, agentPreset: 'minimal' }), row('each', 'new', { cwd: SITE }),
    row('placed', 'new', { workspaceId: 'kept' }), row('bare', 'new', {}),
  ])
  const host = await test.open()
  await settled(host)
  const document = await test.saved()
  expect(document.unit).toEqual({ name: 'schedule', version: 3 })
  // The upgrade writes the targets it changed and nothing about the store as a whole.
  expect(document.global).toBeNull()
  expect(await test.targets()).toEqual({
    // Decoding reserves the Session of a `new_once` target that names none.
    once: { kind: 'new_once', sessionId: expect.stringMatching(/^session-schedule-/) as string, create: { workspaceId: 'project', agentPreset: 'minimal' } },
    each: { kind: 'new', create: { workspaceId: 'project' } },
    placed: { kind: 'new', create: { workspaceId: 'kept' } },
    bare: { kind: 'new', create: {} },
  })
  // The catalog reports the same targets, and the rewrite is no user edit.
  expect(await host.service.view({ id: brandString<ScheduleId>('each') })).toMatchObject({ target: { kind: 'new', create: { workspaceId: 'project' } } })
  expect(await host.service.view({ id: brandString<ScheduleId>('each') })).not.toHaveProperty('updatedAt')
  expect(test.seen.changed).toHaveBeenCalledOnce()

  // A later pass of the same Host looks nothing up again.
  const lookups = test.resolveByPath.mock.calls.length
  await settled(host)
  expect(test.resolveByPath).toHaveBeenCalledTimes(lookups)
})

it('leaves the stored bytes as they are when no target changes, and looks again at the next Host start', async () => {
  const test = await store([
    row('placed', 'new', { workspaceId: 'kept' }), row('bare', 'new', {}),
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
    elsewhere: { kind: 'new', create: { workspaceId: 'arrived' } },
    shared: { kind: 'new', create: { workspaceId: 'twin' } },
    unreadable: { kind: 'new', create: { cwd: '/missing' } },
  })
  expect((await test.saved()).global).toBeNull()
})

it('ends the upgrade when a directory target is stored, after one last pass: that directory names no Workspace', async () => {
  const test = await store([row('old', 'new', { cwd: '/shared' })], { '/shared': ['project', 'twin'] })
  const first = await test.open()
  await settled(first)
  expect(await readFile(test.file, 'utf8')).toBe(test.bytes)

  // One Workspace is left in the directory when the first directory target of this release arrives.
  test.starting['/shared'] = ['project']
  const created = await first.service.remoteCreate(request({ cwd: SITE }))
  expect((await test.saved()).global).toEqual(CLOSED)
  expect(await test.targets()).toMatchObject({
    old: { kind: 'new', create: { workspaceId: 'project' } },
    [created.id]: { kind: 'new', create: { cwd: SITE } },
  })
  // An edit that stores another directory target writes the record no second time.
  const lookups = test.resolveByPath.mock.calls.length
  await first.service.edit({ id: created.id, action: 'update', patch: { target: { kind: 'new_once', create: { cwd: '/elsewhere' } } } })
  expect(test.resolveByPath).toHaveBeenCalledTimes(lookups)
  await first.ctx.fiber.dispose()

  // A Workspace that starts in a stored directory afterwards changes nothing, and nothing is looked up.
  test.starting['/elsewhere'] = ['arrived']
  const second = await test.open()
  await settled(second)
  expect(test.resolveByPath).toHaveBeenCalledTimes(lookups)
  expect(await test.targets()).toMatchObject({ [created.id]: { kind: 'new_once', create: { cwd: '/elsewhere' } } })
})

it('stores a target that names a Workspace or a Session without ending the upgrade', async () => {
  const test = await store([row('old', 'new', { cwd: '/elsewhere' })])
  const host = await test.open()
  await settled(host)
  const created = await host.service.remoteCreate(request({ workspaceId: 'project' }))
  await host.service.edit({ id: created.id, action: 'update', patch: { title: 'Renamed' } })
  await host.service.edit({ id: created.id, action: 'update', patch: { target: { kind: 'session', sessionId: brandString<SessionId>('existing') } } })
  expect((await test.saved()).global).toBeNull()
})

it('upgrades nothing on a Host without a Workspace registry, where a stored directory target still ends the upgrade', async () => {
  const test = await store([row('old', 'new', { cwd: SITE })])
  const bare = await test.open(false)
  await settled(bare)
  expect(await readFile(test.file, 'utf8')).toBe(test.bytes)
  await bare.service.remoteCreate(request({ cwd: SITE }))
  expect((await test.saved()).global).toEqual(CLOSED)
  await bare.ctx.fiber.dispose()

  // The directory saved before version 3 stays a directory on a later Host that mounts a registry.
  const web = await test.open()
  await settled(web)
  expect(test.resolveByPath).not.toHaveBeenCalled()
  expect(await test.targets()).toMatchObject({ old: { kind: 'new', create: { cwd: SITE } } })
})

it('runs the upgrade a registry made possible after the first pass when a directory target is stored', async () => {
  const test = await store([row('old', 'new', { cwd: SITE })])
  const host = await test.open(false)
  await settled(host)
  host.ctx.provide('workspaceRegistry', test.registry)
  await host.service.remoteCreate(request({ cwd: '/elsewhere' }))
  expect(await test.targets()).toMatchObject({ old: { kind: 'new', create: { workspaceId: 'project' } } })
  expect((await test.saved()).global).toEqual(CLOSED)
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

it('looks no Workspace up for a stored directory target once the store has ended the upgrade', async () => {
  // A Workspace starts in the directory, and the directory was stored by this release: it names none.
  const test = await store([dueRow({ cwd: SITE })], undefined, CLOSED)
  const host = await test.open()
  const request = await delivered(host)
  expect(request).toMatchObject({ cwd: SITE })
  expect(test.resolveByPath).not.toHaveBeenCalled()
  expect(test.attached).toEqual([])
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

it('reports a target that cannot be written, upgrades it before a later delivery pass, and stores no directory target meanwhile', async () => {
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
      ctx.provide('workspaceRegistry', {
        resolveByPath: async () => workspace, list: () => [workspace], get: () => workspace,
        environments: { mainDirectory: () => SITE }, archivedSessionIds: [],
      })
      vi.spyOn(ctx.logger, 'warn').mockImplementation(warn)
      ctx.on('schedule/changed', changed)
    },
  })
  await settled(host)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('schedule: stored creation targets keep their directories until the next delivery pass:'))
  // A rejected pass may have written some targets, so it announces a change.
  expect(changed).toHaveBeenCalled()
  expect(await host.service.view({ id: record.id })).toMatchObject({ target: { kind: 'new', create: { cwd: SITE } } })

  // The request that would end the upgrade fails with it, and the store records nothing.
  await expect(host.service.remoteCreate(request({ cwd: '/elsewhere' }))).rejects.toThrow('disk full')
  expect((await host.service.list({})).total).toBe(1)
  expect(pool.media.get('schedule')?.global ?? null).toBeNull()

  refuse = false
  await settled(host)
  expect(await host.service.view({ id: record.id })).toMatchObject({ target: { kind: 'new', create: { workspaceId: 'project' } } })
})
