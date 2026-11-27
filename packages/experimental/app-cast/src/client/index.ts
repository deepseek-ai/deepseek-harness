/** Application casting Client entry. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-app-cast/remote'
import { mountAppCast } from './mount.ts'
export { inject } from './mount.ts'

/** Mount Session-owned application previews in floating panels above the application.
 * @param ctx Client plugin scope. @returns Disposer waiting for capture cleanup.
 */
export function apply(ctx: Context): Promise<() => Promise<void>> { return mountAppCast(ctx, remote) }
