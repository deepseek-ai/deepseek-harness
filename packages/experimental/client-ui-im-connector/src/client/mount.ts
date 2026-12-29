/**
 * Remote contribution, dictionaries and the IM bots surfaces, mounted and withdrawn together: the sidebar entry and
 * its `main` page, the outcome notices in `shell.overlay`, and the summary on the IM bundle's Plugins page.
 */
import type { Context, FiberState } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-im-connector/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { botsActions, type BotsPageInjected } from './actions.ts'
import { BotsIcon } from './BotsIcon.tsx'
import { BotsPage } from './BotsPage.tsx'
import { BotsToast, createBotToastSource, type BotsToastInjected } from './BotsToast.tsx'
import { BundleSummary, type BundleSummaryInjected } from './BundleSummary.tsx'
import { ImBotsModel, type DispatchChoiceReaders, type ImBotsStreamOpener } from './model.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

/**
 * Services the plugin needs before it mounts its Remote. `remote:imConnector` is absent here: mounting the generated
 * contribution is what provides it.
 */
export const inject = ['remote', 'slots', 'locale']

/** Services the surfaces need once the Remote is mounted; the preset roster and model catalog fill the dispatcher choices. */
export const PAGE_INJECT = ['remote:imConnector', 'remote:agentPresets', 'remote:models', 'slots', 'locale', 'layout']

/** Package name of the IM bundle whose Plugins page shows the summary. */
export const IM_BUNDLE = '@deepseek-ai/dsh-im-bundle'

/** Identity shared by the sidebar entry and its `main` page. */
export const PANEL_ID = 'im-bots' as MainPanelId

function choiceReaders(ctx: Context): DispatchChoiceReaders {
  return {
    presets: async () => {
      const result = await ctx.remote.agentPresets.list()
      if (!result.ok) return undefined
      return result.value.presets.filter(row => row.broken === undefined).map(row => ({ id: row.id, name: row.name ?? row.id }))
    },
    providers: async () => {
      const result = await ctx.remote.models.catalog()
      if (!result.ok) return undefined
      return result.value.groups.map(group => ({
        id: group.id, name: group.name, models: group.models.map(model => ({ id: model.id, name: model.name })),
      }))
    },
  }
}

function streamOpener(ctx: Context): ImBotsStreamOpener {
  return (open, carrierFailed) => ctx.remote.$stream({
    name: 'IM bots', open, ended: () => new Error('IM bots stream ended'), carrierFailed,
  })
}

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'im-connector-ui: dictionaries')
  const t = ctx.locale.bind(NS)
  const model = new ImBotsModel(ctx.remote.imConnector, choiceReaders(ctx), streamOpener(ctx))
  ctx.effect(() => () => { model.dispose() }, 'im-connector-ui: bot model')
  const toasts = createBotToastSource()
  const page: BotsPageInjected = { hooks: { imBots: model.store }, ...botsActions(model, toasts) }
  const toast: BotsToastInjected = { hooks: { toast: toasts.store }, dismiss: toasts.dismiss }
  const summary: BundleSummaryInjected = {
    hooks: { imBots: model.store }, watch: page.watch, openPage: () => { ctx.layout.selectPanel(PANEL_ID) },
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'im-connector.toast', locale: NS, inject: () => toast,
  }, BotsToast))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: () => page,
  }, BotsPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 20, locale: NS, label: () => t('panel'),
  }, BotsIcon))
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: IM_BUNDLE, locale: NS, inject: () => summary,
  }, BundleSummary))
}

/**
 * Mount the `imConnector` Remote, then the IM bots surfaces; withdraw the surfaces before the Remote.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated `imConnector` Remote definitions.
 * @returns disposer that removes both contributions.
 */
export async function mountImConnector(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(PAGE_INJECT, registerUi)
  const settled = await ui.settle()
  if (settled.state === FIBER_FAILED) { await ui.dispose(); await unmountRemote(); throw settled.reason }
  return async () => { await ui.dispose(); await unmountRemote() }
}
