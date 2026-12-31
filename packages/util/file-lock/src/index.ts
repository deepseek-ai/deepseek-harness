/**
 * Cross-process exclusion identified by a lock path and decided by the kernel. The kernel releases a lock when
 * its holder closes it and when the holding process ends, so no lock outlives its holder and none is ever
 * expired or taken over. Acquisition never waits.
 * @module @deepseek-ai/dsh-file-lock
 */

import { open, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import { acquireSemaphoreWin32, releaseSemaphoreWin32 } from './win32.ts'

/**
 * Passes over the lock path before it is reported as held. A second pass is needed only when the locked file
 * was removed or replaced between its open and its lock; a path that changes on every pass is reported as held.
 */
const LOCK_PATH_PASSES = 3

/** The held kernel object: a locked POSIX descriptor or a Win32 semaphore handle. */
type Held =
  | { readonly kind: 'posix'; readonly file: FileHandle }
  | { readonly kind: 'win32'; readonly handle: number; readonly path: string }

/** Result of locking one opened lock file. */
type LockAttempt = 'held' | 'contended' | 'replaced'

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code
}

/**
 * Lock an opened lock file and compare it with the file now at the lock path.
 * @param file - the opened lock file.
 * @param path - the lock path the file was opened at.
 * @returns `held` when the locked file is the one at the path, `contended` while another descriptor holds the
 *   lock, and `replaced` when the path now names another file or none.
 */
async function lockOpenedFile(file: FileHandle, path: string): Promise<LockAttempt> {
  try {
    await tryLockExclusive(file.fd)
  } catch (error: unknown) {
    // flock(2) reports contention as EAGAIN; some C libraries name it EWOULDBLOCK.
    if (codeOf(error) === 'EAGAIN' || codeOf(error) === 'EWOULDBLOCK') return 'contended'
    throw error
  }
  const locked = await file.stat({ bigint: true })
  const current = await stat(path, { bigint: true }).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  })
  return current !== undefined && current.ino === locked.ino && current.dev === locked.dev ? 'held' : 'replaced'
}

/**
 * One held lock. {@link FileLock.tryAcquire} is the only way to obtain one; the lock is given up by
 * {@link FileLock.release} and by the end of the holding process.
 */
export class FileLock {
  private released = false

  private constructor(private readonly held: Held) {}

  /**
   * Take the lock of a path without waiting. Two acquisitions of one path exclude each other across processes
   * and inside one process.
   * @param path - the lock path; its directory must exist. POSIX creates the file when absent and locks it;
   *   Windows derives a kernel object name from the path and creates no file.
   * @returns the held lock, or `undefined` while another holder has it.
   * @throws a system error when the lock file cannot be opened, locked, or read, or a Win32 call fails.
   */
  static async tryAcquire(path: string): Promise<FileLock | undefined> {
    /* v8 ignore start -- the native Windows suites run this branch; the other platforms run the POSIX peer */
    if (process.platform === 'win32') {
      const handle = await acquireSemaphoreWin32(path)
      return handle === undefined ? undefined : new FileLock({ kind: 'win32', handle, path })
    }
    /* v8 ignore stop */
    for (let pass = 0; pass < LOCK_PATH_PASSES; pass += 1) {
      const file = await open(path, 'w')
      let attempt: LockAttempt
      try {
        attempt = await lockOpenedFile(file, path)
      } catch (error: unknown) {
        await file.close()
        throw error
      }
      if (attempt === 'held') return new FileLock({ kind: 'posix', file })
      await file.close()
      if (attempt === 'contended') return undefined
    }
    return undefined
  }

  /**
   * Give the lock up; repeated calls do nothing. The POSIX lock file stays in place: removing it would let a
   * later acquirer lock a new file while a holder of the removed one is still running.
   */
  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    /* v8 ignore start -- the native Windows suites run this branch; the other platforms run the POSIX peer */
    if (this.held.kind === 'win32') {
      await releaseSemaphoreWin32(this.held.handle, this.held.path)
      return
    }
    /* v8 ignore stop */
    await this.held.file.close()
  }
}
