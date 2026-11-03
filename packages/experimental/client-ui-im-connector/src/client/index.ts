/** Browser entry of the IM bot page on the IM bundle's plugin page. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-experimental-client-ui-im-connector/remote'
import { mountImConnector } from './mount.ts'

export { inject } from './mount.ts'
export type { ImConnectorKey } from './locales.ts'
export type { BotsPageInjected, BotsPageProps } from './BotsPage.tsx'
export type { DispatchChoices, ImBotsState } from './model.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { imConnector: import('./locales.ts').ImConnectorKey }
}

/**
 * Mount the bot page and its Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer joining page and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> { return await mountImConnector(ctx, remote) }
