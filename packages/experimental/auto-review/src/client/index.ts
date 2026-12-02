/**
 * Browser half of Auto mode: the Tool-row mark from the `autoReview`
 * Session projection and the settings section on the bundle's Plugins page.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { createCatalogSource } from './catalog-source.ts'
import { ReviewBadge } from './ReviewBadge.tsx'
import { createConfirmationSettingSource, createReviewModelSource } from './review-model-source.ts'
import { ReviewSettings, type AutoReviewSettings, type ReviewSettingsInjected } from './ReviewSettings.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type AutoReviewLocaleKey } from './locales.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Opens Auto permission mode settings on the Plugins page while navigation is available. */
    autoPermissionSettings: {
      open(): void
      /** Review model display name; null follows the Session's model, and undefined while the settings are unknown. */
      reviewModel: HostObservable<string | null | undefined>
      /**
       * Whether switching to Auto skips the confirmation, and whether this client may change that setting;
       * undefined while the settings are unknown.
       */
      confirmationSetting: HostObservable<{ readonly skipped: boolean; readonly writable: boolean } | undefined>
      /** Turn on the plugin page's setting that skips the confirmation; a refused or failed save leaves it off. */
      skipConfirmation(): void
    }
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Auto mode marks and settings. */
    autoReview: AutoReviewLocaleKey
  }
}

/** Bundle package whose Plugins page carries the settings section. */
const PACKAGE = '@deepseek-ai/dsh-experimental-auto-review'
/** Host row id of the plugin, which is also its settings namespace. */
const ROW_ID = 'auto-review'

/**
 * Host events after which the model catalog may list other models or reasoning
 * efforts: the same events the conversation model picker reloads on.
 */
const CATALOG_EVENTS = [
  'llm/adapters-updated', 'llm/models-updated', 'settings/document-updated',
  'credentials/record-updated', 'credentials/reference-updated',
] as const

/** Browser services the mark and settings need. */
export const inject = ['slots', 'locale', 'remote', 'remote.session', 'configForms']

/**
 * Register the Auto mode browser contributions.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'auto-review: dictionaries')
  ctx.slots.inject('tool.call.annotation', () => ctx.slots.register({
    name: 'tool.call.annotation', id: 'auto-review', locale: NS,
  }, ReviewBadge))

  const form = ctx.configForms.get<AutoReviewSettings>(ROW_ID)
  const catalog = createCatalogSource(() => ctx.remote.session.modelCatalog())
  for (const event of CATALOG_EVENTS) {
    ctx.effect(() => ctx.remote.$on(event, () => { catalog.reload() }), `auto-review: model invalidation on ${event}`)
  }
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
  const reviewModel = createReviewModelSource(form, catalog)
  const confirmationSetting = createConfirmationSettingSource(form)
  ctx.inject(['pluginNavigation'], (scope: Context) => {
    const dispose = scope.reflect.provide('autoPermissionSettings', {
      open: () => { scope.pluginNavigation.openBundle(PACKAGE) },
      reviewModel,
      confirmationSetting,
      skipConfirmation: () => { void settings.save({ field: 'skipConfirmation', value: true }) },
    })
    scope.effect(() => () => { void dispose() }, 'auto-review: settings navigation')
  })
}
