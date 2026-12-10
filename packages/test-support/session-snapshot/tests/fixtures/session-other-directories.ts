/** Loader fixture that makes a Session follow a saved environment with other directories before its first request. */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'

/** Loader identity for the other-directories scene. */
export const name = 'session-other-directories'
/** The services that record the saved environment a Session follows and that store the environment. */
export const inject = ['workingDirectory', 'workspaceRegistry']

/**
 * A system directory that exists under its own physical path on macOS and Linux, so the recorded text needs
 * no token. The scenario never writes there.
 */
const SHARED = '/usr/share'

/**
 * Store an environment with one usable other directory and one inside the main folder, and record it for the
 * Session.
 * @param ctx - fixture context observing Agent creation.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/created', async ({ agent }) => {
    const main = process.cwd()
    const { defaultEnvironmentId } = await ctx.workspaceRegistry.create(main)
    const environment = await ctx.workspaceRegistry.environments.setResources(
      defaultEnvironmentId, [main, SHARED, join(main, 'inside')].map(path => ({ kind: 'dir', path })),
    )
    ctx.workingDirectory.setEnvironment(agent.session, { id: environment.id })
    return undefined
  })
}
