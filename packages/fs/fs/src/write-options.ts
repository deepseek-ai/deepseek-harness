/** Creation modes supported by the filesystem providers and the SSH write protocol. */
import type { FsWriteIntent } from './types.ts'

/** POSIX modes callers can request before the writing host applies its umask. */
export const FS_CREATE_MODES = [0o600, 0o644] as const

/** Permissions for a new file and the optional guard for a full-file write. */
export interface FsWriteOptions {
  /** POSIX creation mode before the host umask. Replacements preserve the target's rwx bits. */
  readonly createMode: typeof FS_CREATE_MODES[number]
  /** Reject an unexpected target or version. Omit to allow unconditional creation or replacement. */
  readonly expected?: FsWriteIntent | undefined
}
