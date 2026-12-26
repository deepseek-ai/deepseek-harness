/** Client face of the synced configuration types package; `@deepseek-ai/dsh-client-modules` provides the runtime. */
import type { Context } from '@deepseek-ai/cordis'
import type { SyncedConfigService } from '../types.ts'

export type * from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Read-only lookup of other packages' synced Config, provided by the client-modules plugin face. */
    config: SyncedConfigService
  }
}

/**
 * Register nothing in the browser.
 * @param _ctx - optional Cordis context; unused because `dsh-client-modules` provides `ctx.config`.
 */
export function apply(_ctx?: Context): void {}
