/** Deletion capability refusal and the write-ownership probe of the SQLite backend. @module */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { SessionId, SessionSeq, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as plugin from '../src/index.ts'

const faults = vi.hoisted(() => ({ flock: '' }))
vi.mock('@deepseek-ai/node-addon-system/flock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/node-addon-system/flock')>()
  return { ...actual, tryLockExclusive: async (fd: number) => {
    if (faults.flock !== '') {
      const code = faults.flock
      faults.flock = ''
      throw Object.assign(new Error(`flock failed: ${code}`), { code })
    }
    await actual.tryLockExclusive(fd)
  } }
})
// Windows locks a named semaphore instead of calling flock; the same fault refuses it.
vi.mock('../src/win32.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/win32.ts')>()
  return { ...actual, acquireLockHandleWin32: async (path: string) => {
    if (faults.flock !== '') {
      const code = faults.flock
      faults.flock = ''
      throw Object.assign(new Error(`lock failed: ${code}`), { code })
    }
    return await actual.acquireLockHandleWin32(path)
  } }
})
afterEach(() => { faults.flock = '' })

const header = (id: string): SessionHeader => ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1, cwd: '/work', isSeeded: false })
const EVENTS: SessionEvent[] = [{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }]

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sqlite-delete-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  async function mount(backend: typeof plugin | typeof jsonl = plugin): Promise<SessionPersistence> {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(backend, { root, compression: 'none' })
    return ctx.sessionPersistence
  }
  async function stored(persistence: SessionPersistence, id: string): Promise<void> {
    const handle = await persistence.create(header(id))
    await handle.append(EVENTS)
    await handle.close()
  }
  return { mount, stored }
}

describe('SQLite session deletion', () => {
  it('reports no deletion support and refuses every reservation', async () => {
    const { mount, stored } = await fixture()
    const persistence = await mount()
    await stored(persistence, 'kept')
    expect(persistence.capabilities()).toEqual({ delete: false })
    await expect(persistence.reserveDeletion(SessionId('kept'))).rejects.toMatchObject({ code: 'SESSION_DELETE_UNSUPPORTED' })
    const reader = await persistence.open(SessionId('kept'), 'read')
    expect((await reader.read()).events).toEqual(EVENTS)
    await reader.close()
  })

  it.skipIf(process.platform === 'win32')('answers whether another process holds the write ownership', async () => {
    const { mount, stored } = await fixture()
    const first = await mount()
    const second = await mount()
    await stored(first, 'probed')

    expect(await first.isWriteHeldElsewhere(SessionId('absent'))).toBe(false)
    expect(await first.isWriteHeldElsewhere(SessionId('probed'))).toBe(false)
    const writer = await second.open(SessionId('probed'), 'write')
    expect(await second.isWriteHeldElsewhere(SessionId('probed'))).toBe(false)
    expect(await first.isWriteHeldElsewhere(SessionId('probed'))).toBe(true)
    await writer.close()
    expect(await first.isWriteHeldElsewhere(SessionId('probed'))).toBe(false)

    // A created Session belongs to its creating process.
    const pending = await first.create(header('pending'))
    expect(await first.isWriteHeldElsewhere(SessionId('pending'))).toBe(false)
    await pending.close()
  })

  it.skipIf(process.platform === 'win32')('answers concurrent probes of one Session identically', async () => {
    const { mount, stored } = await fixture()
    const first = await mount()
    const second = await mount()
    await stored(first, 'raced')

    expect(await Promise.all([
      first.isWriteHeldElsewhere(SessionId('raced')),
      first.isWriteHeldElsewhere(SessionId('raced')),
    ])).toEqual([false, false])

    const writer = await second.open(SessionId('raced'), 'write')
    // The probe's own lock must not read as a foreign holder to its peer.
    expect(await Promise.all([
      first.isWriteHeldElsewhere(SessionId('raced')),
      first.isWriteHeldElsewhere(SessionId('raced')),
    ])).toEqual([true, true])
    await writer.close()
  })

  it('probes a legacy JSONL Session that SQLite has not imported', async () => {
    const { mount, stored } = await fixture()
    await stored(await mount(jsonl), 'legacy')
    const persistence = await mount()
    expect(await persistence.isWriteHeldElsewhere(SessionId('legacy'))).toBe(false)
  })

  it('propagates a lock failure that is not contention, and honors cancellation', async () => {
    const { mount, stored } = await fixture()
    const persistence = await mount()
    await stored(persistence, 'refused')
    faults.flock = 'EACCES'
    await expect(persistence.isWriteHeldElsewhere(SessionId('refused'))).rejects.toMatchObject({ code: 'EACCES' })
    await expect(persistence.isWriteHeldElsewhere(SessionId('refused'), { signal: AbortSignal.abort(new Error('stop')) }))
      .rejects.toThrow('stop')
    const late = new AbortController()
    const probing = persistence.isWriteHeldElsewhere(SessionId('refused'), { signal: late.signal })
    late.abort(new Error('late'))
    await expect(probing).rejects.toThrow('late')
  })
})
