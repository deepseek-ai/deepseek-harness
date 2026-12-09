/** What the plugin remembers about the composer preset notice: its dismissal and the Sessions it stepped aside in. */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/**
 * Create the record of the composer preset notice's dismissal.
 * @returns a plugin-owned preference kept in this browser's localStorage: false until the notice is dismissed, true
 * from then on in every Session; unavailable storage only disables persistence.
 */
export function createComposerNoticeStore(): SnapshotStore<boolean> {
  return createSnapshotStore(false, { persist: { name: 'dsh.agent-preset.composer-notice-dismissed' } })
}

/**
 * Create the list of Sessions whose notice stepped aside for the composer's editor.
 * @returns a plugin-owned list held in memory, so a page reload shows the notice in those Sessions again.
 */
export function createComposerNoticeYieldStore(): SnapshotStore<readonly SessionId[]> {
  return createSnapshotStore<readonly SessionId[]>([])
}
