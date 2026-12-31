import { brandString } from '@deepseek-ai/dsh-brand'
import type { z } from 'zod'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'
import { scheduler } from 'node:timers/promises'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import type { StorageBackend } from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { DomainChanged } from '@deepseek-ai/dsh-storage-domain'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionPersistenceRevision } from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import WorkspaceRegistry, {
  type EnvironmentId,
  type Workspace,
  type WorkspaceId,
  type workspaceDomainState,
  EnvironmentResourcesInvalidError,
  EnvironmentUnknownError,
  WorkspaceActiveSessionsError,
  WorkspaceMoveInvalidError,
  WorkspaceOrderInvalidError,
  WorkspaceSessionOwnedError,
} from '../src/index.ts'
import type { Config, DirectoryResource, WorkspaceDomainState, WorkspaceRecord } from '../src/index.ts'
import { currentWorkspaceRecord } from '../src/entity.ts'
import { defaultWorkspaceTitle, fullyQualifiedWorkspacePath } from '../src/paths.ts'
import * as workspacePaths from '../src/paths.ts'
import type { DirectoryWorkspaceRecord, EnvironmentRecord } from '../src/spec.ts'

/** The domain version whose workspace records owned one directory; `storedPool` writes that form. */
const DIRECTORY_DOMAIN_VERSION = 2

const header = (id: string, cwd?: string, createdAt = 0): SessionHeader => ({
  version: SESSION_FORMAT_VERSION,
  id: brandString<SessionId>(id),
  createdAt,
  isSeeded: false,
  ...(cwd === undefined ? {} : { cwd }),
})

interface HarnessOptions {
  pool?: MemoryMediaPool
  sessions?: SessionHeader[]
  liveSessions?: SessionHeader[]
  sessionStore?: boolean
  backend?: StorageBackend
  config?: Config
}

/** Boot the real storage/domain/registry composition over controllable header-only peers. */
async function harness(options: HarnessOptions = {}) {
  const pool = options.pool ?? new MemoryMediaPool()
  const ctx = new Context()
  await ctx.use(Storage)
  ctx.storage.backend.register('memory', options.backend ?? new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)

  let listed = options.sessions ?? []
  const list = vi.fn(async (): Promise<SessionPersistenceSnapshot[]> =>
    listed.map(header => ({ header, revision: brandString<SessionPersistenceRevision>(`rev-${header.id}`) })))
  const open = vi.fn(() => { throw new Error('event bodies must not be opened') })
  const stat = vi.fn(() => { throw new Error('per-session stat must not be needed') })
  ctx.provide('sessionPersistence', { list, open, stat } as never)

  if (options.sessionStore === true) {
    await ctx.use(SessionStore)
  } else if (options.liveSessions !== undefined) {
    const live = new Map(options.liveSessions.map(meta => [meta.id, { header: meta }]))
    ctx.provide('sessions', {
      get: (id: SessionId) => live.get(id),
      list: () => [...live.values()],
    } as never)
  }

  const changes: DomainChanged[] = []
  ctx.on('domain/changed', (change) => { changes.push(change) })
  const fiber = ctx.use(WorkspaceRegistry, options.config)
  await fiber
  const initChanges = [...changes]
  changes.length = 0
  return {
    ctx,
    fiber,
    pool,
    registry: ctx.workspaceRegistry,
    changes,
    initChanges,
    list,
    open,
    stat,
    setSessions: (headers: SessionHeader[]) => { listed = headers },
  }
}

/** Boot only the storage side, for dependency-pending and startup-failure cases. */
async function storageContext(pool: MemoryMediaPool, backend: StorageBackend = new MemoryStorageBackend(pool)) {
  const ctx = new Context()
  await ctx.use(Storage)
  ctx.storage.backend.register('memory', backend)
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  return ctx
}

/** Backend wrapper that injects one selected bootstrap write failure. */
function selectiveFailureBackend(
  pool: MemoryMediaPool,
  failure: { putAt?: number; deleteAt?: number; globalAt?: number | readonly number[] },
): StorageBackend {
  const inner = new MemoryStorageBackend(pool)
  let puts = 0
  let deletes = 0
  let globals = 0
  return {
    kv: {
      open: async (descriptor) => {
        const unit = await inner.kv.open(descriptor)
        return {
          loadAll: () => unit.loadAll(),
          putRecord: async (table, key, value) => {
            puts += 1
            if (puts === failure.putAt) throw new Error('selected bootstrap put failure')
            await unit.putRecord(table, key, value)
          },
          deleteRecord: async (table, key) => {
            deletes += 1
            if (deletes === failure.deleteAt) throw new Error('selected rollback delete failure')
            await unit.deleteRecord(table, key)
          },
          deleteRecords: (table, keys) => unit.deleteRecords(table, keys),
          setGlobal: async (value) => {
            globals += 1
            const failAt = Array.isArray(failure.globalAt) ? failure.globalAt : [failure.globalAt]
            if (failAt.includes(globals)) throw new Error('selected bootstrap marker failure')
            await unit.setGlobal(value)
          },
          close: () => unit.close(),
        }
      },
    },
    close: () => inner.close(),
  }
}

/** A workspace record as domain version 2 stored it: the workspace owned `path`. */
function record(path: string, sessionIds: string[], createdAt = '2026-07-24T00:00:00.000Z'): DirectoryWorkspaceRecord {
  return {
    path,
    title: basename(path),
    sessionIds: sessionIds.map(brandString<SessionId>),
    createdAt,
    updatedAt: createdAt,
  }
}

/** Directory resources for the given paths, in order. */
const directories = (...paths: string[]): DirectoryResource[] => paths.map(path => ({ kind: 'dir', path }))

/** The directory new Sessions of a workspace start in. */
const mainFolder = (registry: WorkspaceRegistry, workspace: Workspace): string =>
  registry.environments.mainDirectory(workspace.defaultEnvironmentId)

/**
 * Media written before archivedSessionIds and pinnedSessionIds existed omit
 * the fields; keeping the fixtures in that shape continuously proves the
 * schema defaults upgrade them.
 */
type StoredDomainState = z.input<typeof workspaceDomainState>

/** A medium that domain version 2 wrote; opening it rewrites every record. */
function storedPool(
  entries: Array<[string, DirectoryWorkspaceRecord]>,
  state: StoredDomainState,
): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('workspace', DIRECTORY_DOMAIN_VERSION)
  pool.media.set('workspace', {
    tables: new Map([['workspaces', new Map<string, unknown>(entries)]]),
    global: state,
  })
  return pool
}

function storedRecord(pool: MemoryMediaPool, id: string): WorkspaceRecord {
  return pool.media.get('workspace')!.tables.get('workspaces')!.get(id) as WorkspaceRecord
}

function storedEnvironments(pool: MemoryMediaPool): Map<string, EnvironmentRecord> {
  return (pool.media.get('workspace')!.tables.get('environments') ?? new Map()) as Map<string, EnvironmentRecord>
}

function storedState(pool: MemoryMediaPool): WorkspaceDomainState {
  return pool.media.get('workspace')!.global as WorkspaceDomainState
}

let base: string
const tempDirs: string[] = []

async function makeDir(name: string): Promise<string> {
  base ??= await realpath(await mkdtemp(join(tmpdir(), 'dsh-workspace-')))
  if (tempDirs.length === 0) tempDirs.push(base)
  const dir = join(base, name)
  await mkdir(dir, { recursive: true })
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
  base = undefined as never
})

describe('WorkspaceRegistry lifecycle and bootstrap', () => {
  it('stays pending without sessionPersistence and never opens or marks the domain', async () => {
    const pool = new MemoryMediaPool()
    const ctx = await storageContext(pool)
    const fiber = ctx.use(WorkspaceRegistry)
    expect(await fiber.settle()).toEqual({ state: FiberState.PENDING, inject: ['sessionPersistence'] })
    expect(ctx.get('workspaceRegistry')).toBeUndefined()
    expect(pool.media.has('workspace')).toBe(false)

    const list = vi.fn(async () => [] as SessionPersistenceSnapshot[])
    ctx.provide('sessionPersistence', { list } as never)
    await fiber
    expect(ctx.workspaceRegistry.list()).toEqual([])
    expect(list).toHaveBeenCalledTimes(1)
    expect(storedState(pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })
  })

  it('bootstraps once from list headers only, in workspace/session createdAt order', async () => {
    const older = await makeDir('older')
    const newer = await makeDir('newer')
    const alias = join(base, 'older-link')
    const plain = join(base, 'plain.txt')
    await symlink(older, alias)
    await writeFile(plain, 'not a directory')
    const missing = join(base, 'missing')
    const result = await harness({
      sessions: [
        header('older-first', older, 100),
        header('newer-only', newer, 500),
        header('older-latest', alias, 300),
        header('no-cwd', undefined, 900),
        header('missing-dir', missing, 800),
        header('plain-file', plain, 700),
      ],
    })

    expect(result.list).toHaveBeenCalledTimes(1)
    expect(result.open).not.toHaveBeenCalled()
    expect(result.stat).not.toHaveBeenCalled()
    expect(result.registry.list().map(workspace => mainFolder(result.registry, workspace))).toEqual([newer, older])
    // Each workspace names an environment of its own, whose id is not the workspace's.
    const defaultEnvironmentIds = result.registry.list().map(workspace => workspace.defaultEnvironmentId)
    expect(new Set(defaultEnvironmentIds).size).toBe(2)
    expect([...storedEnvironments(result.pool).keys()].sort()).toEqual([...defaultEnvironmentIds].sort())
    expect(result.registry.list().map(workspace => String(workspace.id))).not.toEqual(expect.arrayContaining(defaultEnvironmentIds))
    expect(result.registry.list().map(workspace => workspace.sessionIds)).toEqual([
      ['newer-only'],
      ['older-latest', 'older-first'],
    ])
    expect(storedState(result.pool)).toEqual({
      initialized: true,
      workspaceIds: result.registry.list().map(workspace => workspace.id),
      archivedSessionIds: [],
      pinnedSessionIds: [],
    })
  })

  it('breaks equal bootstrap timestamps by session id and canonical path', async () => {
    const first = await makeDir('tie-first')
    const second = await makeDir('tie-second')
    const result = await harness({
      sessions: [
        header('z-session', first, 100),
        header('a-session', first, 100),
        header('second-session', second, 100),
      ],
    })
    expect(new Set(result.registry.list().map(workspace => mainFolder(result.registry, workspace)))).toEqual(new Set([first, second]))
    expect(result.registry.list().find(workspace => mainFolder(result.registry, workspace) === first)!.sessionIds)
      .toEqual(['a-session', 'z-session'])
  })

  it('does not rerun bootstrap for a genuinely initialized empty registry', async () => {
    const late = await makeDir('late-cwd-only')
    const pool = new MemoryMediaPool()
    const first = await harness({ pool, sessions: [] })
    expect(first.list).toHaveBeenCalledTimes(1)
    await first.fiber.dispose()

    const second = await harness({ pool, sessions: [header('late', late, 100)] })
    expect(second.list).not.toHaveBeenCalled()
    expect(second.registry.list()).toEqual([])
    expect(storedState(pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })
  })

  it('finishes after a bootstrap record write fails and leaves no environment without a workspace', async () => {
    const firstDir = await makeDir('partial-first')
    const secondDir = await makeDir('partial-second')
    const sessions = [header('first', firstDir, 200), header('second', secondDir, 100)]
    const pool = new MemoryMediaPool()
    // Each group writes its environment, then its workspace record: the fourth write is the second record.
    await expect(harness({
      pool,
      sessions,
      backend: selectiveFailureBackend(pool, { putAt: 4 }),
    })).rejects.toThrow(/selected bootstrap put failure/)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
    expect(storedEnvironments(pool).size).toBe(2)
    expect(pool.media.get('workspace')!.global).toBeNull()

    const retried = await harness({ pool, sessions })
    expect(retried.registry.list()).toHaveLength(2)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(2)
    // The retry removes the environment stored before the failed record write and stores a new pair.
    expect(storedEnvironments(pool).size).toBe(2)
    const named = retried.registry.list().map(workspace => String(workspace.defaultEnvironmentId))
    expect([...storedEnvironments(pool).keys()].sort()).toEqual(named.sort())
    expect(storedState(pool).initialized).toBe(true)
  })

  it('reuses durable order when the final initialized marker write fails', async () => {
    const dir = await makeDir('marker-retry')
    const sessions = [header('session', dir, 100)]
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      sessions,
      backend: selectiveFailureBackend(pool, { globalAt: 2 }),
    })).rejects.toThrow(/selected bootstrap marker failure/)
    expect(storedState(pool)).toMatchObject({ initialized: false })
    expect(storedState(pool).workspaceIds).toHaveLength(1)

    const retried = await harness({ pool, sessions })
    expect(retried.registry.list()).toHaveLength(1)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
    expect(storedState(pool).initialized).toBe(true)
  })

  it('merges partial records and leaves an already-accounted cwd drift ungrouped', async () => {
    const owned = await makeDir('partial-owned')
    const prior = await makeDir('partial-prior')
    const drifted = await makeDir('partial-drifted')
    const ownedId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000010')
    const priorId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000011')
    const pool = storedPool(
      [
        [ownedId, record(owned, ['old'], '2026-07-24T00:00:00.000Z')],
        [priorId, record(prior, ['drift'], '2026-07-23T00:00:00.000Z')],
      ],
      { initialized: false, workspaceIds: [] },
    )
    const result = await harness({
      pool,
      sessions: [header('new', owned, 200), header('old', owned, 100), header('drift', drifted, 300)],
    })
    expect(result.registry.list().map(workspace => workspace.id)).toContain(ownedId)
    expect(result.registry.get(ownedId)!.sessionIds).toEqual(['new', 'old'])
    expect(result.registry.list().some(workspace => mainFolder(result.registry, workspace) === drifted)).toBe(false)
  })

  it('orders headerless partial records by prior order, then stable id', async () => {
    const first = await makeDir('fallback-first')
    const second = await makeDir('fallback-second')
    const firstId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000020')
    const secondId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000021')
    const entries: Array<[string, DirectoryWorkspaceRecord]> = [
      [secondId, record(second, [], '2026-07-24T00:00:00.000Z')],
      [firstId, record(first, [], '2026-07-24T00:00:00.000Z')],
    ]
    const prior = await harness({
      pool: storedPool(entries, { initialized: false, workspaceIds: [secondId, firstId] }),
    })
    expect(prior.registry.list().map(workspace => workspace.id)).toEqual([secondId, firstId])

    const byId = await harness({
      pool: storedPool(entries, { initialized: false, workspaceIds: [] }),
    })
    expect(byId.registry.list().map(workspace => workspace.id)).toEqual([firstId, secondId])
  })

  it('closes its domain on disposal and reloads the persisted stable order', async () => {
    const dir = await makeDir('replug')
    const result = await harness()
    const first = await result.registry.create(dir)
    await result.fiber.dispose()
    const nextFiber = result.ctx.use(WorkspaceRegistry)
    await nextFiber
    expect(result.ctx.workspaceRegistry.list().map(workspace => workspace.id)).toEqual([first.id])
    await nextFiber.dispose()
  })
})

describe('WorkspaceRegistry create and lookup', () => {
  it('accepts fully qualified roots and directories without accepting drive-relative paths', () => {
    expect(fullyQualifiedWorkspacePath('C:\\', 'win32')).toBe(true)
    expect(fullyQualifiedWorkspacePath('C:\\work', 'win32')).toBe(true)
    expect(fullyQualifiedWorkspacePath('\\\\server\\share', 'win32')).toBe(true)
    expect(defaultWorkspaceTitle('C:\\', 'win32')).toBe('C:\\')
    expect(defaultWorkspaceTitle('C:\\work', 'win32')).toBe('work')
    expect(defaultWorkspaceTitle('\\\\server\\share', 'win32')).toBe('share')
    expect(fullyQualifiedWorkspacePath('C:', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('C:work', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('\\work', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('.', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('/', 'linux')).toBe(true)
    expect(fullyQualifiedWorkspacePath('/work', 'darwin')).toBe(true)
    expect(defaultWorkspaceTitle('/', 'linux')).toBe('/')
    expect(defaultWorkspaceTitle('/work', 'darwin')).toBe('work')
    expect(fullyQualifiedWorkspacePath('work', 'linux')).toBe(false)
  })

  it('creates newest-first and idempotently reuses a canonical path without retitling', async () => {
    const firstDir = await makeDir('first')
    const secondDir = await makeDir('second')
    const alias = join(base, 'first-link')
    await symlink(firstDir, alias)
    const { registry, pool } = await harness()
    const first = await registry.create(firstDir, 'Original')
    const second = await registry.create(secondDir)
    const reused = await registry.create(alias, 'Ignored')
    expect(reused).toBe(first)
    expect(first.title).toBe('Original')
    expect(registry.list()).toEqual([second, first])
    expect(storedState(pool).workspaceIds).toEqual([second.id, first.id])
    expect(await registry.resolveByPath(alias)).toBe(first)
    expect(await registry.resolveByPath(await makeDir('unowned'))).toBeUndefined()
  })

  it('serializes concurrent same-path creates into one entity', async () => {
    const dir = await makeDir('concurrent')
    const { registry, pool } = await harness()
    const [left, right] = await Promise.all([
      registry.create(dir, 'Winner'),
      registry.create(dir, 'Loser'),
    ])
    expect(left).toBe(right)
    expect(registry.list()).toEqual([left])
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
  })

  it('allows a duplicate display name on a different canonical path', async () => {
    const firstDir = await makeDir('named-first')
    const secondDir = await makeDir('named-second')
    const { registry } = await harness()
    const first = await registry.create(firstDir, 'Shared')
    const second = await registry.create(secondDir, 'Shared')
    expect(first.title).toBe('Shared')
    expect(second.title).toBe('Shared')
    expect(registry.list()).toEqual([second, first])
  })

  it('rejects nonexistent and non-directory paths without changing order', async () => {
    const parent = await makeDir('invalid')
    const file = join(parent, 'plain.txt')
    await writeFile(file, 'file')
    const { registry } = await harness()
    await expect(registry.create(join(parent, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(registry.create(file)).rejects.toThrow(/not a directory/)
    await expect(registry.resolveByPath(join(parent, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(registry.list()).toEqual([])
  })

  it('rejects a resolvable relative path instead of adopting it from the Host cwd', async () => {
    const { registry } = await harness()
    const fromHostCwd = '.'
    await expect(registry.create(fromHostCwd)).rejects.toThrow(/fully qualified/)
    await expect(registry.resolveByPath(fromHostCwd)).rejects.toThrow(/fully qualified/)
    expect(registry.list()).toEqual([])
  })

  it('publishes nothing when the write of the new environment fails', async () => {
    const dir = await makeDir('environment-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { putAt: 1 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/selected bootstrap put failure/)
    expect(result.registry.list()).toEqual([])
    expect(storedEnvironments(pool).size).toBe(0)
    expect(storedState(pool).pendingMutation).toBeUndefined()
    expect(await result.registry.create(dir)).toBeDefined()
  })

  it('rolls back the provisional cache and the stored environment when the record write fails', async () => {
    const dir = await makeDir('write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { putAt: 2 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/selected bootstrap put failure/)
    expect(result.registry.list()).toEqual([])
    expect(storedEnvironments(pool).size).toBe(0)
    const created = await result.registry.create(dir)
    expect([...storedEnvironments(pool).keys()]).toEqual([created.defaultEnvironmentId])
  })

  it('does not publish a Workspace when its pending marker cannot be written', async () => {
    const dir = await makeDir('pending-marker-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 2 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/selected bootstrap marker failure/)
    expect(result.registry.list()).toEqual([])
    expect(pool.media.get('workspace')!.tables.get('workspaces')?.size ?? 0).toBe(0)
  })

  it('rolls back a record when registry-order persistence fails', async () => {
    const dir = await makeDir('order-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/marker failure/)
    expect(result.registry.list()).toEqual([])
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(0)
    expect(storedEnvironments(pool).size).toBe(0)
  })

  it('reports both order and rollback failures while retaining the recoverable record', async () => {
    const dir = await makeDir('rollback-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3, deleteAt: 1 }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
  })

  it('reports a record write and pending-marker rollback failure together', async () => {
    const dir = await makeDir('record-marker-rollback-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { putAt: 2, globalAt: 3 }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(storedState(pool)).toMatchObject({
      pendingMutation: { operation: 'create' },
    })
  })

  it('reports an order write and pending-marker rollback failure together', async () => {
    const dir = await makeDir('order-marker-rollback-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: [3, 4] }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(storedState(pool)).toMatchObject({
      pendingMutation: { operation: 'create' },
    })
  })

  it('deletes the registration with its environment and leaves its directory and session headers untouched', async () => {
    const dir = await makeDir('delete-registration')
    const result = await harness({ sessions: [header('kept-session', dir)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('kept-session'))
    const environmentId = workspace.defaultEnvironmentId

    await expect(result.registry.delete(workspace.id)).resolves.toBe(true)
    await expect(result.registry.delete(workspace.id)).resolves.toBe(false)
    expect(result.registry.get(workspace.id)).toBeUndefined()
    expect(result.registry.list()).toEqual([])
    expect(storedState(result.pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })
    expect(result.pool.media.get('workspace')!.tables.get('workspaces')!.has(workspace.id)).toBe(false)
    await expect(realpath(dir)).resolves.toBe(dir)
    expect(result.list).toHaveBeenCalledTimes(1)
    expect(result.open).not.toHaveBeenCalled()
    expect(result.stat).not.toHaveBeenCalled()

    // The environment goes with its workspace, and the next workspace for the directory gets one of its own.
    expect(result.registry.environments.get(environmentId)).toBeUndefined()
    expect(storedEnvironments(result.pool).size).toBe(0)
    const reregistered = await result.registry.create(dir)
    expect(reregistered.id).not.toBe(workspace.id)
    expect(mainFolder(result.registry, reregistered)).toBe(dir)
    expect(reregistered.defaultEnvironmentId).not.toBe(environmentId)
    expect([...storedEnvironments(result.pool).keys()]).toEqual([reregistered.defaultEnvironmentId])
    expect(reregistered.sessionIds).toEqual([])
  })

  it('rolls registry order and cache back when record deletion fails', async () => {
    const dir = await makeDir('delete-rollback')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { deleteAt: 1 }),
    })
    const workspace = await result.registry.create(dir)

    await expect(result.registry.delete(workspace.id)).rejects.toThrow(/selected rollback delete failure/)
    expect(result.registry.get(workspace.id)).toBe(workspace)
    expect(result.registry.list()).toEqual([workspace])
    expect(storedState(pool).workspaceIds).toEqual([workspace.id])
    expect(storedRecord(pool, workspace.id)).toMatchObject({ defaultEnvironmentId: workspace.defaultEnvironmentId })
    expect(storedEnvironments(pool).has(workspace.defaultEnvironmentId)).toBe(true)
  })

  it('commits deletion and leaves a recoverable marker when marker cleanup fails', async () => {
    const dir = await makeDir('delete-marker-cleanup')
    const pool = new MemoryMediaPool()
    const first = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 5 }),
    })
    const workspace = await first.registry.create(dir)

    await expect(first.registry.delete(workspace.id)).resolves.toBe(true)
    expect(first.registry.list()).toEqual([])
    expect(storedState(pool)).toEqual({
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      pendingMutation: { operation: 'delete', workspaceId: workspace.id },
    })
    const reregistered = await first.registry.create(dir)
    expect(reregistered.id).not.toBe(workspace.id)
    expect(storedState(pool)).toEqual({
      initialized: true,
      workspaceIds: [reregistered.id],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    })
    await first.fiber.dispose()

    const restarted = await harness({ pool })
    expect(restarted.registry.list().map(item => item.id)).toEqual([reregistered.id])
  })

  it('removes the environment of a deleted workspace at the next operation when its own deletion failed', async () => {
    const dir = await makeDir('delete-environment-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { deleteAt: 2 }),
    })
    const warn = vi.spyOn(result.ctx.logger, 'warn').mockImplementation(() => {})
    const workspace = await result.registry.create(dir)
    const environmentId = workspace.defaultEnvironmentId

    // The workspace record is deleted first, so the deletion stands; the marker stays for recovery.
    await expect(result.registry.delete(workspace.id)).resolves.toBe(true)
    expect(result.registry.list()).toEqual([])
    expect(storedEnvironments(pool).has(environmentId)).toBe(true)
    expect(storedState(pool).pendingMutation).toEqual({ operation: 'delete', workspaceId: workspace.id })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('its environment or pending marker could not be cleared'))

    const next = await result.registry.create(await makeDir('delete-environment-failure-next'))
    expect([...storedEnvironments(pool).keys()]).toEqual([next.defaultEnvironmentId])
    expect(storedState(pool).pendingMutation).toBeUndefined()
  })

  it('keeps the failed deletion unpublished when record and order rollback both fail', async () => {
    const dir = await makeDir('delete-double-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { deleteAt: 1, globalAt: 5 }),
    })
    const workspace = await result.registry.create(dir)

    await expect(result.registry.delete(workspace.id)).rejects.toBeInstanceOf(AggregateError)
    expect(result.registry.get(workspace.id)).toBeUndefined()
    expect(storedState(pool)).toMatchObject({
      workspaceIds: [],
      pendingMutation: { operation: 'delete', workspaceId: workspace.id },
    })
  })

  it('rejects table access before the registry has started', async () => {
    const dir = await makeDir('unstarted')
    const registry = new WorkspaceRegistry(new Context())
    await expect(registry.create(dir)).rejects.toThrow(/not started/)
    expect(() => registry.list()).toThrow(/not started/)
    const internals = registry as unknown as { requireTable(): unknown }
    expect(() => internals.requireTable()).toThrow(/not started/)
  })
})

describe('Workspace registry ordering', () => {
  it('moves a workspace before an anchor or to the end and restores that order after restart', async () => {
    const firstDir = await makeDir('order-first')
    const secondDir = await makeDir('order-second')
    const thirdDir = await makeDir('order-third')
    const result = await harness()
    const first = await result.registry.create(firstDir)
    const second = await result.registry.create(secondDir)
    const third = await result.registry.create(thirdDir)
    expect(result.registry.list().map(item => item.id)).toEqual([third.id, second.id, first.id])

    await expect(result.registry.insertBefore(first.id, second.id))
      .resolves.toEqual([third.id, first.id, second.id])
    await expect(result.registry.insertBefore(third.id))
      .resolves.toEqual([first.id, second.id, third.id])
    expect(storedState(result.pool).workspaceIds).toEqual([first.id, second.id, third.id])

    const restarted = await harness({ pool: result.pool })
    expect(restarted.registry.list().map(item => item.id)).toEqual([first.id, second.id, third.id])
  })

  it('keeps self-anchored and already-positioned moves write-free and rejects unknown ids', async () => {
    const firstDir = await makeDir('order-noop-first')
    const secondDir = await makeDir('order-noop-second')
    const result = await harness()
    const first = await result.registry.create(firstDir)
    const second = await result.registry.create(secondDir)
    const written = result.changes.length

    await result.registry.insertBefore(second.id, second.id)
    await result.registry.insertBefore(second.id, first.id)
    await result.registry.insertBefore(first.id)
    expect(result.changes).toHaveLength(written)
    expect(result.registry.list().map(item => item.id)).toEqual([second.id, first.id])

    await expect(result.registry.insertBefore(brandString<WorkspaceId>('missing')))
      .rejects.toBeInstanceOf(WorkspaceOrderInvalidError)
    await expect(result.registry.insertBefore(second.id, brandString<WorkspaceId>('missing-anchor')))
      .rejects.toMatchObject({ workspaceId: 'missing-anchor' })
    expect(result.changes).toHaveLength(written)
  })
})

describe('Workspace session ordering', () => {
  it('prepends new attaches and keeps repeat attach idempotent', async () => {
    const dir = await makeDir('attach-order')
    const result = await harness()
    result.setSessions([
      header('s1', dir, 1),
      header('s2', dir, 2),
    ])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('s1'))
    await workspace.attachSession(brandString<SessionId>('s2'))
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
    await workspace.attachSession(brandString<SessionId>('s1'))
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
    expect(workspace.getSessionHeaders()).toEqual([header('s2', dir, 2), header('s1', dir, 1)])
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['s2', 's1'])
  })

  it('includes a newly created and attached Session in later header lists', async () => {
    const dir = await makeDir('attach-headers')
    const result = await harness()
    result.setSessions([header('s1', dir, 1)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('s1'))
    const before = workspace.getSessionHeaders()
    expect(before).toEqual([header('s1', dir, 1)])

    result.setSessions([header('s1', dir, 1), header('s2', dir, 2)])
    await workspace.attachSession(brandString<SessionId>('s2'))
    expect(workspace.getSessionHeaders()).toEqual([header('s2', dir, 2), header('s1', dir, 1)])
    expect(before).toEqual([header('s1', dir, 1)])
  })

  it('moves one id before an anchor or to the end, durably', async () => {
    const dir = await makeDir('insert-before')
    const result = await harness()
    result.setSessions([header('s1', dir, 1), header('s2', dir, 2), header('s3', dir, 3)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('s1'))
    await workspace.attachSession(brandString<SessionId>('s2'))
    await workspace.attachSession(brandString<SessionId>('s3'))
    expect(workspace.sessionIds).toEqual(['s3', 's2', 's1'])

    await workspace.insertSessionBefore(brandString<SessionId>('s1'), brandString<SessionId>('s2'))
    expect(workspace.sessionIds).toEqual(['s3', 's1', 's2'])
    await workspace.insertSessionBefore(brandString<SessionId>('s3'))
    expect(workspace.sessionIds).toEqual(['s1', 's2', 's3'])
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['s1', 's2', 's3'])
  })

  it('treats self-anchored and already-in-place moves as no-ops without writing', async () => {
    const dir = await makeDir('insert-noop')
    const result = await harness()
    result.setSessions([header('s1', dir, 1), header('s2', dir, 2)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('s1'))
    await workspace.attachSession(brandString<SessionId>('s2'))
    const written = result.changes.length

    await workspace.insertSessionBefore(brandString<SessionId>('s1'), brandString<SessionId>('s1'))
    await workspace.insertSessionBefore(brandString<SessionId>('s2'), brandString<SessionId>('s1'))
    await workspace.insertSessionBefore(brandString<SessionId>('s1'))
    await workspace.detachSession(brandString<SessionId>('absent'))
    expect(result.changes).toHaveLength(written)
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
  })

  it('rejects moves naming an unaccounted session or anchor', async () => {
    const dir = await makeDir('insert-invalid')
    const result = await harness()
    result.setSessions([header('s1', dir, 1)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('s1'))
    const written = result.changes.length

    await expect(workspace.insertSessionBefore(brandString<SessionId>('ghost')))
      .rejects.toBeInstanceOf(WorkspaceMoveInvalidError)
    await expect(workspace.insertSessionBefore(brandString<SessionId>('s1'), brandString<SessionId>('ghost')))
      .rejects.toThrow(/anchor session is not accounted/)
    expect(result.changes).toHaveLength(written)
    expect(workspace.sessionIds).toEqual(['s1'])
  })

  it('validates a lazy live session without requiring it in persistence.list()', async () => {
    const dir = await makeDir('live')
    const result = await harness({ sessions: [], liveSessions: [header('live', dir, 1)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('live'))
    expect(workspace.sessionIds).toEqual(['live'])
    expect(result.list).toHaveBeenCalledTimes(1)
  })

  it('accounts a Session whatever directory its header records, and rejects an unknown id', async () => {
    const dir = await makeDir('by-id')
    const elsewhere = await makeDir('elsewhere')
    const gone = await makeDir('gone')
    const file = join(base, 'cwd-file')
    await writeFile(file, 'file')
    const result = await harness()
    result.setSessions([
      header('elsewhere', elsewhere),
      header('no-cwd'),
      header('gone', gone),
      header('file', file),
    ])
    await rm(gone, { recursive: true })
    const workspace = await result.registry.create(dir)
    for (const id of ['elsewhere', 'no-cwd', 'gone', 'file']) await workspace.attachSession(brandString<SessionId>(id))
    await expect(workspace.attachSession(brandString<SessionId>('unknown'))).rejects.toThrow(/no such session/)
    expect(workspace.sessionIds).toEqual(['file', 'gone', 'no-cwd', 'elsewhere'])
    expect(result.registry.resolveBySession(brandString<SessionId>('gone'))).toBe(workspace)
    expect(result.registry.resolveBySession(brandString<SessionId>('unknown'))).toBeUndefined()
  })

  it('refuses to account a Session that another workspace accounts', async () => {
    const result = await harness()
    result.setSessions([header('shared', await makeDir('owner-cwd'))])
    const owner = await result.registry.create(await makeDir('owner'))
    const other = await result.registry.create(await makeDir('other'))
    await owner.attachSession(brandString<SessionId>('shared'))
    const written = result.changes.length

    const refused = other.attachSession(brandString<SessionId>('shared'))
    await expect(refused).rejects.toBeInstanceOf(WorkspaceSessionOwnedError)
    await expect(refused).rejects.toMatchObject({ sessionId: 'shared', ownerId: owner.id })
    expect(result.changes).toHaveLength(written)
    expect(other.sessionIds).toEqual([])

    await owner.detachSession(brandString<SessionId>('shared'))
    await other.attachSession(brandString<SessionId>('shared'))
    expect(result.registry.resolveBySession(brandString<SessionId>('shared'))).toBe(other)
  })

  it('decides detach/attach membership at domain write-chain slots', async () => {
    const dir = await makeDir('race')
    const result = await harness({ sessions: [header('s1', dir)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('s1'))
    const detached = workspace.detachSession(brandString<SessionId>('s1'))
    const attached = workspace.attachSession(brandString<SessionId>('s1'))
    await Promise.all([detached, attached])
    expect(workspace.sessionIds).toEqual(['s1'])
  })

})

describe('membership projection', () => {
  it('preserves owned sessions and manual order after directory removal and restart', async () => {
    const dir = await makeDir('removed-owned')
    const sessions = [header('first', dir), header('second', dir)]
    const initial = await harness()
    onTestFinished(() => initial.ctx.fiber.dispose())
    initial.setSessions(sessions)
    const workspace = await initial.registry.create(dir)
    await workspace.attachSession(brandString<SessionId>('first'))
    await workspace.attachSession(brandString<SessionId>('second'))
    await initial.ctx.fiber.dispose()
    await rm(dir, { recursive: true })

    const restarted = await harness({ pool: initial.pool, sessions: [...sessions, header('later', dir)] })
    onTestFinished(() => restarted.ctx.fiber.dispose())
    const restored = restarted.registry.get(workspace.id)!
    expect(restored.sessionIds).toEqual(['second', 'first'])
    // The environment keeps the folder it stores while the directory is gone.
    expect(mainFolder(restarted.registry, restored)).toBe(dir)
    await restored.setTitle('Still owned')
    await restored.insertSessionBefore(brandString<SessionId>('first'), brandString<SessionId>('second'))
    expect(storedRecord(initial.pool, workspace.id).sessionIds).toEqual(['first', 'second'])
    await restored.attachSession(brandString<SessionId>('later'))
    expect(restored.sessionIds).toEqual(['later', 'first', 'second'])
    await restarted.ctx.fiber.dispose()

    const again = await harness({ pool: initial.pool, sessions })
    onTestFinished(() => again.ctx.fiber.dispose())
    expect(again.registry.get(workspace.id)!.sessionIds).toEqual(['first', 'second'])
  })

  it('preserves an owned session when its symlink target disappears without bootstrapping missing paths', async () => {
    const target = await makeDir('removed-symlink-target')
    const alias = join(base, 'removed-symlink-alias')
    await symlink(target, alias, 'junction')
    const sessions = [header('linked', alias)]
    const initial = await harness()
    onTestFinished(() => initial.ctx.fiber.dispose())
    initial.setSessions(sessions)
    const workspace = await initial.registry.create(target)
    await workspace.attachSession(brandString<SessionId>('linked'))
    await initial.ctx.fiber.dispose()
    await rm(target, { recursive: true })

    const restarted = await harness({ pool: initial.pool, sessions })
    onTestFinished(() => restarted.ctx.fiber.dispose())
    expect(restarted.registry.get(workspace.id)!.sessionIds).toEqual(['linked'])
    const fresh = await harness({ sessions })
    onTestFinished(() => fresh.ctx.fiber.dispose())
    expect(fresh.registry.list()).toEqual([])
  })

  it('founds no workspace for a directory that disappears between realpath and stat during the bootstrap', async () => {
    const dir = await makeDir('stat-missing')
    const normalize = workspacePaths.realpathNormalize
    const spy = vi.spyOn(workspacePaths, 'realpathNormalize').mockImplementation(async (path) => {
      const canonical = await normalize(path)
      if (path === dir) await rm(dir, { recursive: true })
      return canonical
    })
    onTestFinished(() => { spy.mockRestore() })
    const result = await harness({ sessions: [header('vanished', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    expect(result.registry.list()).toEqual([])
    expect(storedState(result.pool).initialized).toBe(true)
  })

  it('validates indexConcurrency as a positive integer that defaults to 4', () => {
    expect(WorkspaceRegistry.Config({}).indexConcurrency).toBe(4)
    expect(WorkspaceRegistry.Config({ indexConcurrency: 1 }).indexConcurrency).toBe(1)
    expect(() => WorkspaceRegistry.Config({ indexConcurrency: 0 })).toThrow()
    expect(() => WorkspaceRegistry.Config({ indexConcurrency: 1.5 })).toThrow()
  })

  it('resolves each distinct cwd once during the bootstrap, within indexConcurrency, and never afterwards', async () => {
    const dirs = [await makeDir('distinct-a'), await makeDir('distinct-b'), await makeDir('distinct-c')]
    const missing = join(base, 'distinct-missing')
    const sessions = [...dirs, missing].flatMap((dir, index) => [
      header(`distinct-${index}-older`, dir, index * 10),
      header(`distinct-${index}-newer`, dir, index * 10 + 1),
    ])
    const normalize = workspacePaths.realpathNormalize
    const resolutions: string[] = []
    let inFlight = 0
    let maxInFlight = 0
    const spy = vi.spyOn(workspacePaths, 'realpathNormalize').mockImplementation(async (path) => {
      resolutions.push(path)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await scheduler.wait(5)
        return await normalize(path)
      } finally {
        inFlight -= 1
      }
    })
    onTestFinished(() => { spy.mockRestore() })

    const result = await harness({ sessions, config: { indexConcurrency: 2 } })
    onTestFinished(() => result.ctx.fiber.dispose())
    expect([...resolutions].sort()).toEqual([...dirs, missing].sort())
    expect(maxInFlight).toBe(2)
    expect(result.registry.list().map(workspace => [mainFolder(result.registry, workspace), workspace.sessionIds])).toEqual(
      dirs.map((dir, index) => [dir, [`distinct-${index}-newer`, `distinct-${index}-older`]]).reverse(),
    )

    // A later header index and a restart of the initialized registry read no Session directory.
    resolutions.length = 0
    await expect(result.registry.pinSession(brandString<SessionId>('distinct-unknown'))).rejects.toThrow(/no such session/)
    await result.ctx.fiber.dispose()
    const restarted = await harness({ pool: result.pool, sessions })
    onTestFinished(() => restarted.ctx.fiber.dispose())
    expect(restarted.registry.list()).toHaveLength(dirs.length)
    expect(resolutions).toEqual([])
  })

  it.each(['EACCES', 'ELOOP', 'ENOTDIR'])('founds no workspace for a cwd that fails with %s during the bootstrap', async (code) => {
    const dir = await makeDir(`path-error-${code}`)
    const spy = vi.spyOn(workspacePaths, 'realpathNormalize').mockRejectedValue(Object.assign(new Error(code), { code }))
    onTestFinished(() => { spy.mockRestore() })
    const result = await harness({ sessions: [header('unresolved', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    expect(result.registry.list()).toEqual([])
  })

  it('keeps an accounted Session listed when a later header index records another directory for it', async () => {
    const dir = await makeDir('reindexed')
    const elsewhere = await makeDir('reindexed-elsewhere')
    const id = brandString<WorkspaceId>('reindexed-workspace')
    const pool = storedPool([[id, record(dir, ['kept'])]], { initialized: true, workspaceIds: [id] })
    const result = await harness({ pool, sessions: [header('kept', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    const workspace = result.registry.get(id)!
    result.setSessions([header('kept', elsewhere), header('trigger', elsewhere)])
    await result.registry.pinSession(brandString<SessionId>('trigger'))
    expect(workspace.sessionIds).toEqual(['kept'])
    expect(workspace.getSessionHeaders()).toEqual([header('kept', elsewhere)])
  })

  it('filters only the accounted ids that have no Session header, and prunes them at the next write', async () => {
    const dir = await makeDir('candidate-validation')
    const elsewhere = await makeDir('candidate-elsewhere')
    const missing = join(base, 'candidate-missing')
    const file = join(base, 'candidate-file')
    await writeFile(file, 'not a directory')
    const id = brandString<WorkspaceId>('candidate-validation')
    const pool = storedPool(
      [[id, record(dir, ['missing-dir', 'no-header', 'no-cwd', 'relative', 'file', 'elsewhere'])]],
      { initialized: true, workspaceIds: [id] },
    )
    const result = await harness({
      pool,
      sessions: [
        header('missing-dir', missing), header('no-cwd'), header('relative', 'relative-missing'),
        header('file', file), header('elsewhere', elsewhere), header('unowned', missing),
      ],
    })
    onTestFinished(() => result.ctx.fiber.dispose())
    const workspace = result.registry.get(id)!
    expect(workspace.sessionIds).toEqual(['missing-dir', 'no-cwd', 'relative', 'file', 'elsewhere'])
    expect(workspace.getSessionHeaders().map(entry => entry.id)).toEqual(workspace.sessionIds)
    expect(result.list).toHaveBeenCalledTimes(1)
    expect(storedRecord(pool, id).sessionIds).toContain('no-header')
    await workspace.setTitle('Validated')
    expect(storedRecord(pool, id).sessionIds).toEqual(['missing-dir', 'no-cwd', 'relative', 'file', 'elsewhere'])
  })

  it('detaches and accounts again a Session whose directory is gone', async () => {
    const dir = await makeDir('reattach-missing')
    const id = brandString<WorkspaceId>('reattach-missing')
    const pool = storedPool([[id, record(dir, ['restored'])]], { initialized: true, workspaceIds: [id] })
    await rm(dir, { recursive: true })
    const result = await harness({ pool, sessions: [header('restored', dir)] })
    onTestFinished(() => result.ctx.fiber.dispose())
    const workspace = result.registry.get(id)!
    await workspace.detachSession(brandString<SessionId>('restored'))
    expect(workspace.sessionIds).toEqual([])
    await workspace.attachSession(brandString<SessionId>('restored'))
    expect(workspace.sessionIds).toEqual(['restored'])
  })

  it.each([
    ['without a kind, as an unreleased build of this domain stored it', (path: string): unknown => ({ path })],
    ['of a kind this release does not know', (path: string): unknown => ({ kind: 'device', path })],
  ])('refuses to start over an environment whose resource is %s', async (_label, resource) => {
    const dir = await makeDir('resource-kind')
    const id = '00000000-0000-4000-8000-000000000004'
    const stamp = '2026-07-24T00:00:00.000Z'
    const pool = new MemoryMediaPool()
    pool.media.set('workspace', {
      tables: new Map([
        ['workspaces', new Map<string, unknown>([
          [id, { title: 'kinds', defaultEnvironmentId: 'environment-1', sessionIds: [], createdAt: stamp, updatedAt: stamp }],
        ])],
        ['environments', new Map<string, unknown>([
          ['environment-1', { resources: [resource(dir)], createdAt: stamp, updatedAt: stamp }],
        ])],
      ]),
      global: { initialized: true, workspaceIds: [id] },
    })
    pool.versions.set('workspace', 3)
    // The record is refused when the domain opens: no reader guesses what a resource without a known kind is.
    await expect(harness({ pool })).rejects.toMatchObject({ code: 'invalid-record' })
  })

  it('rejects duplicate session ownership, a missing or shared default environment, and initialized order drift', async () => {
    const first = await makeDir('corrupt-first')
    const second = await makeDir('corrupt-second')
    const firstId = '00000000-0000-4000-8000-000000000002'
    const secondId = '00000000-0000-4000-8000-000000000003'
    const duplicateSession = storedPool(
      [[firstId, record(first, ['dup'])], [secondId, record(second, ['dup'])]],
      { initialized: true, workspaceIds: [brandString<WorkspaceId>(firstId), brandString<WorkspaceId>(secondId)] },
    )
    await expect(harness({ pool: duplicateSession })).rejects.toThrow(/accounted/)

    const missingEnvironment = new MemoryMediaPool()
    missingEnvironment.media.set('workspace', {
      tables: new Map([['workspaces', new Map<string, unknown>([[firstId, {
        title: 'corrupt-first',
        defaultEnvironmentId: 'no-such-environment',
        sessionIds: [],
        createdAt: '2026-07-24T00:00:00.000Z',
        updatedAt: '2026-07-24T00:00:00.000Z',
      }]])]]),
      global: { initialized: true, workspaceIds: [firstId] },
    })
    missingEnvironment.versions.set('workspace', 3)
    await expect(harness({ pool: missingEnvironment })).rejects.toThrow(/names the missing environment 'no-such-environment'/)

    const stamp = '2026-07-24T00:00:00.000Z'
    const sharing = (title: string): unknown =>
      ({ title, defaultEnvironmentId: 'shared-environment', sessionIds: [], createdAt: stamp, updatedAt: stamp })
    const sharedEnvironment = new MemoryMediaPool()
    sharedEnvironment.media.set('workspace', {
      tables: new Map([
        ['workspaces', new Map<string, unknown>([[firstId, sharing('corrupt-first')], [secondId, sharing('corrupt-second')]])],
        ['environments', new Map<string, unknown>([
          ['shared-environment', { resources: [{ kind: 'dir', path: first }], createdAt: stamp, updatedAt: stamp }],
        ])],
      ]),
      global: { initialized: true, workspaceIds: [firstId, secondId] },
    })
    sharedEnvironment.versions.set('workspace', 3)
    await expect(harness({ pool: sharedEnvironment })).rejects.toThrow(
      new RegExp(`environment 'shared-environment' is named by both workspace '${firstId}' and workspace '${secondId}'`),
    )

    const orphan = storedPool(
      [[firstId, record(first, [])], [secondId, record(second, [])]],
      { initialized: true, workspaceIds: [brandString<WorkspaceId>(firstId)] },
    )
    await expect(harness({ pool: orphan })).rejects.toThrow(/absent from registry order/)

    const repeated = storedPool(
      [[firstId, record(first, [])]],
      { initialized: true, workspaceIds: [brandString<WorkspaceId>(firstId), brandString<WorkspaceId>(firstId)] },
    )
    await expect(harness({ pool: repeated })).rejects.toThrow(/repeats workspace/)

    const missing = storedPool(
      [],
      { initialized: true, workspaceIds: [brandString<WorkspaceId>(firstId)] },
    )
    await expect(harness({ pool: missing })).rejects.toThrow(/references missing workspace/)
  })

  it('fails list if the durable order and entity cache are externally diverged', async () => {
    const dir = await makeDir('cache-diverged')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    const internals = result.registry as unknown as { entities: Map<WorkspaceId, unknown> }
    internals.entities.delete(workspace.id)
    expect(() => result.registry.list()).toThrow(/references missing workspace/)
  })

  it('recovers only an explicitly marked interrupted create or delete', async () => {
    const createDir = await makeDir('pending-create')
    const deleteDir = await makeDir('pending-delete')
    const createId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000004')
    const deleteId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000005')

    const keptId = brandString<WorkspaceId>('00000000-0000-4000-8000-0000000000a4')
    const interruptedCreate = storedPool(
      [[createId, record(createDir, [])], [keptId, record(await makeDir('pending-kept'), [])]],
      {
        initialized: true,
        workspaceIds: [keptId],
        pendingMutation: { operation: 'create', workspaceId: createId },
      },
    )
    const createRecovery = await harness({ pool: interruptedCreate })
    expect(createRecovery.registry.list().map(workspace => workspace.id)).toEqual([keptId])
    expect(interruptedCreate.media.get('workspace')!.tables.get('workspaces')!.has(createId)).toBe(false)
    // Recovery runs before the version 2 rewrite; the record it keeps gets its environment afterwards.
    expect([...storedEnvironments(interruptedCreate).keys()]).toEqual([createRecovery.registry.get(keptId)!.defaultEnvironmentId])
    expect(storedState(interruptedCreate)).toEqual({
      initialized: true, workspaceIds: [keptId], archivedSessionIds: [], pinnedSessionIds: [],
    })

    const interruptedDelete = storedPool(
      [[deleteId, record(deleteDir, [])]],
      {
        initialized: true,
        workspaceIds: [],
        pendingMutation: { operation: 'delete', workspaceId: deleteId },
      },
    )
    const deleteRecovery = await harness({ pool: interruptedDelete })
    expect(deleteRecovery.registry.list()).toEqual([])
    expect(interruptedDelete.media.get('workspace')!.tables.get('workspaces')!.has(deleteId)).toBe(false)
    expect(storedState(interruptedDelete)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] })

    const corruptPending = storedPool(
      [[deleteId, record(deleteDir, [])]],
      {
        initialized: true,
        workspaceIds: [deleteId],
        pendingMutation: { operation: 'delete', workspaceId: deleteId },
      },
    )
    await expect(harness({ pool: corruptPending })).rejects.toThrow(/still present in registry order/)
  })
})

describe('workspace mutation', () => {
  it('keeps createdAt stable, advances updatedAt, and preserves snapshot on write failure', async () => {
    const dir = await makeDir('timestamps')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    const createdAt = workspace.createdAt
    expect(workspace.updatedAt).toBe(createdAt)
    await workspace.setTitle('kept')
    expect(workspace.createdAt).toBe(createdAt)
    expect(Date.parse(workspace.updatedAt)).toBeGreaterThanOrEqual(Date.parse(createdAt))
    result.pool.failNextWrites = 1
    await expect(workspace.setTitle('lost')).rejects.toThrow(/injected/)
    expect(workspace.title).toBe('kept')
  })

  it('rejects table access to environments before the registry has started', () => {
    const registry = new WorkspaceRegistry(new Context())
    expect(() => registry.environments.get(brandString<EnvironmentId>('any'))).toThrow(/not started/)
  })
})

describe('registry-global session archive', () => {
  it('archives durably in order, idempotently skips repeats, and leaves accounting untouched', async () => {
    const dir = await makeDir('archive-home')
    const result = await harness({ sessions: [header('kept', dir, 100), header('gone', dir, 200)] })
    const workspace = result.registry.list()[0]!
    expect(result.registry.archivedSessionIds).toEqual([])

    await result.registry.archiveSession(brandString<SessionId>('gone'))
    expect(result.registry.archivedSessionIds).toEqual(['gone'])
    // Archiving is a display-set write: the workspace account keeps the id.
    expect(workspace.sessionIds).toContain('gone')
    expect(storedState(result.pool).archivedSessionIds).toEqual(['gone'])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.archiveSession(brandString<SessionId>('gone'))
    expect(result.registry.archivedSessionIds).toEqual(['gone'])
    // The idempotent repeat neither rewrites the medium nor emits a change.
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)

    await result.registry.archiveSession(brandString<SessionId>('kept'))
    expect(result.registry.archivedSessionIds).toEqual(['gone', 'kept'])
  })

  it('accepts unaccounted and live sessions but rejects unknown ids without writing', async () => {
    const dir = await makeDir('archive-strays')
    const live = await makeDir('archive-live')
    const result = await harness({
      sessions: [header('stray', dir, 100)],
      liveSessions: [header('live-only', live, 200)],
    })
    await result.registry.archiveSession(brandString<SessionId>('stray'))
    await result.registry.archiveSession(brandString<SessionId>('live-only'))
    expect(result.registry.archivedSessionIds).toEqual(['stray', 'live-only'])

    await expect(result.registry.archiveSession(brandString<SessionId>('ghost')))
      .rejects.toThrow(/cannot archive session 'ghost'/)
    expect(storedState(result.pool).archivedSessionIds).toEqual(['stray', 'live-only'])
  })

  it('propagates a persistence-listing failure instead of reporting an unknown session', async () => {
    const result = await harness({ sessions: [] })
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))
    // The storage fault is the error — never WorkspaceUnknownSessionError,
    // which the API layer would misreport as session-not-found.
    await expect(result.registry.archiveSession(brandString<SessionId>('unlisted')))
      .rejects.toThrow(/persistence backend down/)
    expect(storedState(result.pool).archivedSessionIds).toEqual([])
  })

  it('refuses a session the activity waterfall reports active and writes nothing', async () => {
    const dir = await makeDir('archive-active')
    const result = await harness({ sessions: [header('busy', dir, 100), header('quiet', dir, 200)] })
    const asked: SessionId[] = []
    result.ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      asked.push(sessionId)
      const rest = await next()
      return sessionId === 'busy'
        ? [{ kind: 'probe' }, { kind: 'probe-items', items: [{ id: 'item-1', label: 'build' }] }, ...rest]
        : rest
    })

    await expect(result.registry.archiveSession(brandString<SessionId>('busy'))).rejects.toMatchObject({
      name: 'WorkspaceActiveSessionError',
      sessionId: 'busy',
      activity: [{ kind: 'probe' }, { kind: 'probe-items', items: [{ id: 'item-1', label: 'build' }] }],
    })
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(storedState(result.pool).archivedSessionIds).toEqual([])
    expect(result.changes.filter(change => change.table === '')).toEqual([])

    await result.registry.archiveSession(brandString<SessionId>('quiet'))
    expect(result.registry.archivedSessionIds).toEqual(['quiet'])
    expect(asked).toEqual(['busy', 'quiet'])

    // The idempotent repeat resolves before any activity question is asked.
    await result.registry.archiveSession(brandString<SessionId>('quiet'))
    expect(asked).toEqual(['busy', 'quiet'])
  })

  it('with stopActivity, writes the archive and then asks providers to stop, even when one of them fails', async () => {
    const dir = await makeDir('archive-stop')
    const result = await harness({ sessions: [header('busy', dir, 100)] })
    const order: string[] = []
    result.ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      order.push(`activity:${sessionId}`)
      return [{ kind: 'probe' }, ...(await next())]
    })
    result.ctx.on('workspace/session-stop', ({ sessionIds }) => { order.push(`stop:${sessionIds.join(',')}`) })
    result.ctx.on('workspace/session-stop', () => { throw new Error('job kill exploded') })
    result.ctx.on('domain/changed', (change) => { if (change.table === '') order.push('write') })
    const warn = vi.spyOn(result.ctx.logger, 'warn').mockImplementation(() => {})

    await result.registry.archiveSession(brandString<SessionId>('busy'), { stopActivity: true })
    expect(result.registry.archivedSessionIds).toEqual(['busy'])
    expect(storedState(result.pool).archivedSessionIds).toEqual(['busy'])
    // The archive write lands first, so a provider's gate sees the archived
    // set before any stop-induced wake; the activity question is not asked
    // because the caller already chose to stop what runs.
    expect(order).toEqual(['write', 'stop:busy'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('job kill exploded'))

    // A repeat resolves before stopping anything again.
    order.length = 0
    await result.registry.archiveSession(brandString<SessionId>('busy'), { stopActivity: true })
    expect(order).toEqual([])
    // An unknown session is still refused before any provider is asked to stop.
    await expect(result.registry.archiveSession(brandString<SessionId>('ghost'), { stopActivity: true }))
      .rejects.toThrow(/cannot archive session 'ghost'/)
    expect(order).toEqual([])
  })

  it('asks about activity only after the session is known, and archives when every listener delegates', async () => {
    const dir = await makeDir('archive-quiet')
    const result = await harness({ sessions: [header('known', dir, 100)] })
    const asked: SessionId[] = []
    result.ctx.on('workspace/session-activity', ({ sessionId }, next) => {
      asked.push(sessionId)
      return next()
    })
    await expect(result.registry.archiveSession(brandString<SessionId>('ghost')))
      .rejects.toThrow(/cannot archive session 'ghost'/)
    expect(asked).toEqual([])

    await result.registry.archiveSession(brandString<SessionId>('known'))
    expect(asked).toEqual(['known'])
    expect(result.registry.archivedSessionIds).toEqual(['known'])
  })

  it('restores the archive set across restarts and defaults it for pre-field media', async () => {
    const dir = await makeDir('archive-restart')
    const pool = new MemoryMediaPool()
    const first = await harness({ pool, sessions: [header('s1', dir, 100)] })
    await first.registry.archiveSession(brandString<SessionId>('s1'))
    await first.fiber.dispose()

    const second = await harness({ pool, sessions: [header('s1', dir, 100)] })
    expect(second.registry.archivedSessionIds).toEqual(['s1'])
    await second.fiber.dispose()

    // A medium written before the field existed parses through the schema default.
    const legacyId = brandString<WorkspaceId>('00000000-0000-4000-8000-00000000000a')
    const legacy = storedPool(
      [[legacyId, record(dir, [])]],
      { initialized: true, workspaceIds: [legacyId] },
    )
    const upgraded = await harness({ pool: legacy })
    expect(upgraded.registry.archivedSessionIds).toEqual([])
  })
})

describe('archiving one Workspace\'s sessions', () => {
  it('archives every unarchived member in one write, drops their pins, and keeps the Workspace and accounting', async () => {
    const dir = await makeDir('archive-all-home')
    const other = await makeDir('archive-all-other')
    const result = await harness({
      sessions: [header('one', dir, 100), header('two', dir, 200), header('done', dir, 300), header('elsewhere', other, 400)],
    })
    const workspace = result.registry.list().find(entry => mainFolder(result.registry, entry).endsWith('archive-all-home'))!
    await result.registry.archiveSession(brandString<SessionId>('done'))
    await result.registry.pinSession(brandString<SessionId>('one'))
    await result.registry.pinSession(brandString<SessionId>('elsewhere'))
    const archivedFollowUps: SessionId[] = []
    result.ctx.on('workspace/session-archived', ({ sessionId }) => { archivedFollowUps.push(sessionId) })
    const writesBefore = result.changes.filter(change => change.table === '').length

    const archived = await result.registry.archiveAllSessions(workspace.id)
    expect(archived).toEqual(workspace.sessionIds.filter(id => id !== 'done'))
    expect(new Set(archived)).toEqual(new Set(['one', 'two']))
    expect(result.registry.archivedSessionIds).toEqual(['done', ...archived!])
    expect(storedState(result.pool).archivedSessionIds).toEqual(['done', ...archived!])
    expect(result.registry.pinnedSessionIds).toEqual(['elsewhere'])
    expect(result.changes.filter(change => change.table === '').length).toBe(writesBefore + 1)
    expect([...archivedFollowUps].sort()).toEqual([...archived!].sort())
    expect(result.registry.get(workspace.id)?.sessionIds).toEqual(workspace.sessionIds)

    // Nothing remains to archive: no write, an empty result.
    await expect(result.registry.archiveAllSessions(workspace.id)).resolves.toEqual([])
    expect(result.changes.filter(change => change.table === '').length).toBe(writesBefore + 1)
    // Deleting the Workspace keeps the archive set.
    await result.registry.delete(workspace.id)
    expect(result.registry.archivedSessionIds).toEqual(['done', ...archived!])
  })

  it('refuses without writing while any member is active, naming every active member', async () => {
    const dir = await makeDir('archive-all-active')
    const result = await harness({ sessions: [header('busy', dir, 100), header('quiet', dir, 200), header('job', dir, 300)] })
    const workspace = result.registry.list()[0]!
    const asked: SessionId[] = []
    result.ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      asked.push(sessionId)
      const rest = await next()
      if (sessionId === 'busy') return [{ kind: 'probe' }, ...rest]
      if (sessionId === 'job') return [{ kind: 'probe-items', items: [{ id: 'j1' }] }, ...rest]
      return rest
    })

    const refusal = result.registry.archiveAllSessions(workspace.id)
    await expect(refusal).rejects.toBeInstanceOf(WorkspaceActiveSessionsError)
    await expect(refusal).rejects.toMatchObject({
      workspaceId: workspace.id,
      sessions: workspace.sessionIds.filter(id => id !== 'quiet').map(sessionId => ({
        sessionId,
        activity: sessionId === 'busy' ? [{ kind: 'probe' }] : [{ kind: 'probe-items', items: [{ id: 'j1' }] }],
      })),
    })
    expect(new Set(asked)).toEqual(new Set(['busy', 'quiet', 'job']))
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(result.changes.filter(change => change.table === '')).toEqual([])
  })

  it('returns undefined for an unknown Workspace and logs a failing follow-up without undoing archival', async () => {
    const dir = await makeDir('archive-all-followup')
    const result = await harness({ sessions: [header('only', dir, 100)] })
    await expect(result.registry.archiveAllSessions(brandString<WorkspaceId>('missing'))).resolves.toBeUndefined()
    result.ctx.on('workspace/session-archived', () => { throw new Error('follow-up exploded') })
    const warn = vi.spyOn(result.ctx.logger, 'warn').mockImplementation(() => {})
    await expect(result.registry.archiveAllSessions(result.registry.list()[0]!.id)).resolves.toEqual(['only'])
    expect(result.registry.archivedSessionIds).toEqual(['only'])
    expect(warn).toHaveBeenCalled()
  })
})

describe('registry-global session unarchive', () => {
  it('unarchives durably in order, idempotently skips absent ids, and leaves accounting untouched', async () => {
    const dir = await makeDir('unarchive-home')
    const result = await harness({
      sessions: [header('one', dir, 100), header('two', dir, 200), header('three', dir, 300)],
    })
    const workspace = result.registry.list()[0]!
    await result.registry.archiveSession(brandString<SessionId>('one'))
    await result.registry.archiveSession(brandString<SessionId>('two'))
    await result.registry.archiveSession(brandString<SessionId>('three'))
    expect(result.registry.archivedSessionIds).toEqual(['one', 'two', 'three'])

    await result.registry.unarchiveSession(brandString<SessionId>('two'))
    // Removal keeps the survivors in archive order.
    expect(result.registry.archivedSessionIds).toEqual(['one', 'three'])
    // Unarchiving is a display-set write: the workspace account keeps the id.
    expect(workspace.sessionIds).toContain('two')
    expect(storedState(result.pool).archivedSessionIds).toEqual(['one', 'three'])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.unarchiveSession(brandString<SessionId>('two'))
    expect(result.registry.archivedSessionIds).toEqual(['one', 'three'])
    // The absent-id repeat neither rewrites the medium nor emits a change.
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)

    await result.registry.unarchiveSession(brandString<SessionId>('never-archived'))
    expect(result.registry.archivedSessionIds).toEqual(['one', 'three'])
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)
  })

  it('unarchives an entry whose session is gone without consulting session persistence', async () => {
    const dir = await makeDir('unarchive-vanished')
    const result = await harness({ sessions: [header('vanished', dir, 100)] })
    await result.registry.archiveSession(brandString<SessionId>('vanished'))
    result.setSessions([])
    const listingsBefore = result.list.mock.calls.length
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))

    // Removing an id cannot introduce an unknown one, so the archive entry
    // resolves even though no session backs it and no listing runs.
    await expect(result.registry.unarchiveSession(brandString<SessionId>('vanished'))).resolves.toBeUndefined()
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(result.list.mock.calls.length).toBe(listingsBefore)
  })

  it('keeps the surviving archive set across restarts', async () => {
    const dir = await makeDir('unarchive-restart')
    const pool = new MemoryMediaPool()
    const sessions = [header('kept', dir, 100), header('restored', dir, 200)]
    const first = await harness({ pool, sessions })
    await first.registry.archiveSession(brandString<SessionId>('kept'))
    await first.registry.archiveSession(brandString<SessionId>('restored'))
    await first.registry.unarchiveSession(brandString<SessionId>('restored'))
    await first.fiber.dispose()

    const second = await harness({ pool, sessions })
    expect(second.registry.archivedSessionIds).toEqual(['kept'])
  })
})

describe('registry-global session pin', () => {
  it('pins durably in prepend order, idempotently skips repeats, and leaves accounting untouched', async () => {
    const dir = await makeDir('pin-home')
    const result = await harness({ sessions: [header('first', dir, 100), header('second', dir, 200)] })
    const workspace = result.registry.list()[0]!
    expect(result.registry.pinnedSessionIds).toEqual([])

    await result.registry.pinSession(brandString<SessionId>('first'))
    expect(result.registry.pinnedSessionIds).toEqual(['first'])
    const firstEntry = result.registry.pinnedSessionIds[0]!
    expect(firstEntry).toEqual(brandString<SessionId>('first'))
    // Pinning is a display-set write: the workspace account keeps the id.
    expect(workspace.sessionIds).toContain('first')
    expect(storedState(result.pool).pinnedSessionIds).toEqual([firstEntry])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.pinSession(brandString<SessionId>('first'))
    expect(result.registry.pinnedSessionIds).toEqual([firstEntry])
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)

    // The most recent pin lands first (display order).
    await result.registry.pinSession(brandString<SessionId>('second'))
    expect(result.registry.pinnedSessionIds).toEqual(['second', 'first'])
    expect(storedState(result.pool).pinnedSessionIds).toEqual([
      brandString<SessionId>('second'), brandString<SessionId>('first'),
    ])
  })

  it('rejects pinning archived and unknown sessions without writing', async () => {
    const dir = await makeDir('pin-rejects')
    const result = await harness({ sessions: [header('stored', dir, 100)] })
    await result.registry.archiveSession(brandString<SessionId>('stored'))

    await expect(result.registry.pinSession(brandString<SessionId>('stored')))
      .rejects.toThrow(/cannot pin session 'stored': the session is archived/)
    await expect(result.registry.pinSession(brandString<SessionId>('ghost')))
      .rejects.toThrow(/cannot pin session 'ghost'/)
    expect(storedState(result.pool).pinnedSessionIds).toEqual([])
  })

  it('propagates a persistence-listing failure instead of reporting an unknown session', async () => {
    const result = await harness({ sessions: [] })
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))
    // The storage fault is the error — never WorkspaceUnknownSessionError,
    // which the API layer would misreport as session-not-found.
    await expect(result.registry.pinSession(brandString<SessionId>('unlisted')))
      .rejects.toThrow(/persistence backend down/)
    expect(storedState(result.pool).pinnedSessionIds).toEqual([])
  })

  it('archiving drops the pin in the same durable write', async () => {
    const dir = await makeDir('pin-then-archive')
    const result = await harness({ sessions: [header('s1', dir, 100), header('s2', dir, 200)] })
    await result.registry.pinSession(brandString<SessionId>('s1'))
    await result.registry.pinSession(brandString<SessionId>('s2'))

    await result.registry.archiveSession(brandString<SessionId>('s1'))
    expect(result.registry.pinnedSessionIds).toEqual(['s2'])
    expect(result.registry.archivedSessionIds).toEqual(['s1'])
    const stored = storedState(result.pool)
    expect(stored.pinnedSessionIds).toEqual(['s2'])
    expect(stored.archivedSessionIds).toEqual(['s1'])
  })

  it('restores the pin set across restarts', async () => {
    const dir = await makeDir('pin-restart')
    const pool = new MemoryMediaPool()
    const sessions = [header('kept', dir, 100)]
    const first = await harness({ pool, sessions })
    await first.registry.pinSession(brandString<SessionId>('kept'))
    const pinned = [...first.registry.pinnedSessionIds]
    await first.fiber.dispose()

    const second = await harness({ pool, sessions })
    expect(second.registry.pinnedSessionIds).toEqual(pinned)
  })

})

describe('registry-global session unpin', () => {
  it('unpins durably in place and idempotently skips absent ids', async () => {
    const dir = await makeDir('unpin-home')
    const result = await harness({
      sessions: [header('one', dir, 100), header('two', dir, 200), header('three', dir, 300)],
    })
    await result.registry.pinSession(brandString<SessionId>('one'))
    await result.registry.pinSession(brandString<SessionId>('two'))
    await result.registry.pinSession(brandString<SessionId>('three'))
    expect(result.registry.pinnedSessionIds).toEqual(['three', 'two', 'one'])

    await result.registry.unpinSession(brandString<SessionId>('two'))
    // Removal keeps the survivors in pin order.
    expect(result.registry.pinnedSessionIds).toEqual(['three', 'one'])
    expect(storedState(result.pool).pinnedSessionIds).toEqual(['three', 'one'])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.unpinSession(brandString<SessionId>('two'))
    expect(result.registry.pinnedSessionIds).toEqual(['three', 'one'])
    // The absent-id repeat neither rewrites the medium nor emits a change.
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)
  })

  it('unpins an entry whose session is gone without consulting session persistence', async () => {
    const dir = await makeDir('unpin-vanished')
    const result = await harness({ sessions: [header('vanished', dir, 100)] })
    await result.registry.pinSession(brandString<SessionId>('vanished'))
    result.setSessions([])
    const listingsBefore = result.list.mock.calls.length
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))

    // Removing an id cannot introduce an unknown one, so the pin entry
    // resolves even though no session backs it and no listing runs.
    await expect(result.registry.unpinSession(brandString<SessionId>('vanished'))).resolves.toBeUndefined()
    expect(result.registry.pinnedSessionIds).toEqual([])
    expect(result.list.mock.calls.length).toBe(listingsBefore)
  })
})

describe('first-use Workspace preparation', () => {
  const contexts: Context[] = []

  afterEach(async () => {
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  })

  async function firstUse(options: HarnessOptions = {}) {
    const directoryRoot = await makeDir('first-use')
    const result = await harness({ liveSessions: [], ...options })
    contexts.push(result.ctx)
    const resolveDirectory = vi.fn(async () => join(directoryRoot, 'nested', 'Workspace'))
    return { ...result, directoryRoot, resolveDirectory }
  }

  it('creates parent directories and resolves only one directory for concurrent initialization', async () => {
    const h = await firstUse()
    const laterDirectory = vi.fn(async () => { throw new Error('directory lookup unavailable') })
    const [first, repeated] = await Promise.all([
      h.registry.initializeDefault(h.resolveDirectory), h.registry.initializeDefault(laterDirectory),
    ])
    expect(first).toBeDefined()
    expect(repeated).toBe(first)
    expect(h.resolveDirectory).toHaveBeenCalledOnce()
    expect(laterDirectory).not.toHaveBeenCalled()
    expect(mainFolder(h.registry, first!)).toBe(await realpath(join(h.directoryRoot, 'nested', 'Workspace')))
    // The caller supplies no title: the initial one is the directory's final segment.
    expect(first?.title).toBe('Workspace')
    expect(h.registry.list()).toEqual([first])
    expect(storedState(h.pool).defaultWorkspaceId).toBe(first?.id)
    expect(h.ctx.sessions.list()).toEqual([])
    expect(h.open).not.toHaveBeenCalled()
  })

  it('reuses an existing directory without changing its contents', async () => {
    const h = await firstUse()
    const directory = join(h.directoryRoot, 'nested', 'Workspace')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'keep.txt'), 'keep')
    expect(mainFolder(h.registry, (await h.registry.initializeDefault(h.resolveDirectory))!)).toBe(directory)
    const { readFile } = await import('node:fs/promises')
    expect(await readFile(join(directory, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('leaves initialization retryable when directory resolution fails', async () => {
    const h = await firstUse()
    h.resolveDirectory.mockRejectedValueOnce(new Error('lookup unavailable'))
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow('lookup unavailable')
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
    expect(await h.registry.initializeDefault(h.resolveDirectory)).toBeDefined()
  })

  it('rejects a relative candidate before creating its directory', async () => {
    const h = await firstUse()
    const candidate = join(h.directoryRoot, 'relative')
    h.resolveDirectory.mockResolvedValueOnce(relative(h.directoryRoot, candidate))
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow('fully qualified')
    await expect(realpath(candidate)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(h.registry.list()).toEqual([])
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
  })

  it('keeps the initialization marker across deletion and restart', async () => {
    const h = await firstUse()
    const workspace = (await h.registry.initializeDefault(h.resolveDirectory))!
    await workspace.setTitle('Renamed')
    expect((await h.registry.initializeDefault(h.resolveDirectory))?.title).toBe('Renamed')
    await h.registry.delete(workspace.id)
    await h.ctx.fiber.dispose()
    const restarted = await firstUse({ pool: h.pool })
    await expect(restarted.registry.initializeDefault(restarted.resolveDirectory)).resolves.toBeUndefined()
    expect(storedState(h.pool).defaultWorkspaceId).toBe(workspace.id)
    expect(restarted.registry.list()).toEqual([])
    expect(restarted.resolveDirectory).not.toHaveBeenCalled()
  })

  it.each(['persisted', 'live', 'archived'] as const)('refuses automatic creation for a %s cwd-less Session', async (kind) => {
    const history = header('old')
    const h = await firstUse(kind === 'persisted' ? { sessions: [history] } : { liveSessions: [history] })
    if (kind === 'archived') await h.registry.archiveSession(history.id)
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
    expect(h.registry.list()).toEqual([])
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
    expect(h.resolveDirectory).not.toHaveBeenCalled()
  })

  it('refuses a non-empty Workspace list and newly persisted history', async () => {
    const h = await firstUse()
    const explicit = await h.registry.create(h.directoryRoot)
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
    await h.registry.delete(explicit.id)
    h.setSessions([header('arrived')])
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
  })

  it('fails on a same-path file and remains eligible after it is removed', async () => {
    const h = await firstUse()
    const parent = join(h.directoryRoot, 'nested')
    await mkdir(parent)
    const path = join(parent, 'Workspace')
    await writeFile(path, 'occupied')
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow()
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
    expect(h.registry.list()).toEqual([])
    await rm(path)
    expect(mainFolder(h.registry, (await h.registry.initializeDefault(h.resolveDirectory))!)).toBe(path)
  })

  it('titles the Workspace after the requested directory when that path is a symlink', async () => {
    const h = await firstUse()
    const target = join(h.directoryRoot, 'elsewhere')
    await mkdir(target)
    await mkdir(join(h.directoryRoot, 'nested'))
    await symlink(target, join(h.directoryRoot, 'nested', 'Workspace'))
    const workspace = await h.registry.initializeDefault(h.resolveDirectory)
    expect(mainFolder(h.registry, workspace!)).toBe(await realpath(target))
    // Not 'elsewhere': the title names the directory the caller asked for, so
    // the caller can still recognize a Workspace it has not renamed.
    expect(workspace?.title).toBe('Workspace')
  })

  it.each(['persisted', 'live'] as const)('refuses registration when a %s Session appears during directory preparation', async (kind) => {
    const h = await firstUse()
    const arrived = header('arrived-during-preparation')
    if (kind === 'persisted') {
      h.list.mockResolvedValueOnce([]).mockResolvedValueOnce([
        { header: arrived, revision: brandString<SessionPersistenceRevision>('arrived-revision') },
      ])
    } else {
      vi.spyOn(h.ctx.sessions, 'list').mockReturnValueOnce([]).mockReturnValueOnce([{ header: arrived }] as never)
    }
    await expect(h.registry.initializeDefault(h.resolveDirectory)).resolves.toBeUndefined()
    expect(h.registry.list()).toEqual([])
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
  })

  it('does not infer an empty live Session store when the peer is unavailable', async () => {
    const h = await harness()
    contexts.push(h.ctx)
    const resolveDirectory = vi.fn(async () => { throw new Error('unexpected directory lookup') })
    await expect(h.registry.initializeDefault(resolveDirectory)).rejects.toThrow('Session store')
    expect(resolveDirectory).not.toHaveBeenCalled()
    expect(storedState(h.pool).defaultWorkspaceId).toBeUndefined()
  })

  it('rolls back a failed final marker write and allows a retry', async () => {
    const pool = new MemoryMediaPool()
    const h = await firstUse({ pool, backend: selectiveFailureBackend(pool, { globalAt: 3 }) })
    await expect(h.registry.initializeDefault(h.resolveDirectory)).rejects.toThrow('marker failure')
    expect(h.registry.list()).toEqual([])
    expect(storedState(pool).defaultWorkspaceId).toBeUndefined()
    await expect(realpath(join(h.directoryRoot, 'nested', 'Workspace'))).resolves.toBe(join(h.directoryRoot, 'nested', 'Workspace'))
    expect(await h.registry.initializeDefault(h.resolveDirectory)).toBeDefined()
  })
})

// The registry knows no family: the providers merge theirs, and this suite merges its own.
declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    probe: true
    'probe-items': true
  }
}

describe('archive follow-up lifecycle', () => {
  it('dispatches only after durability and waits before unarchiving', async () => {
    const result = await harness({ sessions: [header('cleanup')] })
    try {
      const archived = vi.fn(() => {
        expect(result.registry.archivedSessionIds).toContain('cleanup')
        expect(storedState(result.pool).archivedSessionIds).toContain('cleanup')
      })
      result.ctx.on('workspace/session-archived', archived)
      await result.registry.archiveSession(brandString<SessionId>('cleanup'))
      await result.registry.archiveSession(brandString<SessionId>('cleanup'))
      expect(archived).toHaveBeenCalledTimes(1)
      const entered = Promise.withResolvers<undefined>()
      const release = Promise.withResolvers<undefined>()
      result.ctx.on('workspace/session-unarchiving', async () => {
        entered.resolve(undefined)
        await release.promise
      })
      const unarchive = result.registry.unarchiveSession(brandString<SessionId>('cleanup'))
      await entered.promise
      expect(result.registry.archivedSessionIds).toContain('cleanup')
      release.resolve(undefined)
      await unarchive
      expect(result.registry.archivedSessionIds).toEqual([])
    } finally { await result.ctx.fiber.dispose() }
  })

  it('retains successful archival when follow-up admission fails', async () => {
    const result = await harness({ sessions: [header('cleanup-error')] })
    try {
      const warning = vi.spyOn(result.ctx.logger, 'warn').mockImplementation(() => {})
      result.ctx.on('workspace/session-archived', () => { throw new Error('inspection unavailable') })
      await result.registry.archiveSession(brandString<SessionId>('cleanup-error'))
      expect(storedState(result.pool).archivedSessionIds).toEqual(['cleanup-error'])
      expect(warning).toHaveBeenCalled()
    } finally { await result.ctx.fiber.dispose() }
  })
})

describe('environments of workspaces', () => {
  it('stores a new environment for a new workspace, with the directory as its only resource', async () => {
    const dir = await makeDir('own-env')
    const { registry, pool } = await harness()
    const workspace = await registry.create(dir, 'Titled')

    const { defaultEnvironmentId } = workspace
    expect(defaultEnvironmentId).not.toBe(workspace.id)
    expect(registry.environments.require(defaultEnvironmentId)).toEqual({
      id: defaultEnvironmentId, resources: [{ kind: 'dir', path: dir }], createdAt: workspace.createdAt, updatedAt: workspace.createdAt,
    })
    expect(registry.environments.get(defaultEnvironmentId)).toEqual(registry.environments.require(defaultEnvironmentId))
    expect(storedEnvironments(pool).get(defaultEnvironmentId)).toEqual({
      resources: [{ kind: 'dir', path: dir }], createdAt: workspace.createdAt, updatedAt: workspace.createdAt,
    })
    // The workspace record names its environment and no directory.
    expect(storedRecord(pool, workspace.id)).toEqual({
      title: 'Titled', defaultEnvironmentId, sessionIds: [], createdAt: workspace.createdAt, updatedAt: workspace.createdAt,
    })
    expect(registry.environments.mainDirectory(defaultEnvironmentId)).toBe(dir)
    const unknown = brandString<EnvironmentId>('unknown')
    expect(registry.environments.get(unknown)).toBeUndefined()
    expect(() => registry.environments.require(unknown)).toThrow(EnvironmentUnknownError)
    expect(() => registry.environments.mainDirectory(unknown)).toThrow(EnvironmentUnknownError)
  })

  it('replaces the resources with physical directories and refuses lists it cannot store', async () => {
    const web = await makeDir('env-web')
    const api = await makeDir('env-api')
    const alias = join(base, 'env-api-link')
    await symlink(api, alias)
    const file = join(base, 'env-file')
    await writeFile(file, 'not a directory')
    const { registry, pool } = await harness()
    const workspace = await registry.create(web)
    const environmentId = workspace.defaultEnvironmentId
    const created = registry.environments.require(environmentId)

    const stack = await registry.environments.setResources(environmentId, directories(web, alias))
    expect(stack).toMatchObject({ id: environmentId, resources: [{ kind: 'dir', path: web }, { kind: 'dir', path: api }], createdAt: created.createdAt })
    expect(registry.environments.require(environmentId)).toEqual(stack)
    expect(storedEnvironments(pool).get(environmentId)).toMatchObject({ resources: [{ kind: 'dir', path: web }, { kind: 'dir', path: api }] })
    // Directories may contain each other; only the same directory twice is refused.
    const nested = await registry.environments.setResources(environmentId, directories(web, base))
    expect(nested.resources).toEqual([{ kind: 'dir', path: web }, { kind: 'dir', path: base }])

    await expect(registry.environments.setResources(environmentId, directories())).rejects.toThrow(/at least one directory/)
    await expect(registry.environments.setResources(environmentId, directories(api, alias))).rejects.toThrow(/listed twice/)
    await expect(registry.environments.setResources(environmentId, directories(join(base, 'env-missing'))))
      .rejects.toThrow(/does not resolve to a directory/)
    await expect(registry.environments.setResources(environmentId, directories('.'))).rejects.toBeInstanceOf(EnvironmentResourcesInvalidError)
    await expect(registry.environments.setResources(environmentId, directories(file))).rejects.toThrow(/is not a directory/)
    expect(registry.environments.get(environmentId)).toEqual(nested)
    const unknown = registry.environments.setResources(brandString<EnvironmentId>('unknown'), directories(web))
    await expect(unknown).rejects.toBeInstanceOf(EnvironmentUnknownError)
    await expect(unknown).rejects.toMatchObject({ environmentId: 'unknown' })
  })

  it('reports which directories are unavailable now, stored or not, by the rule of a write', async () => {
    const web = await makeDir('gone-web')
    const docs = await makeDir('gone-docs')
    const file = join(base, 'gone-file')
    await writeFile(file, 'not a directory')
    const { registry } = await harness()
    const workspace = await registry.create(web)
    const environments = registry.environments
    await environments.setResources(workspace.defaultEnvironmentId, directories(web, docs))
    expect(await environments.unavailable(directories(web, docs))).toEqual([])
    // A stored directory that disappears stays in the record, and a write that keeps it is still accepted.
    await rm(docs, { recursive: true })
    expect(environments.require(workspace.defaultEnvironmentId).resources).toEqual(directories(web, docs))
    await expect(environments.setResources(workspace.defaultEnvironmentId, directories(docs, web))).resolves.toBeDefined()
    // The answer keeps the given order and covers a list no record stores: missing, a file, and a relative path.
    const missing = join(base, 'gone-never-there')
    expect(await environments.unavailable(directories(missing, web, file, docs, '.')))
      .toEqual(directories(missing, file, docs, '.'))
    expect(await environments.unavailable([])).toEqual([])
  })

  it('keeps a stored resource whose directory is gone and starts new Sessions in the first resource', async () => {
    const web = await makeDir('change-web')
    const api = await makeDir('change-api')
    const docs = await makeDir('change-docs')
    const result = await harness()
    const workspace = await result.registry.create(web)
    const environmentId = workspace.defaultEnvironmentId
    await result.registry.environments.setResources(environmentId, directories(web, api))
    await rm(api, { recursive: true })

    // The stored resource stays although its directory is gone; the new entry must exist; the order is the new one.
    const changed = await result.registry.environments.setResources(environmentId, directories(api, docs, web))
    expect(changed.resources).toEqual([{ kind: 'dir', path: api }, { kind: 'dir', path: docs }, { kind: 'dir', path: web }])
    await expect(result.registry.environments.setResources(environmentId, directories(api, join(base, 'change-missing'))))
      .rejects.toBeInstanceOf(EnvironmentResourcesInvalidError)
    expect(result.registry.environments.get(environmentId)).toEqual(changed)
    expect(mainFolder(result.registry, workspace)).toBe(api)
    expect(await result.registry.resolveByPath(web)).toBeUndefined()

    // A change of the first resource moves where new Sessions start, without a write to the workspace record.
    const written = result.changes.length
    await result.registry.environments.setResources(environmentId, directories(docs, web))
    expect(result.changes.slice(written).map(change => change.table)).toEqual(['environments'])
    expect(await result.registry.resolveByPath(docs)).toBe(workspace)
    await result.fiber.dispose()
    const restarted = await harness({ pool: result.pool })
    expect(mainFolder(restarted.registry, restarted.registry.get(workspace.id)!)).toBe(docs)
  })

  it('resolves a directory to the first workspace in registry order whose environment starts in it', async () => {
    const dir = await makeDir('shared-start')
    const { registry } = await harness()
    const older = await registry.create(dir)
    const newer = await registry.create(await makeDir('shared-start-newer'))
    await registry.environments.setResources(newer.defaultEnvironmentId, directories(dir))
    expect(registry.list()).toEqual([newer, older])
    expect(await registry.resolveByPath(dir)).toBe(newer)
    expect(await registry.create(dir)).toBe(newer)
    await registry.insertBefore(older.id, newer.id)
    expect(await registry.resolveByPath(dir)).toBe(older)
  })

  it('finds every workspace that starts in a directory, in registry order, and none for a directory nobody starts in', async () => {
    const dir = await makeDir('find-start')
    const unowned = await makeDir('find-unowned')
    const { registry } = await harness()
    const older = await registry.create(dir)
    expect(await registry.findByMainDirectory(dir)).toEqual([older])
    const newer = await registry.create(await makeDir('find-start-newer'))
    await registry.environments.setResources(newer.defaultEnvironmentId, directories(dir))
    // The canonical path decides: a spelling with a trailing separator finds the same workspaces.
    expect(await registry.findByMainDirectory(`${dir}${sep}`)).toEqual([newer, older])
    expect(await registry.findByMainDirectory(unowned)).toEqual([])
    await expect(registry.findByMainDirectory(join(dir, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('records of domain version 2', () => {
  it('gives each record a new environment of one resource and keeps titles, Sessions, and order', async () => {
    const first = await makeDir('split-first')
    const second = await makeDir('split-second')
    const firstId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000040')
    const secondId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000041')
    const pool = storedPool(
      [
        [firstId, { ...record(first, ['kept', 'elsewhere'], '2026-07-20T00:00:00.000Z'), title: 'Renamed', updatedAt: '2026-07-22T00:00:00.000Z' }],
        [secondId, record(second, [], '2026-07-21T00:00:00.000Z')],
      ],
      { initialized: true, defaultWorkspaceId: secondId, workspaceIds: [secondId, firstId], archivedSessionIds: ['kept'] },
    )
    const result = await harness({ pool, sessions: [header('kept', first), header('elsewhere', second)] })

    expect(result.registry.list().map(workspace => workspace.id)).toEqual([secondId, firstId])
    const workspace = result.registry.get(firstId)!
    expect(workspace).toMatchObject({ title: 'Renamed', createdAt: '2026-07-20T00:00:00.000Z', updatedAt: '2026-07-22T00:00:00.000Z' })
    // A Session stays where the record accounted it, although its header names another directory.
    expect(workspace.sessionIds).toEqual(['kept', 'elsewhere'])
    const firstEnvironmentId = workspace.defaultEnvironmentId
    expect(firstEnvironmentId).not.toBe(firstId)
    expect(result.registry.environments.require(firstEnvironmentId)).toEqual({
      id: firstEnvironmentId, resources: [{ kind: 'dir', path: first }],
      createdAt: '2026-07-20T00:00:00.000Z', updatedAt: '2026-07-20T00:00:00.000Z',
    })
    expect(storedRecord(pool, firstId)).toEqual({
      title: 'Renamed', defaultEnvironmentId: firstEnvironmentId, sessionIds: ['kept', 'elsewhere'],
      createdAt: '2026-07-20T00:00:00.000Z', updatedAt: '2026-07-22T00:00:00.000Z',
    })
    expect(storedState(pool)).toMatchObject({ defaultWorkspaceId: secondId, archivedSessionIds: ['kept'] })
    expect(pool.versions.get('workspace')).toBe(3)
    const secondEnvironmentId = result.registry.get(secondId)!.defaultEnvironmentId
    expect(result.initChanges.map(change => [change.table, change.key])).toEqual([
      ['environments', firstEnvironmentId], ['workspaces', firstId], ['environments', secondEnvironmentId], ['workspaces', secondId],
    ])

    // The rewritten medium opens again without another write.
    await result.fiber.dispose()
    const restarted = await harness({ pool, sessions: [header('kept', first), header('elsewhere', second)] })
    expect(restarted.initChanges).toEqual([])
    expect(restarted.registry.get(firstId)!.defaultEnvironmentId).toBe(firstEnvironmentId)
  })

  it('keeps two records of one directory as two workspaces', async () => {
    const dir = await makeDir('split-shared')
    const firstId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000042')
    const secondId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000043')
    const pool = storedPool(
      [[firstId, record(dir, [])], [secondId, record(dir, [])]],
      { initialized: true, workspaceIds: [secondId, firstId] },
    )
    const { registry } = await harness({ pool })
    expect(registry.list().map(workspace => mainFolder(registry, workspace))).toEqual([dir, dir])
    expect((await registry.resolveByPath(dir))!.id).toBe(secondId)
  })

  it('finishes a rewrite that stopped between the two writes of one record', async () => {
    const dir = await makeDir('split-interrupted')
    const other = await makeDir('split-interrupted-other')
    const id = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000044')
    const otherId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000045')
    const pool = storedPool(
      [[id, record(dir, ['kept'])], [otherId, record(other, [])]],
      { initialized: true, workspaceIds: [id, otherId] },
    )
    // The environment of the first record lands; the write of its rewritten record fails.
    await expect(harness({
      pool,
      sessions: [header('kept', dir)],
      backend: selectiveFailureBackend(pool, { putAt: 2 }),
    })).rejects.toThrow(/selected bootstrap put failure/)
    expect(storedEnvironments(pool).size).toBe(1)
    expect(storedRecord(pool, id)).toMatchObject({ path: dir })

    const [abandoned] = [...storedEnvironments(pool).keys()]

    // The retry gives the record a new environment and removes the one the first attempt stored.
    const retried = await harness({ pool, sessions: [header('kept', dir)] })
    expect(retried.registry.get(id)!.sessionIds).toEqual(['kept'])
    expect([...storedEnvironments(pool).keys()].sort()).toEqual(
      [retried.registry.get(id)!.defaultEnvironmentId, retried.registry.get(otherId)!.defaultEnvironmentId].map(String).sort(),
    )
    expect(storedEnvironments(pool).has(abandoned!)).toBe(false)
  })

  it('adds bootstrap history to the first of two records that start in one directory', async () => {
    const dir = await makeDir('split-shared-history')
    const firstId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000046')
    const secondId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000047')
    const pool = storedPool(
      [[firstId, record(dir, [])], [secondId, record(dir, [])]],
      { initialized: false, workspaceIds: [] },
    )
    const { registry } = await harness({ pool, sessions: [header('history', dir, 100)] })
    expect(registry.get(firstId)!.sessionIds).toEqual(['history'])
    expect(registry.get(secondId)!.sessionIds).toEqual([])
  })

  it('never builds a workspace from a record that still has the version 2 form', () => {
    const id = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000048')
    expect(() => currentWorkspaceRecord(id, record('/still/version-2', []))).toThrow(/still has its version 2 record/)
  })

  it('refuses a medium a later version stamped', async () => {
    const pool = new MemoryMediaPool()
    pool.versions.set('workspace', 4)
    pool.media.set('workspace', { tables: new Map(), global: null })
    await expect(harness({ pool })).rejects.toMatchObject({ code: 'version-mismatch' })
    expect(pool.versions.get('workspace')).toBe(4)
  })
})
