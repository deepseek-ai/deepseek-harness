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
  WorkspaceSessionReleaseTimeoutError,
  WorkspaceUnknownSessionError,
  type WorkspaceDomainState,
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
  ctx.on('workspace/session-delete-failed', record('failed'))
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
    // The deleted root is no longer known, even through the header index.
    await expect(result.registry.deleteSession(id('root'))).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
    await expect(result.registry.pinSession(id('root'))).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
  })

  it('writes no registry state until the stored history is removed', async () => {
    const dir = await makeDir('no-state')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'side' })])
    const result = await harness({ persistence })
    await result.registry.archiveSession(id('kid'))
    await result.registry.pinSession(id('root'))
    const before = storedState(result.pool)
    const seen: Array<{ readonly unchanged: boolean; readonly archived: readonly SessionId[] }> = []
    const look = (): void => {
      seen.push({ unchanged: storedState(result.pool) === before, archived: result.registry.archivedSessionIds })
    }
    result.ctx.on('workspace/session-release', look)
    result.ctx.on('workspace/session-deleting', look)

    await result.registry.deleteSession(id('root'))
    expect(seen).toEqual([
      { unchanged: true, archived: ['kid'] },
      { unchanged: true, archived: ['kid'] },
    ])
    expect(result.registry.archivedSessionIds).toEqual([])
    expect(result.registry.pinnedSessionIds).toEqual([])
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
    const reservedAtFailure: number[] = []
    result.ctx.on('workspace/session-delete-failed', () => {
      reservedAtFailure.push(persistence.reserved.size)
      throw new Error('restore exploded')
    })

    const refused = result.registry.deleteSession(id('root'))
    await expect(refused).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    expect(storedState(result.pool)).toBe(before)
    expect(result.registry.pinnedSessionIds).toEqual(['root'])
    // The released members are reported once every lock is released; a failing listener is only logged.
    expect(result.events).toEqual(['release:root,agent', 'failed:root,agent'])
    expect(reservedAtFailure).toEqual([0])
    expect(result.warn).toHaveBeenCalledWith(expect.stringContaining('restore exploded'))
    expect(persistence.stored.size).toBe(2)
    expect(persistence.reserved.size).toBe(0)
  })

  it('checks the precondition once every write lock is held and removes nothing when it declines or rejects', async () => {
    const dir = await makeDir('precondition')
    const persistence = new FakePersistence([header('root', dir), header('kid', dir, { parent: 'root', origin: 'side' })])
    const result = await harness({ persistence })
    const before = storedState(result.pool)
    const reservedAtCheck: number[] = []
    const declined = result.registry.deleteSession(id('root'), {
      precondition: () => {
        reservedAtCheck.push(persistence.reserved.size)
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
    expect(reservedAtCheck).toEqual([2])
    expect(storedState(result.pool)).toBe(before)
    // Both a decline and a rejection report the released members without cleaning owner data.
    expect(result.events).toEqual(['release:root,kid', 'failed:root,kid', 'release:root,kid', 'failed:root,kid'])
    expect(persistence.stored.size).toBe(2)
    expect(persistence.reserved.size).toBe(0)

    await expect(result.registry.deleteSession(id('root'), { precondition: () => Promise.resolve(true) }))
      .resolves.toEqual(['root', 'kid'])
    expect(persistence.stored.size).toBe(0)
  })

  it('refuses a live-only root that ends during its release', async () => {
    const dir = await makeDir('vanished')
    const persistence = new FakePersistence([])
    const result = await harness({ persistence })
    // A Session that went live after startup is known only through the live store.
    result.live.set(id('live'), { header: header('live', dir) })
    result.ctx.on('workspace/session-release', () => { result.live.delete(id('live')) })
    const before = storedState(result.pool)

    await expect(result.registry.deleteSession(id('live'))).rejects.toBeInstanceOf(WorkspaceUnknownSessionError)
    expect(storedState(result.pool)).toBe(before)
    expect(result.events).toEqual(['release:live', 'failed:live'])
    expect(persistence.reserved.size).toBe(0)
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

  it('fails after a release timeout without writing and frees the deletion chain', async () => {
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

    const before = storedState(result.pool)
    const failed = result.registry.deleteSession(id('stuck'))
    await expect(failed).rejects.toBeInstanceOf(WorkspaceSessionReleaseTimeoutError)
    await expect(failed).rejects.toMatchObject({
      message: "cannot delete session 'stuck': releasing session(s) stuck, kid did not finish within 20 ms",
      sessionId: 'stuck',
      sessionIds: ['stuck', 'kid'],
      timeoutMs: 20,
    })
    // No registry state was written: the pin, the archive set, and the deletion chain stay as they were.
    expect(storedState(result.pool)).toBe(before)
    expect(result.registry.archivedSessionIds).toEqual(['kid'])
    expect(result.registry.pinnedSessionIds).toEqual(['stuck'])
    expect(workspace.sessionIds).toEqual(['kid', 'next', 'stuck'])
    expect(persistence.stored.size).toBe(3)
    expect(persistence.reserved.size).toBe(0)
    expect(result.events).not.toContain('deleted:stuck,kid')
    expect(result.events).toContain('failed:stuck,kid')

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
    expect(result.events).toEqual(['release:root,kid', 'failed:root,kid'])
  })

  it('drops the removed members after a partial removal and keeps the survivors', async () => {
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
    // The member that did leave is announced as deleted; the survivor is reported as failed.
    expect(result.events.filter(event => event.startsWith('deleted:'))).toEqual(['deleted:kid'])
    expect(result.events.filter(event => event.startsWith('failed:'))).toEqual(['failed:root'])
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

  it('lets unarchive and pin run during the deletion and drops the deleted id afterwards', async () => {
    const dir = await makeDir('deleting-archive')
    const persistence = new FakePersistence([header('root', dir)])
    const result = await harness({ persistence })
    await result.registry.archiveSession(id('root'))
    result.ctx.on('workspace/session-deleting', async ({ sessionIds }) => {
      if (!sessionIds.includes(id('root'))) return
      await result.registry.unarchiveSession(id('root'))
      await result.registry.pinSession(id('root'))
    })

    await expect(result.registry.deleteSession(id('root'))).resolves.toEqual(['root'])
    expect(storedState(result.pool).archivedSessionIds).toEqual([])
    expect(storedState(result.pool).pinnedSessionIds).toEqual([])
  })

  it('keeps the registry state when updating it after removal fails', async () => {
    const dir = await makeDir('update-failure')
    const persistence = new FakePersistence([header('root', dir), header('other', dir)])
    const faults = { global: false }
    const result = await harness({ persistence, faults })
    await result.registry.pinSession(id('root'))
    const arm = result.ctx.on('workspace/session-deleting', () => {
      faults.global = true
      arm()
    })

    await expect(result.registry.deleteSession(id('root'))).rejects.toMatchObject({
      name: 'WorkspaceSessionDeleteFailedError',
      remainingSessionIds: ['root'],
      cause: new Error('global write exploded'),
    })
    expect(persistence.stored.has(id('root'))).toBe(false)
    // The failed write leaves the pin of the removed Session in place, and nothing announces it.
    expect(storedState(result.pool).pinnedSessionIds).toEqual(['root'])
    expect(result.events.filter(event => event.startsWith('deleted:'))).toEqual([])

    faults.global = false
    await expect(result.registry.deleteSession(id('other'))).resolves.toEqual(['other'])
    expect(result.events.filter(event => event.startsWith('deleted:'))).toEqual(['deleted:other'])
  })

  it('reports both a removal failure and a registry update failure', async () => {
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
