/** Bind the source-owned Computer Use browser UI to its generated Remote contribution. */
import type { Context } from '@deepseek-ai/cordis'
import cuaRemote from '@deepseek-ai/dsh-cua/remote'
import { registerCuaActionRows } from './actions/register.ts'
import { mountCuaPermissions } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the Computer Use action rows and the optional permission controls.
 * @param ctx Browser plugin context.
 * @returns Cleanup of the permission UI and Remote contribution.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  registerCuaActionRows(ctx)
  return mountCuaPermissions(ctx, cuaRemote)
}
