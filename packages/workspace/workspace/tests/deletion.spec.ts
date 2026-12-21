/** Permanent Session deletion through the workspace registry. @module */
import { brandString } from '@deepseek-ai/dsh-brand'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import type { StorageBackend } from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId, type SessionOrigin } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import type {
  SessionDeletionReservation,
  SessionPersistenceRevision,
  SessionPersistenceSnapshot,
} from '@deepseek-ai/dsh-session-persistence'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import WorkspaceRegistry, {
  WorkspaceSessionDeleteFailedError,
  WorkspaceSessionDeleteOriginError,
  WorkspaceSessionDeleteUnsupportedError,
  WorkspaceUnknownSessionError,
  type WorkspaceDomainState,
  type WorkspaceId,
  type WorkspaceRecord,
} from '../src/index.ts'
import { collectDeletionSet } from '../src/deletion.ts'

const id = (value: string): SessionId => brandString<SessionId>(value)

interface Lineage {
  readonly parent?: string
  readonly origin?: SessionOrigin
}

const header = (value: string, cwd: string | undefined, lineage: Lineage = {}): SessionHeader => ({
  version: SESSION_FORMAT_VERSION,
  id: id(value),
  createdAt: 1,
  isSeeded: false,
  ...(cwd === undefined ? {} : { cwd }),
  ...(lineage.parent === undefined ? {} : { parentSession: id(lineage.parent) }),
  ...(lineage.origin === undefined ? {} : { origin: lineage.origin }),
})

/** In-memory session persistence with the deletion members and injectable faults. */
class FakePersistence {
  readonly stored = new Map<SessionId, SessionHeader>()
  readonly heldElsewhere = new Set<SessionId>()
  readonly reserved = new Set<SessionId>()
  deleteSupported = true
  reserveFailure: SessionId | undefined
  deleteFailure: SessionId | undefined
  releaseFailure = false
  statFailure: Error | undefined

  constructor(headers: readonly SessionHeader[]) {
    for (const entry of headers) this.stored.set(entry.id, entry)
  }

  list(): Promise<SessionPersistenceSnapshot[]> {
    return Promise.resolve([...this.stored.values()].map(entry => this.snapshot(entry)))
  }

  stat(sessionId: SessionId): Promise<SessionPersistenceSnapshot | undefined> {
    if (this.statFailure !== undefined) return Promise.reject(this.statFailure)
    const entry = this.stored.get(sessionId)
    return Promise.resolve(entry === undefined ? undefined : this.snapshot(entry))
  }

  capabilities(): { readonly delete: boolean } {
    return { delete: this.deleteSupported }
  }

  reserveDeletion(sessionId: SessionId): Promise<SessionDeletionReservation> {
    if (this.heldElsewhere.has(sessionId)) return Promise.reject(new SessionAlreadyOwnedError(sessionId))
    if (sessionId === this.reserveFailure) return Promise.reject(new Error(`session "${sessionId}" is owned`))
    this.reserved.add(sessionId)
    let ended = false
    const release = (): Promise<void> => {
      if (ended) return Promise.resolve()
      ended = true
      this.reserved.delete(sessionId)
      return this.releaseFailure ? Promise.reject(new Error('lock release exploded')) : Promise.resolve()
    }
    return Promise.resolve({
      delete: async (): Promise<void> => {
        if (sessionId === this.deleteFailure) throw new Error(`removing "${sessionId}" failed`)
        ended = true
        this.reserved.delete(sessionId)
        this.stored.delete(sessionId)
      },
      release,
      [Symbol.asyncDispose]: release,
    })
  }

  private snapshot(entry: SessionHeader): SessionPersistenceSnapshot {
    return { header: entry, revision: brandString<SessionPersistenceRevision>(`rev-${entry.id}`) }
  }
}

/** Domain backend whose global writes fail while `faults.global` is set. */
function faultyBackend(pool: MemoryMediaPool, faults: { global: boolean }): StorageBackend {
  const inner = new MemoryStorageBackend(pool)
  return {
    kv: {
      open: async (descriptor) => {
        const unit = await inner.kv.open(descriptor)
        return {
          loadAll: () => unit.loadAll(),
          putRecord: (table, key, value) => unit.putRecord(table, key, value),
          deleteRecord: (table, key) => unit.deleteRecord(table, key),
          deleteRecords: (table, keys) => unit.deleteRecords(table, keys),
          setGlobal: async (value) => {
            if (faults.global) throw new Error('global write exploded')
            await unit.setGlobal(value)
          },
          close: () => unit.close(),
        }
      },
    },
    close: () => inner.close(),
  }
}

interface HarnessOptions {
  readonly pool?: MemoryMediaPool
  readonly persistence: FakePersistence
  readonly live?: SessionHeader[]
  readonly faults?: { global: boolean }
  readonly deleteReleaseTimeoutMs?: number
  readonly deleteCleanupTimeoutMs?: number
  /** Leave out the live Session store, as compositions without one do. */
  readonly withoutSessions?: boolean
}

async function harness(options: HarnessOptions) {
  const pool = options.pool ?? new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', faultyBackend(pool, options.faults ?? { global: false }))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('sessionPersistence', options.persistence as never)
  const live = new Map((options.live ?? []).map(entry => [entry.id, { header: entry }]))
  if (options.withoutSessions !== true) {
    ctx.provide('sessions', {
      get: (sessionId: SessionId) => live.get(sessionId),
      list: () => [...live.values()],
    } as never)
  }
  const events: string[] = []
  const record = (name: string) => ({ sessionIds }: { readonly sessionIds: readonly SessionId[] }) => {
    events.push(`${name}:${sessionIds.join(',')}`)
  }
  ctx.on('workspace/session-release', record('release'))
  ctx.on('workspace/session-deleting', record('deleting'))
  ctx.on('workspace/session-deleted', record('deleted'))
  ctx.on('workspace/session-stop', ({ sessionId }) => { events.push(`stop:${sessionId}`) })
  ctx.on('workspace/session-archived', ({ sessionId }) => { events.push(`archived:${sessionId}`) })
  ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
    events.push(`activity:${sessionId}`)
    return next()
  })
  const fiber = await ctx.plugin(WorkspaceRegistry, {
    ...(options.deleteReleaseTimeoutMs === undefined ? {} : { deleteReleaseTimeoutMs: options.deleteReleaseTimeoutMs }),
    ...(options.deleteCleanupTimeoutMs === undefined ? {} : { deleteCleanupTimeoutMs: options.deleteCleanupTimeoutMs }),
  })
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  return { ctx, fiber, pool, registry: ctx.workspaceRegistry, events, live, warn }
}

function storedState(pool: MemoryMediaPool): WorkspaceDomainState {
  return pool.media.get('workspace')!.global as WorkspaceDomainState
}

function storedRecords(pool: MemoryMediaPool): WorkspaceRecord[] {
  return [...pool.media.get('workspace')!.tables.get('workspaces')!.values()] as WorkspaceRecord[]
}

let base: string | undefined

async function makeDir(name: string): Promise<string> {
  base ??= await realpath(await mkdtemp(join(tmpdir(), 'dsh-workspace-delete-')))
  const dir = join(base, name)
  await mkdir(dir, { recursive: true })
  return dir
}

afterEach(async () => {
  if (base !== undefined) await rm(base, { recursive: true, force: true })
  base = undefined
})

/** A root with a subagent, a nested subagent, a side conversation, and an ordinary fork. */
async function family(dir: string): Promise<SessionHeader[]> {
  return [
    header('root', dir),
    header('agent', dir, { parent: 'root', origin: 'subagent' }),
    header('nested', dir, { parent: 'agent', origin: 'subagent' }),
    header('side', dir, { parent: 'root', origin: 'side' }),
    header('fork', dir, { parent: 'root' }),
    header('other', dir),
  ]
}

describe('deletion set', () => {
  it('follows only subagent and side children from the root, breadth first', () => {
    const headers = [
      header('root', undefined),
      header('nested', undefined, { parent: 'agent', origin: 'subagent' }),
      header('agent', undefined, { parent: 'root', origin: 'subagent' }),
      header('agent', undefined, { parent: 'root', origin: 'subagent' }),
      header('side', undefined, { parent: 'root', origin: 'side' }),
      header('historical-fork', undefined, { parent: 'root' }),
      header('rewind', undefined, { parent: 'root', origin: 'rewind' }),
      header('cycle', undefined, { parent: 'nested', origin: 'side' }),
      header('root', undefined, { parent: 'cycle', origin: 'side' }),
    ]
    expect(collectDeletionSet(id('root'), headers)).toEqual(['root', 'agent', 'side', 'nested', 'cycle'])
    expect(collectDeletionSet(id('lonely'), headers)).toEqual(['lonely'])
  })
})

describe('WorkspaceRegistry.deleteSession', () => {
  it('removes the root and its subagent and side descendants from persistence and the registry', async () => {
    const dir = await makeDir('family')
    const persistence = new FakePersistence(await family(dir))
    const result = await harness({ persistence })
    const workspace = await result.registry.create(dir)
    for (const member of ['other', 'fork', 'root']) await workspace.attachSession(id(member))
    await result.registry.pinSession(id('root'))
    await result.registry.pinSession(id('other'))
    await result.registry.archiveSession(id('side'))
    result.events.length = 0

    await expect(result.registry.deleteSession(id('root'))).resolves.toEqual(['root', 'agent', 'side', 'nested'])
    await vi.waitFor(() => { expect(result.events).toContain('deleted:root,agent,side,nested') })
    expect(result.events).toEqual([
      'release:root,agent,side,nested',
      'deleting:root,agent,side,nested',
      'deleted:root,agent,side,nested',
    ])
    expect([...persistence.stored.keys()]).toEqual(['fork', 'other'])
    expect(persistence.reserved.size).toBe(0)
    expect(workspace.sessionIds).toEqual(['fork', 'other'])
    expect(storedRecords(result.pool)[0]?.sessionIds).toEqual(['fork', 'other'])
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(result.registry.pinnedSessionIds).toEqual(['other'])
    expect(storedState(result.pool).pendingDeletion).toBeUndefined()
    // The deleted root is no longer known, even through the header index.
    await expect(result.registry.deleteSession(id('root'))).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
    await expect(result.registry.pinSession(id('root'))).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
  })

  it('writes the marker after releasing and locking without changing the archive set', async () => {
    const dir = await makeDir('marker')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'side' })])
    const result = await harness({ persistence })
    await result.registry.archiveSession(id('kid'))
    const seen: Array<WorkspaceDomainState['pendingDeletion']> = []
    result.ctx.on('workspace/session-release', () => {
      // The release window changes no durable state and blocks nothing.
      expect(storedState(result.pool).pendingDeletion).toBeUndefined()
      expect(result.registry.archivedSessionIds).toEqual(['kid'])
      expect(result.registry.isSessionBlocked(id('root'))).toBe(false)
      expect(result.registry.isSessionBlocked(id('kid'))).toBe(true)
    })
    result.ctx.on('workspace/session-deleting', () => {
      seen.push(storedState(result.pool).pendingDeletion)
      expect(result.registry.archivedSessionIds).toEqual(['kid'])
      expect(result.registry.deletingSessionIds).toEqual(['root', 'kid'])
      expect(result.registry.isSessionBlocked(id('root'))).toBe(true)
      expect(result.registry.isSessionBlocked(id('kid'))).toBe(true)
      expect(result.registry.isSessionBlocked(id('other'))).toBe(false)
    })
    expect(result.registry.deletingSessionIds).toEqual([])
    expect(result.registry.isSessionBlocked(id('root'))).toBe(false)
    await result.registry.deleteSession(id('root'))
    expect(seen).toEqual([{ sessionIds: ['root', 'kid'] }])
    expect(result.registry.deletingSessionIds).toEqual([])
    expect(result.registry.isSessionBlocked(id('root'))).toBe(false)
  })

  it('refuses an unknown root, a subagent root, and an unsupported backend without writing', async () => {
    const dir = await makeDir('refusals')
    const persistence = new FakePersistence([header('root', dir), header('agent', dir, { parent: 'root', origin: 'subagent' })])
    const result = await harness({ persistence })
    const before = storedState(result.pool)

    await expect(result.registry.deleteSession(id('ghost'))).rejects.toThrow(/cannot delete session 'ghost'/)
    await expect(result.registry.deleteSession(id('agent'))).rejects.toBeInstanceOf(WorkspaceSessionDeleteOriginError)
    expect(result.registry.canDeleteSessions).toBe(true)
    persistence.deleteSupported = false
    expect(result.registry.canDeleteSessions).toBe(false)
    await expect(result.registry.deleteSession(id('root'))).rejects.toBeInstanceOf(WorkspaceSessionDeleteUnsupportedError)
    expect(storedState(result.pool)).toBe(before)
    expect(result.events).toEqual([])
  })

  it('deletes a subagent session whose creator no longer exists', async () => {
    const dir = await makeDir('orphan-subagent')
    const persistence = new FakePersistence([
      header('agent', dir, { parent: 'gone', origin: 'subagent' }),
      header('detached', dir, { origin: 'subagent' }),
    ])
    const result = await harness({ persistence })

    await expect(result.registry.deleteSession(id('agent'))).resolves.toEqual(['agent'])
    await expect(result.registry.deleteSession(id('detached'))).resolves.toEqual(['detached'])
    expect(persistence.stored.size).toBe(0)
  })

  it('finishes an in-flight deletion before closing the domain when the registry unloads', async () => {
    const dir = await makeDir('unload-deleting')
    const persistence = new FakePersistence([header('root', dir), header('next', dir)])
    const result = await harness({ persistence })
    const started = Promise.withResolvers<undefined>()
    let finishCleanup: (() => void) | undefined
    result.ctx.on('workspace/session-deleting', ({ sessionIds }) => {
      if (!sessionIds.includes(id('root'))) return
      started.resolve(undefined)
      return new Promise<void>((resolve) => { finishCleanup = () => { resolve() } })
    })

    const first = result.registry.deleteSession(id('root'))
    const second = result.registry.deleteSession(id('next'))
    await started.promise
    const unloaded = result.fiber.dispose()
    finishCleanup?.()
    await expect(Promise.all([first, second])).resolves.toEqual([['root'], ['next']])
    await unloaded
    expect(persistence.stored.size).toBe(0)
    expect(result.events).toContain('deleted:root')
    expect(result.events).toContain('deleted:next')
  })

  it('refuses a set another process write-holds without writing, unpinning, or hiding', async () => {
    const dir = await makeDir('in-use')
    const persistence = new FakePersistence([header('root', dir), header('agent', dir, { parent: 'root', origin: 'subagent' })])
    persistence.heldElsewhere.add(id('agent'))
    const result = await harness({ persistence })
    await result.registry.pinSession(id('root'))
    const before = storedState(result.pool)
    result.events.length = 0

    const refused = result.registry.deleteSession(id('root'))
    await expect(refused).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    expect(storedState(result.pool)).toBe(before)
    expect(result.registry.pinnedSessionIds).toEqual(['root'])
    expect(result.registry.isSessionBlocked(id('root'))).toBe(false)
    expect(result.events).toEqual(['release:root,agent'])
    expect(persistence.stored.size).toBe(2)
    expect(persistence.reserved.size).toBe(0)
  })

  it('checks the precondition in the marker write and deletes nothing when it declines or rejects', async () => {
    const dir = await makeDir('precondition')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'side' })])
    const result = await harness({ persistence })
    const before = storedState(result.pool)
    const seen: Array<WorkspaceDomainState['pendingDeletion']> = []
    const declined = result.registry.deleteSession(id('root'), {
      precondition: () => {
        seen.push(storedState(result.pool).pendingDeletion)
        return Promise.resolve(false)
      },
    })
    await expect(declined).resolves.toEqual([])
    const failure = new Error('check failed')
    await expect(result.registry.deleteSession(id('root'), { precondition: () => Promise.reject(failure) })).rejects.toBe(failure)
    // A refusal check runs first, so the precondition never sees a subagent or unknown root.
    const unasked = vi.fn(() => Promise.resolve(true))
    await expect(result.registry.deleteSession(id('ghost'), { precondition: unasked })).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
    expect(unasked).not.toHaveBeenCalled()
    expect(seen).toEqual([undefined])
    expect(storedState(result.pool)).toBe(before)
    // The holders are released and the reservations taken before the marker write asks the precondition.
    expect(result.events).toEqual(['release:root,kid', 'release:root,kid'])
    expect(persistence.stored.size).toBe(2)
    expect(persistence.reserved.size).toBe(0)

    await expect(result.registry.deleteSession(id('root'), { precondition: () => Promise.resolve(true) }))
      .resolves.toEqual(['root', 'kid'])
    expect(persistence.stored.size).toBe(0)
  })

  it('refuses a live-only root that disappears before the marker is written', async () => {
    const dir = await makeDir('vanished')
    const persistence = new FakePersistence([])
    const result = await harness({ persistence })
    // A Session that went live after startup is known only through the live store.
    result.live.set(id('live'), { header: header('live', dir) })
    result.ctx.on('workspace/session-release', () => { result.live.delete(id('live')) })

    await expect(result.registry.deleteSession(id('live'))).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
    expect(storedState(result.pool).pendingDeletion).toBeUndefined()
    expect(result.events).toEqual(['release:live'])
    expect(persistence.reserved.size).toBe(0)
    expect(result.registry.isSessionBlocked(id('live'))).toBe(false)
  })

  it('deletes without asking activity providers or dispatching archive stop and follow-up', async () => {
    const dir = await makeDir('no-archive-events')
    const persistence = new FakePersistence([header('root', dir)])
    const result = await harness({ persistence })
    await result.registry.deleteSession(id('root'))
    await vi.waitFor(() => { expect(result.events).toContain('deleted:root') })
    expect(result.events.filter(event => /^(stop|archived|activity):/.test(event))).toEqual([])
  })

  it('logs failing release, owner, and announcement listeners and still deletes', async () => {
    const dir = await makeDir('listener-failures')
    const persistence = new FakePersistence([header('root', dir)])
    const result = await harness({ persistence })
    result.ctx.on('workspace/session-release', () => { throw new Error('release exploded') })
    result.ctx.on('workspace/session-deleting', () => { throw new Error('owner exploded') })
    result.ctx.on('workspace/session-deleted', () => { throw new Error('announcement exploded') })

    await expect(result.registry.deleteSession(id('root'))).resolves.toEqual(['root'])
    expect(persistence.stored.size).toBe(0)
    await vi.waitFor(() => { expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('announcement exploded')) })
    expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('release exploded'))
    expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('owner exploded'))
  })

  it('fails after a release timeout, restores the survivors, and frees the deletion chain', async () => {
    const dir = await makeDir('timeout')
    const persistence = new FakePersistence([
      header('stuck', dir),
      header('kid', dir, { parent: 'stuck', origin: 'side' }),
      header('next', dir),
    ])
    const result = await harness({ persistence, deleteReleaseTimeoutMs: 20 })
    const workspace = await result.registry.create(dir)
    await result.registry.archiveSession(id('kid'))
    await result.registry.pinSession(id('stuck'))
    let finishRelease: (() => void) | undefined
    result.ctx.on('workspace/session-release', ({ sessionIds }) => {
      if (!sessionIds.includes(id('stuck'))) return
      return new Promise<void>((_resolve, reject) => {
        finishRelease = () => { reject(new Error('late release exploded')) }
      })
    })

    const failed = result.registry.deleteSession(id('stuck'))
    await expect(failed).rejects.toThrow('releasing session(s) stuck, kid did not finish within 20 ms')
    // No registry state was written: the pin, the archive set, and the deletion chain stay as they were.
    expect(result.registry.archivedSessionIds).toEqual(['kid'])
    expect(result.registry.pinnedSessionIds).toEqual(['stuck'])
    expect(result.registry.isSessionBlocked(id('stuck'))).toBe(false)
    expect(storedState(result.pool).pendingDeletion).toBeUndefined()
    expect(workspace.sessionIds).toEqual(['kid', 'next', 'stuck'])
    expect(persistence.stored.size).toBe(3)
    expect(persistence.reserved.size).toBe(0)
    expect(result.events).not.toContain('deleted:stuck,kid')

    // The next deletion starts while the timed-out release still runs.
    await expect(result.registry.deleteSession(id('next'))).resolves.toEqual(['next'])
    finishRelease?.()
    await vi.waitFor(() => { expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('late release exploded')) })
  })

  it('continues the deletion when owner clean-up outlives its timeout and aborts it', async () => {
    const dir = await makeDir('late-cleanup')
    const persistence = new FakePersistence([header('slow', dir), header('later', dir)])
    const result = await harness({ persistence, deleteCleanupTimeoutMs: 20 })
    let failCleanup: (() => void) | undefined
    let cleanupSignal: AbortSignal | undefined
    result.ctx.on('workspace/session-deleting', ({ sessionIds, signal }) => {
      if (!sessionIds.includes(id('slow'))) return
      cleanupSignal = signal
      return new Promise<void>((_resolve, reject) => {
        failCleanup = () => { reject(new Error('late clean-up exploded')) }
      })
    })

    // The stored history goes even though the owners have not finished.
    await expect(result.registry.deleteSession(id('slow'))).resolves.toEqual(['slow'])
    expect(persistence.stored.has(id('slow'))).toBe(false)
    expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('did not finish within 20 ms'))
    // The signal tells the late listener that the registry stopped waiting.
    expect(cleanupSignal?.aborted).toBe(true)
    // The deletion chain is free: the next deletion starts while clean-up still runs.
    await expect(result.registry.deleteSession(id('later'))).resolves.toEqual(['later'])
    failCleanup?.()
    await vi.waitFor(() => { expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('late clean-up exploded')) })
  })

  it('completes the deletion when the owner plugin unloads during its clean-up', async () => {
    const dir = await makeDir('unload-cleanup')
    const persistence = new FakePersistence([header('root', dir)])
    const result = await harness({ persistence, deleteCleanupTimeoutMs: 20 })
    const started = Promise.withResolvers<undefined>()
    let finishCleanup: (() => void) | undefined
    const owner = await result.ctx.plugin({
      name: 'deletion-cleanup-owner-test',
      apply: (ownerCtx: Context) => {
        ownerCtx.on('workspace/session-deleting', () => {
          started.resolve(undefined)
          return new Promise<void>((resolve) => { finishCleanup = () => { resolve() } })
        })
      },
    })

    const deletion = result.registry.deleteSession(id('root'))
    await started.promise
    await owner.dispose()
    await expect(deletion).resolves.toEqual(['root'])
    expect(persistence.stored.size).toBe(0)
    finishCleanup?.()
  })

  it('releases taken locks and keeps every member when a write lock cannot be taken', async () => {
    const dir = await makeDir('reserve-failure')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'side' })])
    persistence.reserveFailure = id('kid')
    const result = await harness({ persistence })

    await expect(result.registry.deleteSession(id('root'))).rejects.toThrow('session "kid" is owned')
    expect(persistence.reserved.size).toBe(0)
    expect(persistence.stored.size).toBe(2)
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(result.events).toEqual(['release:root,kid'])
  })

  it('finalizes a partial removal: deleted members leave, survivors return', async () => {
    const dir = await makeDir('partial')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'side' })])
    // History is removed descendants first, so a failed root leaves the child gone.
    persistence.deleteFailure = id('root')
    persistence.releaseFailure = true
    const result = await harness({ persistence })
    const workspace = await result.registry.create(dir)
    expect(workspace.sessionIds).toEqual(['kid', 'root'])

    await expect(result.registry.deleteSession(id('root'))).rejects.toMatchObject({
      name: 'WorkspaceSessionDeleteFailedError',
      remainingSessionIds: ['root'],
    })
    expect([...persistence.stored.keys()]).toEqual(['root'])
    expect(workspace.sessionIds).toEqual(['root'])
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('lock release exploded'))
    // The member that did leave is announced; the survivor is not.
    expect(result.events.filter(event => event.startsWith('deleted:'))).toEqual(['deleted:kid'])
  })

  it('announces the members a failed deletion removed, then the survivors on its retry', async () => {
    const dir = await makeDir('partial-announce')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'side' })])
    persistence.deleteFailure = id('root')
    const result = await harness({ persistence })

    await expect(result.registry.deleteSession(id('root'))).rejects.toMatchObject({ remainingSessionIds: ['root'] })
    expect(result.events.filter(event => event.startsWith('deleted:'))).toEqual(['deleted:kid'])

    persistence.deleteFailure = undefined
    await expect(result.registry.deleteSession(id('root'))).resolves.toEqual(['root'])
    expect(result.events.filter(event => event.startsWith('deleted:'))).toEqual(['deleted:kid', 'deleted:root'])
  })

  it('reports a member that is still live after removal as remaining', async () => {
    const dir = await makeDir('still-live')
    const persistence = new FakePersistence([header('root', dir)])
    const result = await harness({ persistence, live: [header('root', dir)] })

    await expect(result.registry.deleteSession(id('root'))).rejects.toMatchObject({
      name: 'WorkspaceSessionDeleteFailedError',
      remainingSessionIds: ['root'],
      cause: new Error('session(s) root still exist after deletion'),
    })
    expect(result.registry.archivedSessionIds).toEqual([])
  })

  it('ignores unarchive and refuses pin while a deletion marker is present', async () => {
    const dir = await makeDir('deleting-archive')
    const persistence = new FakePersistence([header('root', dir)])
    const result = await harness({ persistence })
    await result.registry.archiveSession(id('root'))
    const pinFailures: unknown[] = []
    result.ctx.on('workspace/session-deleting', async ({ sessionIds }) => {
      if (!sessionIds.includes(id('root'))) return
      await result.registry.unarchiveSession(id('root'))
      await result.registry.pinSession(id('root')).catch((error: unknown) => { pinFailures.push(error) })
    })

    await expect(result.registry.deleteSession(id('root'))).resolves.toEqual(['root'])
    expect(pinFailures[0]).toBeInstanceOf(WorkspaceUnknownSessionError)
    // The deletion marker owned the archive and pin sets; neither keeps the id.
    expect(storedState(result.pool).archivedSessionIds).toEqual([])
    expect(storedState(result.pool).pinnedSessionIds).toEqual([])
  })

  it('leaves the marker when finalization fails and finalizes it before the next deletion', async () => {
    const dir = await makeDir('finalize-failure')
    const persistence = new FakePersistence([header('root', dir), header('other', dir)])
    const faults = { global: false }
    const result = await harness({ persistence, faults })
    const arm = result.ctx.on('workspace/session-deleting', () => {
      faults.global = true
      arm()
    })

    const failed = result.registry.deleteSession(id('root'))
    await expect(failed).rejects.toMatchObject({
      name: 'WorkspaceSessionDeleteFailedError',
      remainingSessionIds: ['root'],
      cause: new Error('global write exploded'),
    })
    expect(storedState(result.pool).pendingDeletion).toEqual({ sessionIds: ['root'] })

    faults.global = false
    result.ctx.on('workspace/session-release', ({ sessionIds }) => {
      // The leftover marker was finalized before this deletion wrote its own.
      expect(sessionIds).toEqual(['other'])
      expect(result.registry.archivedSessionIds).toEqual([])
    })
    await expect(result.registry.deleteSession(id('other'))).resolves.toEqual(['other'])
    expect(storedState(result.pool).pendingDeletion).toBeUndefined()
    // Finalizing the leftover marker announced the member it found gone.
    expect(result.events.filter(event => event.startsWith('deleted:'))).toEqual(['deleted:root', 'deleted:other'])
  })

  it('reports both a removal failure and a finalization failure', async () => {
    const dir = await makeDir('double-failure')
    const persistence = new FakePersistence([header('root', dir)])
    persistence.deleteFailure = id('root')
    const result = await harness({ persistence })
    result.ctx.on('workspace/session-deleting', () => { persistence.statFailure = new Error('stat exploded') })

    const failed = result.registry.deleteSession(id('root'))
    await expect(failed).rejects.toMatchObject({ remainingSessionIds: ['root'] })
    const error: unknown = await failed.catch((caught: unknown) => caught)
    if (!(error instanceof WorkspaceSessionDeleteFailedError)) throw new Error('expected a failed deletion')
    expect(error.cause).toBeInstanceOf(AggregateError)
    expect((error.cause as AggregateError).errors.map(String)).toEqual([
      'Error: removing "root" failed',
      'Error: stat exploded',
    ])
  })

  it('runs deletions one at a time without holding other registry writes', async () => {
    const dir = await makeDir('serial')
    const persistence = new FakePersistence([header('first', dir), header('second', dir), header('bystander', dir)])
    const result = await harness({ persistence })
    let unblock: (() => void) | undefined
    const blocked = new Promise<void>((resolve) => { unblock = resolve })
    result.ctx.on('workspace/session-release', ({ sessionIds }) => sessionIds.includes(id('first')) ? blocked : undefined)

    const first = result.registry.deleteSession(id('first'))
    const second = result.registry.deleteSession(id('second'))
    await vi.waitFor(() => { expect(result.events).toEqual(['release:first']) })
    // Archive and pin of other Sessions complete while the first release is pending.
    await result.registry.pinSession(id('bystander'))
    await result.registry.archiveSession(id('bystander'))
    expect(result.events.filter(event => event.startsWith('release:'))).toEqual(['release:first'])
    unblock?.()
    await expect(first).resolves.toEqual(['first'])
    await expect(second).resolves.toEqual(['second'])
    expect(result.events.filter(event => event.startsWith('release:'))).toEqual(['release:first', 'release:second'])
    expect(result.registry.archivedSessionIds).toEqual(['bystander'])
  })

  it('finalizes a marker that a crash left behind when the registry starts', async () => {
    const dir = await makeDir('startup')
    const pool = new MemoryMediaPool()
    const workspaceId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000001')
    pool.versions.set('workspace', 2)
    pool.media.set('workspace', {
      tables: new Map([['workspaces', new Map<string, unknown>([[workspaceId, {
        path: dir,
        title: 'startup',
        sessionIds: ['gone', 'kept', 'stays-archived'],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }]])]]),
      global: {
        initialized: true,
        workspaceIds: [workspaceId],
        archivedSessionIds: ['stays-archived'],
        pinnedSessionIds: [],
        pendingDeletion: { sessionIds: ['gone', 'kept', 'stays-archived'] },
      },
    })
    const persistence = new FakePersistence([header('kept', dir), header('stays-archived', dir)])
    const result = await harness({ pool, persistence })

    expect(result.registry.archivedSessionIds).toEqual(['stays-archived'])
    expect(result.registry.get(workspaceId)?.sessionIds).toEqual(['kept', 'stays-archived'])
    expect(storedRecords(pool)[0]?.sessionIds).toEqual(['kept', 'stays-archived'])
    expect(storedState(pool).pendingDeletion).toBeUndefined()
    expect(pool.versions.get('workspace')).toBe(4)
    expect(result.events).toEqual([])
  })

  it('restores the archive state a version 3 marker recorded when finalizing it', async () => {
    const dir = await makeDir('startup-v3')
    const pool = new MemoryMediaPool()
    const workspaceId = brandString<WorkspaceId>('00000000-0000-4000-8000-000000000001')
    pool.versions.set('workspace', 3)
    pool.media.set('workspace', {
      tables: new Map([['workspaces', new Map<string, unknown>([[workspaceId, {
        path: dir,
        title: 'startup-v3',
        sessionIds: ['gone', 'kept', 'stays-archived'],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }]])]]),
      global: {
        initialized: true,
        workspaceIds: [workspaceId],
        archivedSessionIds: ['kept', 'stays-archived', 'gone'],
        pinnedSessionIds: [],
        pendingDeletion: {
          sessionIds: ['gone', 'kept', 'stays-archived'],
          unarchivedSessionIds: ['kept', 'gone'],
        },
      },
    })
    const persistence = new FakePersistence([header('kept', dir), header('stays-archived', dir)])
    const result = await harness({ pool, persistence })

    expect(result.registry.archivedSessionIds).toEqual(['stays-archived'])
    expect(storedState(pool).archivedSessionIds).toEqual(['stays-archived'])
    expect(storedState(pool).pendingDeletion).toBeUndefined()
    expect(pool.versions.get('workspace')).toBe(4)
  })

  it('deletes from stored headers alone when no live Session store is composed', async () => {
    const dir = await makeDir('no-live-store')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'subagent' })])
    const result = await harness({ persistence, withoutSessions: true })
    await expect(result.registry.deleteSession(id('root'))).resolves.toEqual(['root', 'kid'])
    expect(persistence.stored.size).toBe(0)
  })

  it('defaults the release timeout to three seconds, the clean-up timeout to ten, and rejects zero', () => {
    expect(WorkspaceRegistry.Config({}).deleteReleaseTimeoutMs).toBe(3_000)
    expect(WorkspaceRegistry.Config({}).deleteCleanupTimeoutMs).toBe(10_000)
    expect(() => WorkspaceRegistry.Config({ deleteReleaseTimeoutMs: 0 })).toThrow()
    expect(() => WorkspaceRegistry.Config({ deleteCleanupTimeoutMs: 0 })).toThrow()
    expect(() => WorkspaceRegistry.Config({ deleteCleanupTimeoutMs: -1 })).toThrow()
  })
})
