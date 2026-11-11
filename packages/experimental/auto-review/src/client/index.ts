/**
 * Browser half of Auto review: the Tool-row mark from the `autoReview`
 * Session projection, the Session panel in the right Sidebar with its header
 * entry, and the settings section on the bundle's Plugins page.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { PermissionIconAutoReviewRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { createCatalogSource } from './catalog-source.ts'
import { ReviewBadge } from './ReviewBadge.tsx'
import { ReviewHeaderButton, type ReviewHeaderInjected } from './ReviewHeaderButton.tsx'
import { ReviewPanel } from './ReviewPanel.tsx'
import { ReviewSettings, type AutoReviewSettings, type ReviewSettingsInjected } from './ReviewSettings.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type AutoReviewLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Auto review marks and tags, Session panel, and settings. */
    autoReview: AutoReviewLocaleKey
  }
}

/** Bundle package whose Plugins page carries the settings section. */
const PACKAGE = '@deepseek-ai/dsh-experimental-auto-review'
/** Host row id of the plugin, which is also its settings namespace. */
const ROW_ID = 'auto-review'
/** Sidebar page kind of the Session panel. */
const TAB_KIND = 'auto-review'

/** Browser services the mark and settings need; the Sidebar panel waits on its own services. */
export const inject = ['slots', 'locale', 'remote', 'remote.session', 'configForms']

/**
 * Register the Auto review browser contributions.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'auto-review: dictionaries')
  ctx.slots.inject('tool.call.annotation', () => ctx.slots.register({
    name: 'tool.call.annotation', id: 'auto-review', locale: NS,
  }, ReviewBadge))

  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
    const t = scope.locale.bind(NS)
    scope.effect(() => scope.sidebarRightTabs.register({
      id: PACKAGE,
      kind: TAB_KIND,
      title: () => t('tab.title'),
      guide: [{
        id: 'auto-review', order: 40, title: () => t('tab.title'), description: () => t('guide.description'),
        icon: PermissionIconAutoReviewRegular,
      }],
    }), 'auto-review: sidebar tab')
    scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: PACKAGE, locale: NS,
    }, ReviewPanel))
    scope.slots.inject('conversation.session.header.utilities', () => scope.slots.register({
      name: 'conversation.session.header.utilities',
      id: 'auto-review',
      // Left of the forge entry (-8) and the schedule entry (-5).
      order: -9,
      locale: NS,
      // The header renders for the foreground Session, the one `openTab` targets.
      inject: (): ReviewHeaderInjected => ({ open: () => { scope.sidebarRight.openTab(TAB_KIND) } }),
    }, ReviewHeaderButton))
  })

  const form = ctx.configForms.get<AutoReviewSettings>(ROW_ID)
  const catalog = createCatalogSource(() => ctx.remote.session.modelCatalog())
  ctx.effect(() => ctx.remote.$on('llm/adapters-updated', () => { catalog.reload() }), 'auto-review: model invalidation')
  ctx.on('connection/reset', () => { catalog.reset() })
  const settings: ReviewSettingsInjected = {
    hooks: { settings: form, catalog },
    save: async ({ field, value }) => {
      try {
        return await form.set(field, value)
      } catch (_transportFailure) {
        // A rejected write reaches the page as an unsaved field, the same as a refused one.
        return false
      }
    },
    retryCatalog: () => { catalog.reload() },
  }
  ctx.effect(() => ctx.configForms.whileServed([ROW_ID], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: PACKAGE, locale: NS, inject: () => settings,
  }, ReviewSettings))), 'auto-review: settings section')
}
