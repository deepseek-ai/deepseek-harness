/**
 * Exclusion and release through real kernel locks on every platform, and the POSIX lock-path verification under
 * injected faults. Kernel `flock` locks conflict between two descriptors inside one process, so a second
 * acquisition here behaves as one from another process does. Filesystem and flock refusals are injected through
 * the module mocks below, because file modes cannot produce them deterministically.
 */

import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { FileLock } from '../src/index.ts'

const LOCK = 'held.lock'

const faults = vi.hoisted(() => ({
  /** Errno code the next flock call rejects with. */
  flock: '',
  /** The next stat of the lock path rejects with EACCES. */
  stat: false,
  /** For this many stats of the lock path, replace the file first, so the locked file is no longer at the path. */
  replace: 0,
  /** Before the next stat of the lock path, remove the file. */
  remove: false,
}))

vi.mock('@deepseek-ai/node-addon-system/flock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/node-addon-system/flock')>()
  return {
    ...actual,
    tryLockExclusive: async (fd: number): Promise<void> => {
      if (faults.flock !== '') {
        const code = faults.flock
        faults.flock = ''
        throw Object.assign(new Error(`${code}: injected flock failure`), { code })
      }
      await actual.tryLockExclusive(fd)
    },
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      if (String(args[0]).endsWith('held.lock')) {
        if (faults.stat) {
          faults.stat = false
          throw Object.assign(new Error('EACCES: injected stat failure'), { code: 'EACCES' })
        }
        if (faults.remove) {
          faults.remove = false
          await actual.unlink(args[0])
        } else if (faults.replace > 0) {
          faults.replace -= 1
          await actual.unlink(args[0])
          await actual.writeFile(args[0], '')
        }
      }
      return actual.stat(...args)
    },
  }
})

afterEach(() => {
  faults.flock = ''
  faults.stat = false
  faults.replace = 0
  faults.remove = false
})

/** A temporary directory with a lock path in it; locks taken through `acquire` are released when the test ends. */
async function fixture(): Promise<{ path: string; acquire: (at?: string) => Promise<FileLock | undefined> }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-file-lock-'))
  const taken: FileLock[] = []
  onTestFinished(async () => {
    try {
      await Promise.all(taken.map(lock => lock.release()))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  const path = join(root, LOCK)
  return {
    path,
    acquire: async (at = path) => {
      const lock = await FileLock.tryAcquire(at)
      if (lock !== undefined) taken.push(lock)
      return lock
    },
  }
}

describe('file lock', () => {
  it('refuses a second holder until the first releases', async () => {
    const { acquire } = await fixture()
    const first = await acquire()
    expect(first).toBeInstanceOf(FileLock)
    await expect(acquire()).resolves.toBeUndefined()

    await first?.release()
    const next = await acquire()
    expect(next).toBeInstanceOf(FileLock)
    await next?.release()
    // A repeated release does nothing: the lock taken afterwards stays held.
    const last = await acquire()
    await next?.release()
    await expect(acquire()).resolves.toBeUndefined()
    await last?.release()
  })

  it('locks different paths independently', async () => {
    const { path, acquire } = await fixture()
    await expect(acquire()).resolves.toBeInstanceOf(FileLock)
    await expect(acquire(join(path, '..', 'other.lock'))).resolves.toBeInstanceOf(FileLock)
  })
})

describe.skipIf(process.platform === 'win32')('POSIX file lock', () => {
  it('creates an empty lock file and keeps it after release', async () => {
    const { path, acquire } = await fixture()
    const lock = await acquire()
    expect(await readFile(path, 'utf8')).toBe('')
    await lock?.release()
    expect(existsSync(path)).toBe(true)
  })

  it('rejects when the directory of the lock path does not exist', async () => {
    const { path } = await fixture()
    await expect(FileLock.tryAcquire(join(path, '..', 'missing', LOCK))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('admits a new holder after the held lock file is removed', async () => {
    const { path, acquire } = await fixture()
    await acquire()
    // The held lock stays on the removed file, so the path is free for the file created next.
    await rm(path)
    await expect(acquire()).resolves.toBeInstanceOf(FileLock)
  })

  it('reports the EWOULDBLOCK name of flock contention as a held lock', async () => {
    const { acquire } = await fixture()
    faults.flock = 'EWOULDBLOCK'
    await expect(acquire()).resolves.toBeUndefined()
    await expect(acquire()).resolves.toBeInstanceOf(FileLock)
  })

  it('rejects a flock failure other than contention', async () => {
    const { acquire } = await fixture()
    faults.flock = 'EACCES'
    await expect(acquire()).rejects.toMatchObject({ code: 'EACCES' })
    await expect(acquire()).resolves.toBeInstanceOf(FileLock)
  })

  it('rejects and gives the lock up when the lock path cannot be read back', async () => {
    const { acquire } = await fixture()
    faults.stat = true
    await expect(acquire()).rejects.toMatchObject({ code: 'EACCES' })
    // The failed acquisition locked the file before the stat; a held lock here would mean its descriptor leaked.
    await expect(acquire()).resolves.toBeInstanceOf(FileLock)
  })

  it.each(['removed', 'replaced'] as const)('locks the file now at the path when the locked one was %s', async (change) => {
    const { path, acquire } = await fixture()
    if (change === 'removed') faults.remove = true
    else faults.replace = 1
    await expect(acquire()).resolves.toBeInstanceOf(FileLock)
    // The lock is on the file at the path, so the path is held.
    expect(existsSync(path)).toBe(true)
    await expect(acquire()).resolves.toBeUndefined()
  })

  it('reports a lock path that changes on every pass as held', async () => {
    const { acquire } = await fixture()
    faults.replace = 3
    await expect(acquire()).resolves.toBeUndefined()
    expect(faults.replace).toBe(0)
    await expect(acquire()).resolves.toBeInstanceOf(FileLock)
  })
})
