/**
 * Bubblewrap (`bwrap`) argument builders and stderr diagnostics for running a
 * command under one file-effect {@link SandboxPolicy}.
 *
 * @module @deepseek-ai/dsh-util-bwrap
 */

import { workspaceWritableRoots } from '@deepseek-ai/dsh-sandbox'
import type { RunnerFailureRule, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { temporaryRuntimeMount } from './runtime.ts'

/** The Bubblewrap executable, resolved through `PATH`. */
const BWRAP_PROGRAM = 'bwrap'

/**
 * Case-insensitive stderr substrings produced by a file effect that the
 * profile's read-only binds deny (the `EROFS` text).
 */
export const BWRAP_DENIAL_SIGNATURES: readonly string[] = ['read-only file system']

/**
 * Bubblewrap's fatal diagnostic prefix. The rule has no exit-code gate because
 * Bubblewrap does not reserve an exit status for its own failures.
 */
export const BWRAP_RUNNER_FAILURE_RULES: readonly RunnerFailureRule[] = [{ fatalSignatures: ['bwrap: '] }]

/**
 * Build the Bubblewrap profile arguments for one file-effect policy: a
 * read-only host root, a fresh `/dev`, and `/proc` from a private PID
 * namespace, with the sandbox ending when its parent exits. `workspace-write`
 * adds an ephemeral `/tmp`, a read-only bind for a packaged runtime hidden
 * by it, and writable workspace roots in that order so a workspace inside the
 * runtime directory stays writable.
 * @param policy - file-effect policy to express as Bubblewrap mounts.
 * @returns profile arguments before the trailing `--` separator and command argv.
 * @throws {SandboxInvalidRootError} A `workspace-write` extra root cannot be
 *   inspected, is not a directory, or uses a symlink.
 */
export function bwrapProfileArgs(policy: SandboxPolicy): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    args.push(...temporaryRuntimeMount(process.execPath, import.meta.filename))
    for (const root of workspaceWritableRoots(policy)) args.push('--bind', root, root)
  }
  return args
}

/**
 * Build the Bubblewrap runner invocation for one file-effect policy.
 * @param policy - file-effect policy to express as Bubblewrap mounts.
 * @returns the `bwrap` program and {@link bwrapProfileArgs}, before the
 *   trailing `--` separator and command argv.
 * @throws {SandboxInvalidRootError} A `workspace-write` extra root cannot be
 *   inspected, is not a directory, or uses a symlink.
 */
export function bwrapRunnerArgv(policy: SandboxPolicy): string[] {
  return [BWRAP_PROGRAM, ...bwrapProfileArgs(policy)]
}
