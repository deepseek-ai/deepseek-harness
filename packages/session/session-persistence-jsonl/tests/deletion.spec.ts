/**
 * Session deletion through the JSONL backend: the read-only write-lock probe,
 * deletion reservations that exclude every writer while readers continue,
 * release without deletion, removal of every stored generation, residue
 * sweeping after an interrupted removal, and independence of copied forks.
 * A second backend instance over the same root stands in for another
 * process: kernel `flock` locks conflict between two descriptors even inside
 * one process. Filesystem refusals are injected through the module mocks below.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import {
  SessionAlreadyExistsError,
  SessionAlreadyOwnedError,
  SessionPersistenceNotFoundError,
} from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as JsonlSessionPersistence from '../src/index.ts'
import { DELETION_RESIDUE_INFIX, isDeletionResidue } from '../src/deletion.ts'
import { generationLogPath, sessionDir } from '../src/format.ts'
import { SessionWriteLease } from '../src/lease.ts'

const refuse = vi.hoisted(() => ({
  /** Next rename of a session directory fails EBUSY. */
  rename: false,
  /** Resolves one rename to let a test hold it in flight. */
  renameGate: undefined as Promise<void> | undefined,
  /** Removals of residue directories fail EACCES while set. */
  residueRemoval: false,
  /** Next lock acquisition (flock, or the Windows semaphore) fails EACCES, a non-contention refusal. */
  flock: false,
}))

const migrations = vi.hoisted(() => ({ prepared: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const fail = (code: string, syscall: string): never => {
    throw Object.assign(new Error(`${code}: injected ${syscall} refusal`), { code })
  }
  return {
    ...actual,
    rename: (async (from: string, to: string) => {
      if (refuse.rename) {
        refuse.rename = false
        fail('EBUSY', 'rename')
      }
      const gate = refuse.renameGate
      refuse.renameGate = undefined
      await gate
      return actual.rename(from, to)
    }) as typeof actual.rename,
    rm: (async (path: string, options?: Parameters<typeof actual.rm>[1]) => {
      if (refuse.residueRemoval && isDeletionResidue(path)) fail('EACCES', 'rm')
      return actual.rm(path, options)
    }) as typeof actual.rm,
  }
})

vi.mock('@deepseek-ai/node-addon-system/flock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/node-addon-system/flock')>()
  return {
    tryLockExclusive: async (fd: number): Promise<void> => {
      if (refuse.flock) {
        refuse.flock = false
        throw Object.assign(new Error('EACCES: injected flock refusal'), { code: 'EACCES' })
      }
      return actual.tryLockExclusive(fd)
    },
  }
})

// Windows locks a named semaphore instead of calling flock; the same flag refuses it.
vi.mock('../src/win32.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/win32.ts')>()
  return {
    ...actual,
    acquireLockHandleWin32: async (path: string): Promise<number> => {
      if (refuse.flock) {
        refuse.flock = false
        throw Object.assign(new Error('EACCES: injected lock refusal'), { code: 'EACCES' })
      }
      return actual.acquireLockHandleWin32(path)
    },
  }
})

vi.mock('../src/generation.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/generation.ts')>()
  return {
    ...actual,
    prepareJsonlMigration: (...args: Parameters<typeof actual.prepareJsonlMigration>) => {
      migrations.prepared += 1
      return actual.prepareJsonlMigration(...args)
    },
  }
})

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  refuse.rename = false
  refuse.renameGate = undefined
  refuse.residueRemoval = false
  refuse.flock = false
  migrations.prepared = 0
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const id = (raw: string): SessionId => brandString<SessionId>(raw)

function meta(raw: string, cwd = '/work'): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: id(raw), createdAt: 1_000, cwd, isSeeded: false }
}

const EVENTS: SessionEvent[] = [
  { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
  { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
]

async function freshRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-jsonl-delete-'))
  dirs.push(root)
  return root
}

async function mount(root: string): Promise<{ ctx: Context; persistence: SessionPersistence }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  return { ctx, persistence: ctx.sessionPersistence }
}

async function stored(persistence: SessionPersistence, raw: string, cwd = '/work'): Promise<void> {
  const handle = await persistence.create(meta(raw, cwd))
  await handle.append(EVENTS)
  await handle.close()
}

async function readEvents(persistence: SessionPersistence, raw: string): Promise<readonly SessionEvent[]> {
  const reader = await persistence.open(id(raw), 'read')
  try {
    return (await reader.read()).events
  } finally {
    await reader.close()
  }
}

describe('JSONL session deletion', () => {
  it('reports deletion support', async () => {
    const { persistence } = await mount(await freshRoot())
    expect(persistence.capabilities()).toEqual({ delete: true })
  })

  it('answers whether another process holds the write lock without keeping it', async () => {
    const root = await freshRoot()
    const first = (await mount(root)).persistence
    const second = (await mount(root)).persistence
    await stored(first, 'probed')

    // Nobody holds the stored session, and an absent one has no writer anywhere.
    expect(await first.isWriteHeldElsewhere(id('probed'))).toBe(false)
    expect(await first.isWriteHeldElsewhere(id('absent'))).toBe(false)
    // The probe released the lock: the other instance takes it at once.
    const writer = await second.open(id('probed'), 'write')
    // The holding instance sees its own writer, the other one sees a foreign holder.
    expect(await second.isWriteHeldElsewhere(id('probed'))).toBe(false)
    expect(await first.isWriteHeldElsewhere(id('probed'))).toBe(true)
    // A peer probe sees the same foreign holder, not this probe's own in-flight lock.
    expect(await Promise.all([
      first.isWriteHeldElsewhere(id('probed')),
      first.isWriteHeldElsewhere(id('probed')),
    ])).toEqual([true, true])
    await writer.close()
    expect(await first.isWriteHeldElsewhere(id('probed'))).toBe(false)

    // A created, unmaterialized session belongs to this process only.
    const pending = await first.create(meta('pending'))
    expect(await first.isWriteHeldElsewhere(id('pending'))).toBe(false)
    expect(await second.isWriteHeldElsewhere(id('pending'))).toBe(false)
    await pending.close()
  })

  it('propagates a lock failure that is not contention, and honors cancellation', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)
    await stored(persistence, 'refused')
    refuse.flock = true
    await expect(persistence.isWriteHeldElsewhere(id('refused'))).rejects.toMatchObject({ code: 'EACCES' })
    // The failed probe dropped its in-process claim.
    const writer = await persistence.open(id('refused'), 'write')
    await writer.close()

    const aborted = AbortSignal.abort(new Error('stop'))
    await expect(persistence.isWriteHeldElsewhere(id('refused'), { signal: aborted })).rejects.toThrow('stop')
    await expect(persistence.reserveDeletion(id('refused'), { signal: aborted })).rejects.toThrow('stop')
    const late = new AbortController()
    const resolving = persistence.isWriteHeldElsewhere(id('refused'), { signal: late.signal })
    late.abort(new Error('late'))
    await expect(resolving).rejects.toThrow('late')
    const reserving = persistence.reserveDeletion(id('refused'), { signal: late.signal })
    await expect(reserving).rejects.toThrow('late')
  })

  it('refuses a reservation while any writer holds the session', async () => {
    const root = await freshRoot()
    const first = (await mount(root)).persistence
    const second = (await mount(root)).persistence
    await stored(first, 'held')

    const writer = await first.open(id('held'), 'write')
    await expect(first.reserveDeletion(id('held'))).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await expect(second.reserveDeletion(id('held'))).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await writer.close()

    // The refused reservation dropped its claim: the session opens for write again.
    const reopened = await second.open(id('held'), 'write')
    await reopened.close()

    const reservation = await first.reserveDeletion(id('held'))
    await expect(first.reserveDeletion(id('held'))).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await reservation.release()
  })

  it('excludes every writer while reserved and keeps reads working', async () => {
    const root = await freshRoot()
    const first = (await mount(root)).persistence
    const second = (await mount(root)).persistence
    await stored(first, 'reserved')

    const reservation = await first.reserveDeletion(id('reserved'))
    await expect(first.open(id('reserved'), 'write')).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await expect(second.open(id('reserved'), 'write')).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await expect(first.create(meta('reserved'))).rejects.toBeInstanceOf(SessionAlreadyExistsError)
    await expect(second.create(meta('reserved'))).rejects.toBeInstanceOf(SessionAlreadyExistsError)
    expect(await first.isWriteHeldElsewhere(id('reserved'))).toBe(false)
    expect(await second.isWriteHeldElsewhere(id('reserved'))).toBe(true)

    expect(await readEvents(first, 'reserved')).toEqual(EVENTS)
    expect(await readEvents(second, 'reserved')).toEqual(EVENTS)
    expect((await second.stat(id('reserved')))?.header.id).toBe('reserved')
    expect((await second.list()).map(entry => entry.header.id)).toEqual(['reserved'])
    await reservation.release()
  })

  it('leaves the session intact after release', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)
    await stored(persistence, 'kept')

    const reservation = await persistence.reserveDeletion(id('kept'))
    await reservation.release()
    await reservation.release()
    await expect(reservation.delete()).rejects.toThrow('the deletion reservation is already released')

    const writer = await persistence.open(id('kept'), 'write')
    await writer.append([{ type: 'turn/start', seq: SessionSeq(2), time: 3, data: { turn: 2 } }])
    await writer.close()
    expect((await readEvents(persistence, 'kept')).map(event => event.seq)).toEqual([0, 1, 2])

    {
      await using disposed = await persistence.reserveDeletion(id('kept'))
      expect(disposed).toBeDefined()
    }
    const again = await persistence.open(id('kept'), 'write')
    await again.close()
  })

  it('releases the claim even when the lock release fails', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)
    await stored(persistence, 'release-fails')
    const reservation = await persistence.reserveDeletion(id('release-fails'))
    const release = vi.spyOn(SessionWriteLease.prototype, 'release')
    release.mockImplementationOnce(async function (this: SessionWriteLease) {
      release.mockRestore()
      await this.release()
      throw Object.assign(new Error('EIO: injected release failure'), { code: 'EIO' })
    })
    await expect(reservation.release()).rejects.toMatchObject({ code: 'EIO' })
    const writer = await persistence.open(id('release-fails'), 'write')
    await writer.close()
  })

  it('releases held reservations at unload and reports a release failure', async () => {
    const root = await freshRoot()
    const ctx = new Context()
    await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
    const reported = vi.spyOn(ctx.logger, 'error').mockImplementation(() => undefined)
    await stored(ctx.sessionPersistence, 'held-at-unload')
    const reservation = await ctx.sessionPersistence.reserveDeletion(id('held-at-unload'))
    const failure = new Error('release exploded')
    vi.spyOn(reservation, 'release').mockRejectedValue(failure)
    await ctx.fiber.dispose()
    // Cordis contains effect-disposal failures and reports them; the backend's
    // teardown aggregate names the reservation that refused to release.
    const aggregate = reported.mock.calls
      .map((call): unknown => call[0])
      .find((value): value is AggregateError => value instanceof AggregateError)
    expect(aggregate?.message).toContain('session-persistence-jsonl dispose failed')
    expect(aggregate?.errors).toEqual([failure])
  })

  it('deletes every stored generation and forgets the session', async () => {
    const root = await freshRoot()
    const first = (await mount(root)).persistence
    const second = (await mount(root)).persistence
    await stored(first, 'doomed')
    await stored(first, 'neighbor')
    const dir = sessionDir(root, '/work', id('doomed'))
    // A historical generation and a migration temporary sit beside the current log.
    await writeFile(generationLogPath(root, '/work', id('doomed'), 3, 'none'), '{}\n')
    await writeFile(join(dir, '.publish-temp.tmp'), 'partial')
    // Warm the listing and cold-read caches that deletion must drop.
    expect((await first.list()).map(entry => entry.header.id).sort()).toEqual(['doomed', 'neighbor'])
    expect(await readEvents(first, 'doomed')).toEqual(EVENTS)

    const reservation = await first.reserveDeletion(id('doomed'))
    await reservation.delete()
    expect(existsSync(dir)).toBe(false)
    expect((await readdir(dirname(dir))).filter(isDeletionResidue)).toEqual([])

    for (const persistence of [first, second]) {
      expect(await persistence.stat(id('doomed'))).toBeUndefined()
      expect((await persistence.list()).map(entry => entry.header.id)).toEqual(['neighbor'])
      await expect(persistence.open(id('doomed'), 'read')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
      await expect(persistence.open(id('doomed'), 'write')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
    }
    expect(await readEvents(first, 'neighbor')).toEqual(EVENTS)

    await expect(reservation.delete()).rejects.toThrow('the deletion reservation is already deleted')
    await reservation.release()
    await reservation[Symbol.asyncDispose]()
    // The identity is free again once the directory is gone.
    await stored(second, 'doomed')
    expect(await readEvents(first, 'doomed')).toEqual(EVENTS)
  })

  it('deletes a session with no stored history without touching storage', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)

    const absent = await persistence.reserveDeletion(id('never-stored'))
    await expect(persistence.create(meta('never-stored'))).rejects.toBeInstanceOf(SessionAlreadyExistsError)
    await absent.delete()

    // A created session whose handle closed before materializing never existed.
    const blank = await persistence.create(meta('blank'))
    await blank.close()
    const reservation = await persistence.reserveDeletion(id('blank'))
    await reservation.delete()
    await stored(persistence, 'blank')
  })

  it('keeps the session and the reservation when the rename fails', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)
    await stored(persistence, 'busy')
    const reservation = await persistence.reserveDeletion(id('busy'))
    refuse.rename = true
    await expect(reservation.delete()).rejects.toMatchObject({ code: 'EBUSY' })
    await expect(persistence.open(id('busy'), 'write')).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    await reservation.release()
    expect(await readEvents(persistence, 'busy')).toEqual(EVENTS)
  })

  it('refuses a reservation whose stored log names another session', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)
    await stored(persistence, 'Case-Mismatch')
    const storedDir = sessionDir(root, '/work', id('Case-Mismatch'))
    const aliasDir = sessionDir(root, '/work', id('case-mismatch'))
    // A case-insensitive filesystem resolves the alias to the same directory; a
    // case-sensitive one needs a link to give the same log that second spelling.
    // The header is the only record of which session this log holds.
    if (existsSync(aliasDir)) await rename(storedDir, aliasDir)
    else await symlink(storedDir, aliasDir)

    await expect(persistence.reserveDeletion(id('case-mismatch'))).rejects.toThrow(
      'deletion refused because the stored log names session "Case-Mismatch"',
    )
    // The refusal released the claim and the lock, and the stored log survives.
    expect(await persistence.isWriteHeldElsewhere(id('case-mismatch'))).toBe(false)
    await expect(persistence.reserveDeletion(id('case-mismatch'))).rejects.toThrow('deletion refused')
    expect(existsSync(aliasDir)).toBe(true)
  })

  it('keeps the lock until a deletion already in flight finishes', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)
    await stored(persistence, 'racing')
    const reservation = await persistence.reserveDeletion(id('racing'))
    let openRename: () => void = () => {}
    refuse.renameGate = new Promise<void>((resolve) => { openRename = resolve })

    const deleting = reservation.delete()
    // The rename is in flight; releasing must not hand the lock to another writer.
    const releasing = reservation.release()
    await expect((await mount(root)).persistence.open(id('racing'), 'write'))
      .rejects.toBeInstanceOf(SessionAlreadyOwnedError)
    openRename()
    await Promise.all([deleting, releasing])
    expect(existsSync(sessionDir(root, '/work', id('racing')))).toBe(false)
  })

  it('releases a reservation left behind when the plugin unloads', async () => {
    const root = await freshRoot()
    const { ctx, persistence } = await mount(root)
    await stored(persistence, 'left')
    await persistence.reserveDeletion(id('left'))

    await ctx.fiber.dispose()

    // The kernel lock is free again, so another backend over the same root writes.
    const next = await mount(root)
    const writer = await next.persistence.open(id('left'), 'write')
    await writer.close()
  })

  it('reports residue it cannot remove and removes it at a later listing', async () => {
    const root = await freshRoot()
    const { ctx, persistence } = await mount(root)
    await stored(persistence, 'stuck')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    refuse.residueRemoval = true

    const reservation = await persistence.reserveDeletion(id('stuck'))
    await reservation.delete()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('remains until a later listing removes it'))
    const project = dirname(sessionDir(root, '/work', id('stuck')))
    expect((await readdir(project)).filter(isDeletionResidue)).toHaveLength(1)
    // Residue is invisible to every lookup.
    expect(await persistence.list()).toEqual([])
    expect(await persistence.stat(id('stuck'))).toBeUndefined()

    expect(warn).toHaveBeenCalledTimes(2)

    // A listing in another process removes it once removal succeeds.
    refuse.residueRemoval = false
    expect(await (await mount(root)).persistence.list()).toEqual([])
    expect((await readdir(project)).filter(isDeletionResidue)).toEqual([])
  })

  it('removes residue that a crash left after the rename', async () => {
    const root = await freshRoot()
    const project = join(root, '_no-cwd')
    const residue = join(project, `abc${DELETION_RESIDUE_INFIX}0123456789ab`)
    await mkdir(join(residue, 'nested'), { recursive: true })
    await writeFile(join(residue, 'nested', 'session.v4.jsonl'), '{}\n')

    expect(await (await mount(root)).persistence.list()).toEqual([])
    expect(existsSync(residue)).toBe(false)
    expect(existsSync(project)).toBe(true)
  })

  it('keeps a copied fork readable after its parent is deleted', async () => {
    const root = await freshRoot()
    const { persistence } = await mount(root)
    await stored(persistence, 'parent')
    const marker: SessionEvent = { type: 'session/end-seed', seq: SessionSeq(2), time: 3, data: { inherited: true } }
    const fork = await persistence.create({ ...meta('fork'), isSeeded: true }, {
      inheritedEventCount: SessionLogOffset(2),
      parentSource: { sessionId: id('parent'), endSeq: SessionLogOffset(2), events: [...EVENTS, marker] },
    })
    await fork.close()

    const reservation = await persistence.reserveDeletion(id('parent'))
    await reservation.delete()
    expect(await readEvents(persistence, 'fork')).toEqual([...EVENTS, marker])
  })

  it('deletes a historical parent without reading its children', async () => {
    const root = await freshRoot()
    const write = async (raw: string, extra: Record<string, unknown>): Promise<void> => {
      const path = generationLogPath(root, undefined, id(raw), 3, 'none')
      await mkdir(dirname(path), { recursive: true })
      const header = { type: 'session', version: 3, id: raw, createdAt: 1, isSeeded: false, delegationDepth: 0, ...extra }
      await writeFile(path, `${JSON.stringify(header)}\n${JSON.stringify({ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } })}\n`)
    }
    await write('old-parent', {})
    await write('old-child', { parentSession: 'old-parent', delegationDepth: 1 })
    const { persistence } = await mount(root)

    const reservation = await persistence.reserveDeletion(id('old-parent'))
    await reservation.delete()
    expect(migrations.prepared).toBe(0)
    expect(await readdir(sessionDir(root, undefined, id('old-child')))).toEqual(['session.v3.jsonl'])
  })
})
