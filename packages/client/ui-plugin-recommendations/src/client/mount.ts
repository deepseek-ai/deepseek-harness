/** Register the official plugin card body and its localized copy over the catalog-text Remote. */
import { createElement, useSyncExternalStore } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-action-cards/client'
import type {} from '@deepseek-ai/dsh-plugin-recommendations/remote'
import { PluginCardBody, type CatalogDetails, type PluginCardServices } from './Card.tsx'
import { de, en, es, fr, ja, pt, ru, zh, type RecommendationKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { pluginRecommendations: RecommendationKey }
}

/** Services the body needs; the shared card plugin provides `actionCards`. */
export const inject = ['slots', 'locale', 'connection', 'remote', 'remote:pluginRecommendations', 'actionCards']

/** Register the copy for the plugin lifetime, and the card body while the Plugins page can open.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  // Catalog text by plugin name for this plugin lifetime: a revisited card renders it before its own lookup returns.
  const connection = ctx.get('connection') as ConnectionHandle
  const catalog = createSnapshotStore<Readonly<Record<string, CatalogDetails>>>({})
  ctx.effect(() => ctx.locale.register('pluginRecommendations', { en, zh, ja, es, fr, de, ru, pt }), 'plugin-recommendations: locale')
  const notice = createSnapshotStore<{ seq: number; key: Parameters<PluginCardServices['reportFailure']>[0] } | null>(null)
  const subscribeNotice = (listener: () => void) => notice.subscribe(listener)
  const readNotice = () => notice.getSnapshot()
  let seq = 0
  function FailureToast({ t }: PropsLocale<'pluginRecommendations'>) {
    const current = useSyncExternalStore(subscribeNotice, readNotice)
    return current === null ? null : createElement(Toast, {
      key: current.seq, text: t(current.key), icon: createElement(IconWarningOutlineRegular), onDone: () => { notice.set(null) },
    })
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'plugin-recommendations.failure', locale: 'pluginRecommendations',
  }, FailureToast))
  // The Plugins page provides its navigation only while the current Peer may use it; without a body the shared frame offers Not now alone.
  ctx.inject(['pluginNavigation'], (scope: Context) => {
    const preview = (packageName: string): void => {
      scope.pluginNavigation.openSection('connectors', `official:${packageName.slice('@deepseek-ai/dsh-'.length)}`)
    }
    const subscribe = (listener: () => void) => scope.slots.subscribe('plugins.section.detail', listener)
    const getPreview = () => scope.slots.entries('plugins.section.detail').some(entry => entry.options.key === 'connectors')
      ? preview : undefined
    // Share one Cordis listener while cards are mounted. Each lookup still belongs to its Session and card.
    const refreshers = new Set<() => void>()
    let unsubscribeReset: () => void
    const services: PluginCardServices = {
      useConnectorPreview: () => useSyncExternalStore(subscribe, getPreview),
      catalog,
      connected: () => connection.state.getSnapshot() === 'connected',
      subscribeReset(listener) {
        refreshers.add(listener)
        if (refreshers.size === 1) {
          unsubscribeReset = scope.on('connection/reset', () => {
            for (const refresh of refreshers) refresh()
          })
        }
        return () => {
          refreshers.delete(listener)
          if (refreshers.size === 0) unsubscribeReset()
        }
      },
      reportFailure: (key) => { notice.set({ seq: ++seq, key }) },
      describe: async (sessionId, cardId) => {
        const result = await scope.remote.pluginRecommendations.describe(sessionId, cardId)
        return result.ok ? result.value : undefined
      },
      openDetails: (packageName) => { scope.pluginNavigation.openBundle(packageName) },
      resolveText: text => scope.locale.resolveText(text),
    }
    scope.effect(() => scope.actionCards.register({
      action: 'enable_official_plugin', locale: 'pluginRecommendations',
      Body: props => createElement(PluginCardBody, { ...props, ...services }),
    }), 'plugin-recommendations: card body')
  })
}
