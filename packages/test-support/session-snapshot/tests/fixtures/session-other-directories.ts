/** Loader fixture that makes a workspace with other directories account a Session before its first request. */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-workspace'

/** Loader identity for the other-directories scene. */
export const name = 'session-other-directories'
/** The service that stores the workspace and its saved environment. */
export const inject = ['workspaceRegistry']

/**
 * A system directory that exists under its own physical path on macOS and Linux, so the recorded text needs
 * no token. The scenario never writes there.
 */
const SHARED = '/usr/share'

/**
 * Store a workspace whose environment has one usable other directory and one inside the main folder, and
 * make it account the Session, which then follows that environment from its first turn on.
 * @param ctx - fixture context observing Agent creation.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/created', async ({ agent }) => {
    const main = process.cwd()
    const workspace = await ctx.workspaceRegistry.create(main)
    await ctx.workspaceRegistry.environments.setResources(
      workspace.defaultEnvironmentId, [main, SHARED, join(main, 'inside')].map(path => ({ kind: 'dir', path })),
    )
    await workspace.attachSession(agent.session.id)
    return undefined
  })
}
