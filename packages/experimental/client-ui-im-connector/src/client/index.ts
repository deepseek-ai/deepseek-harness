/** Browser entry of the IM bots page, its sidebar entry and its summary on the IM bundle's Plugins page. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-experimental-client-ui-im-connector/remote'
import { mountImConnector } from './mount.ts'

export { inject } from './mount.ts'
export type { ImConnectorKey } from './locales.ts'
export type { BotsActions, BotsPageInjected, ProvisionNotice } from './actions.ts'
export type { BotsPageProps } from './BotsPage.tsx'
export type { BotToast, BotsToastInjected, BotsToastProps } from './BotsToast.tsx'
export type { BundleSummaryInjected, BundleSummaryProps } from './BundleSummary.tsx'
export type { DispatchChoices, ImBotsState, ProvisionRun } from './model.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { imConnector: import('./locales.ts').ImConnectorKey }
}

/**
 * Mount the IM bots surfaces and their Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer joining surface and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> { return await mountImConnector(ctx, remote) }
