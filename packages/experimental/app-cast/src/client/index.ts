/** Application casting Client entry. */
import type { Context } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import { DEFAULT_RECONNECT_DELAY_MS } from '../defaults.ts'
import type { AppCastClientConfig } from '../types.ts'
import remote from '@deepseek-ai/dsh-app-cast/remote'
import { mountAppCast } from './mount.ts'
export { inject } from './mount.ts'

/** Mount Session-owned application previews in floating panels above the application.
 * @param ctx Client plugin scope. @param config Host-synced subscription timing.
 * @returns Disposer waiting for capture cleanup.
 */
export function apply(ctx: Context, config: SyncedConfig<AppCastClientConfig>): Promise<() => Promise<void>> {
  return mountAppCast(ctx, remote, () => config.reconnectDelayMs.get() ?? DEFAULT_RECONNECT_DELAY_MS)
}
