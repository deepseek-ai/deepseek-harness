/**
 * The one derivation of the sandbox policy a run in an execution environment carries, from the policy this host
 * resolved for the same call.
 *
 * @module @deepseek-ai/dsh-sandbox/remote-policy
 */

import type { SandboxExecutionPolicy } from './index.ts'

/**
 * The policy to pass as an environment run's `sandbox`, derived from the policy resolved on this host.
 *
 * The mode is the resolved one unchanged: the target machine enforces the same file effects, fencing a run's own writes
 * and refusing a command it cannot confine instead of running it unconfined. The workspace root becomes the root ON THAT MACHINE —
 * the call's directory there, else the machine's default directory — because every path the target compares is a path
 * there; the resolved local root names a directory that may not exist on the other side.
 *
 * Two fields do not travel. `additionalWritableRoots` are this host's directories, granted by a local plugin, and no
 * directory on the target machine corresponds to them, so granting them there would widen the run to paths the caller
 * never named. `sessionId` is a local session identity the target has no state under.
 *
 * No policy is sent when the composition mounts none, and none for `danger-full-access` on a call that names no
 * directory: an absent policy already means the access that mode grants, so the default directory is not looked up.
 *
 * @param policy - the policy resolved for this call, or undefined when the mounted executor advertises no confinement.
 * @param directory - the call's absolute directory on the target machine, when the call names one.
 * @param defaultDirectory - reads the target machine's absolute default directory; called only when a confined mode
 *   needs a root and the call names no directory.
 * @returns the policy to send with the run, or undefined to send none.
 */
export async function remoteSandboxPolicy(
  policy: SandboxExecutionPolicy | undefined,
  directory: string | undefined,
  defaultDirectory: () => Promise<string>,
): Promise<SandboxExecutionPolicy | undefined> {
  if (policy === undefined) return undefined
  if (directory !== undefined) return { mode: policy.mode, workspaceRoot: directory }
  if (policy.mode === 'danger-full-access') return undefined
  return { mode: policy.mode, workspaceRoot: await defaultDirectory() }
}
