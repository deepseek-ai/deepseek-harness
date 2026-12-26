/** Gesture-time path and host resolution for Chat-owned file references. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { listedWorkingDirectory, resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory/types'

/**
 * Read the active non-local execution host of one Session from its open binding.
 * @param ctx - Chat plugin context.
 * @param sessionId - Session identity to inspect.
 * @returns Active execution host id and working directory, or `undefined` when local.
 */
export function sessionExecutionHost(ctx: Context, sessionId: SessionId): WorkingDirectoryHost | undefined {
  return (ctx.sessions.binding(sessionId)?.session.projections.faceOf('workingDirectoryHost').getSnapshot() as WorkingDirectoryHost | null | undefined) ?? undefined
}

/**
 * Bind path resolution to the originating Session without capturing its current directory.
 * @param ctx - Chat plugin context.
 * @param sessionId - Original Session identity.
 * @returns Resolver that reads the Session's active execution or local working directory at each call.
 */
export function sessionFilePath(ctx: Context, sessionId: SessionId): (path: string) => string {
  return (path) => {
    const host = sessionExecutionHost(ctx, sessionId)
    const cwd = host?.cwd ?? listedWorkingDirectory(ctx.sessions.list.getSnapshot(), sessionId)
    return resolveWorkspacePath(cwd, path)
  }
}
