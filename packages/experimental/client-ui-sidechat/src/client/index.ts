/** Browser plugin: `/side` forks the conversation at its latest event into the right Sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-sidechat/remote'
import { mountSidechat } from './mount.ts'

export { inject } from './mount.ts'
export type { SidechatMenuTarget } from './section.tsx'
// Type-only re-exports publish the slot, resource, context-menu target and locale augmentations through `/client`.
export type {} from './locales.ts'
export type {} from './resource.ts'
export type {} from '../types.ts'
export type {} from './views.tsx'

/**
 * Mount the `sidechat` Remote and the side conversation UI for this plugin's lifetime.
 * @param ctx - Client root.
 * @returns the disposer that withdraws the UI, then the Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountSidechat(ctx, remote)
}
