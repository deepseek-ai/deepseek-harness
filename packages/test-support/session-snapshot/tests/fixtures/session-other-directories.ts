/** Loader fixture recording the other directories of a Session before its first request. */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Loader identity for the other-directories scene. */
export const name = 'session-other-directories'
/** The service that records the saved environment a Session follows. */
export const inject = ['workingDirectory']

/**
 * A system directory that exists under its own physical path on macOS and Linux, so the recorded text needs
 * no token. The scenario never writes there.
 */
const SHARED = '/usr/share'

/**
 * Record an environment with one usable other directory, one inside the main folder, and one that is missing.
 * @param ctx - fixture context observing Agent creation.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/created', ({ agent }) => {
    ctx.workingDirectory.setEnvironment(agent.session, {
      id: 'env-snapshot',
      additionalRoots: [SHARED, join(process.cwd(), 'inside'), '/dsh-snapshot-missing-directory'],
    })
    return undefined
  })
}
