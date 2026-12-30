/**
 * Excludes competing writers at a Session artifact path, including during legacy import. The kernel
 * releases the lock on close or process death. Never expire a stalled writer or unlink a live POSIX lock
 * file.
 * @see [Cross-process Session write lease](../../../../.agents/notes/implemented/feature/2026-08-31-cross-process-session-write-lease.md)
 * @module @deepseek-ai/dsh-session-persistence-sqlite/lease
 */
// JSONL retains a separate copy so the two backends need no shared helper exports.
/* jscpd:ignore-start */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { FileLock } from '@deepseek-ai/dsh-file-lock'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** Base name of the kernel lock file inside a session's directory. */
export const LEASE_FILENAME = 'session.lock'

/**
 * One held write lock. Constructed only by {@link SessionWriteLease.acquire};
 * `release` gives the kernel lock up.
 */
export class SessionWriteLease {
  private constructor(private readonly lock: FileLock) {}

  /**
   * Acquire the session directory's kernel write lock.
   * @param dir - the session's artifact directory (created if absent).
   * @param id - the session the lock guards, for error identities.
   * @returns the held lock.
   * @throws {SessionAlreadyOwnedError} while another holder keeps the lock.
   */
  static async acquire(dir: string, id: SessionId): Promise<SessionWriteLease> {
    // Owner-only like materializePosix's directories: the lock may create the
    // session directory first, and both creators must agree on the mode.
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const lock = await FileLock.tryAcquire(join(dir, LEASE_FILENAME))
    if (lock === undefined) throw new SessionAlreadyOwnedError(id)
    return new SessionWriteLease(lock)
  }

  /**
   * Release the kernel lock. The POSIX lock file is never removed: every
   * acquired lock belongs to a materialized or materializing session, and
   * keeping the file preserves the stable inode later lockers verify against.
   * Idempotent.
   */
  async release(): Promise<void> {
    await this.lock.release()
  }
}
/* jscpd:ignore-end */
