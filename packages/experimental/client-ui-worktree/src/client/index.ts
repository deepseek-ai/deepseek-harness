/**
 * Browser entry of the worktree surfaces: the New Session option that starts a Session in a worktree, the creation
 * and restoration card, the archive cleanup switch and notices, and their Remote.
 */

import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-worktree/remote'
import { mountWorktreeUi } from './mount.ts'

export { inject } from './mount.ts'
export type { WorktreeUiKey } from './locales.ts'
export type { WorktreeProgressInjected, WorktreeProgressProps } from './WorktreeProgress.tsx'
export type { WorktreeToggleInjected, WorktreeToggleProps } from './WorktreeToggle.tsx'

/**
 * Mount the worktree Remote and its UI.
 * @param ctx - browser plugin context.
 * @returns the disposer that withdraws the UI, then the Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountWorktreeUi(ctx, remote)
}
