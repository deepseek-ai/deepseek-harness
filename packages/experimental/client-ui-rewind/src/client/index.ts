/** Browser entry: the retract action under each sent message, backed by the `rewind` Remote. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-rewind/remote'
import { mountRewind } from './mount.ts'

export { inject } from './mount.ts'
// Type-only re-exports publish the locale and Remote augmentations through the `/client` entry.
export type {} from './locales.ts'
export type { RetractActionInjected, RetractActionProps } from './RetractAction.tsx'

/**
 * Mount the retract action and its Remote for this plugin's lifetime.
 * @param ctx - Client root.
 * @returns the disposer that withdraws the action, then the Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountRewind(ctx, remote)
}
