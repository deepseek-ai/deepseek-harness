/** Remote contribution, dictionaries and the IM bundle's bot page, mounted and withdrawn together. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-experimental-client-ui-im-connector/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { BotsPage, type BotsPageInjected } from './BotsPage.tsx'
import { ImBotsModel, type DispatchChoiceReaders } from './model.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'

/**
 * Services the plugin needs before it mounts its Remote. `remote.imConnector` is absent here: mounting the generated
 * contribution is what provides it.
 */
export const inject = ['remote', 'slots', 'locale']

/** Services the page needs once the Remote is mounted; the preset roster and model catalog fill the dispatcher choices. */
export const PAGE_INJECT = ['remote.imConnector', 'remote.agentPresets', 'remote.session', 'slots', 'locale']

/** Package name of the IM bundle whose plugin page shows the bots. */
export const IM_BUNDLE = '@deepseek-ai/dsh-experimental-im-bundle'

function choiceReaders(ctx: Context): DispatchChoiceReaders {
  return {
    presets: async () => {
      const result = await ctx.remote.agentPresets.list()
      if (!result.ok) return undefined
      return result.value.presets.filter(row => row.broken === undefined).map(row => ({ id: row.id, name: row.name ?? row.id }))
    },
    providers: async () => {
      const result = await ctx.remote.session.modelCatalog()
      if (!result.ok) return undefined
      return result.value.groups.map(group => ({
        id: group.id, name: group.name, models: group.models.map(model => ({ id: model.id, name: model.name })),
      }))
    },
  }
}

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }))
  const model = new ImBotsModel(ctx.remote.imConnector, choiceReaders(ctx))
  ctx.effect(() => () => { model.dispose() }, 'im-connector-ui: bot model')
  ctx.on('connection/reset', () => { void model.refresh() })
  const face: BotsPageInjected = { hooks: { imBots: model.store }, model }
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: IM_BUNDLE, locale: NS, inject: () => face,
  }, BotsPage))
}

/**
 * Mount the `imConnector` Remote, then the bot page; withdraw the page before the Remote.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated `imConnector` Remote definitions.
 * @returns disposer that removes both contributions.
 */
export async function mountImConnector(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(PAGE_INJECT, registerUi)
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
