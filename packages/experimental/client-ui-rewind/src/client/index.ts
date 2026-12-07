/** Browser entry: the retract action under each sent message, backed by the `rewind` Remote. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-rewind/remote'
import { mountRewind } from './mount.ts'

export { inject } from './mount.ts'
// Type-only re-exports publish the locale, Session reference, and Remote augmentations through `/client`.
export type {} from './locales.ts'
export type {} from './mount.ts'

/**
 * Mount the retract action and its Remote for this plugin's lifetime.
 * @param ctx - Client root.
 */
export async function apply(ctx: Context): Promise<void> {
  await mountRewind(ctx, remote)
}
