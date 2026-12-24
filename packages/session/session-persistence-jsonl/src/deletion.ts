/**
 * Deletion reservations for JSONL session directories. A reservation holds
 * the in-process write claim and, for a stored session, the kernel write
 * lock. Deletion first renames the session directory to a sibling residue
 * name, which removes the session from every lookup in one step, then
 * releases the lock and claim and removes the residue recursively. A crash
 * after the rename leaves only residue, which the next listing of the
 * project directory removes.
 * @module @deepseek-ai/dsh-session-persistence-jsonl/deletion
 */

import { randomBytes } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionDeletionReservation } from '@deepseek-ai/dsh-session-persistence'
import type { SessionWriteLease } from './lease.ts'

/**
 * Infix of a renamed session directory awaiting removal. `encodeSegment`
 * writes `~` only before four uppercase hexadecimal digits, so no encoded
 * session id contains this infix.
 */
export const DELETION_RESIDUE_INFIX = '~deleting-'

/**
 * Whether a directory entry name is deletion residue rather than a session directory.
 * @param name - one directory entry name inside a project directory.
 * @returns true for a renamed directory awaiting removal.
 */
export function isDeletionResidue(name: string): boolean {
  return name.includes(DELETION_RESIDUE_INFIX)
}

/** Backend bookkeeping one reservation updates when it ends. */
export interface JsonlDeletionOwner {
  /**
   * Drop the in-process write claim and release the held kernel lock.
   * @param id - the reserved session.
   * @param lease - the held kernel lock, absent for a session with no directory.
   */
  endReservation(id: SessionId, lease: SessionWriteLease | undefined): Promise<void>
  /**
   * Forget every cached read of a deleted session directory and report the
   * deletion through `session-persistence/flush`.
   * @param id - the deleted session.
   * @param dir - the session directory before its rename.
   */
  forgetDeleted(id: SessionId, dir: string): void
  /**
   * Report residue that a failed removal left for a later listing.
   * @param path - the residue directory.
   * @param error - the removal failure.
   */
  reportResidue(path: string, error: unknown): void
}

/** {@link SessionDeletionReservation} over one JSONL session directory. */
export class JsonlSessionDeletionReservation implements SessionDeletionReservation {
  private state: 'held' | 'released' | 'deleted' = 'held'
  /** The in-flight deletion; `release` waits for it so the lock outlives the rename. */
  private deleting: Promise<void> | undefined

  /**
   * @param owner - backend bookkeeping updated when the reservation ends.
   * @param id - the reserved session.
   * @param dir - the session directory, absent when the session has no stored history.
   * @param lease - the held kernel lock for `dir`.
   */
  constructor(
    private readonly owner: JsonlDeletionOwner,
    private readonly id: SessionId,
    private readonly dir: string | undefined,
    private readonly lease: SessionWriteLease | undefined,
  ) {}

  /**
   * Rename the session directory to residue, end the reservation, and remove the residue.
   * @returns resolution after the rename and the reservation's release.
   */
  delete(): Promise<void> {
    if (this.state !== 'held') {
      return Promise.reject(/* plain-error: Reusing an ended reservation is a caller defect. */ new Error(
        `session "${this.id}": the deletion reservation is already ${this.state}`,
      ))
    }
    this.deleting ??= this.removeHistory()
    return this.deleting
  }

  private async removeHistory(): Promise<void> {
    const dir = this.dir
    if (dir === undefined) {
      this.state = 'deleted'
      await this.owner.endReservation(this.id, this.lease)
      return
    }
    const residue = `${dir}${DELETION_RESIDUE_INFIX}${randomBytes(6).toString('hex')}`
    // A failed rename leaves the session intact and the reservation held, so the caller releases it.
    await rename(dir, residue)
    this.state = 'deleted'
    this.owner.forgetDeleted(this.id, dir)
    await this.owner.endReservation(this.id, this.lease)
    try {
      await rm(residue, { recursive: true, force: true })
    } catch (error: unknown) {
      // The session is already gone from every lookup; a later listing removes the residue.
      this.owner.reportResidue(residue, error)
    }
  }

  /**
   * Release the reservation without touching the session directory. A
   * deletion already in flight finishes first, so its lock covers the rename.
   * @returns resolution once the claim and lock are released.
   */
  async release(): Promise<void> {
    if (this.deleting !== undefined) {
      try {
        await this.deleting
      } catch (error: unknown) {
        // The failed deletion left the reservation held; release it below.
        void error
      }
    }
    if (this.state !== 'held') return
    this.state = 'released'
    await this.owner.endReservation(this.id, this.lease)
  }

  /**
   * Release the reservation; see {@link release}.
   * @returns resolution once released.
   */
  [Symbol.asyncDispose](): Promise<void> {
    return this.release()
  }
}
