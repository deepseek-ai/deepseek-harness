/** Creation permissions and guards for full-file writes. */
import type { IntClosedRange } from 'type-fest'
import type { FsWriteIntent } from './types.ts'

/** POSIX read, write, and execute bits for the owner, group, and others. */
export type FsCreateMode = IntClosedRange<0o000, 0o777>

/**
 * Check a creation mode before passing it to a filesystem provider.
 * @param value - the requested permission bits.
 * @returns true for integers from 0o000 through 0o777.
 */
export function isFsCreateMode(value: unknown): value is FsCreateMode {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0o000 && value <= 0o777
}

/** Permissions for a new file and the optional guard for a full-file write. */
export interface FsWriteOptions {
  /** POSIX creation mode before the host umask. Replacements preserve the target's rwx bits. */
  readonly createMode: FsCreateMode
  /** Reject an unexpected target or version. Omit to allow unconditional creation or replacement. */
  readonly expected?: FsWriteIntent | undefined
}
