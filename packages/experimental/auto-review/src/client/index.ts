/**
 * Browser half of Auto mode: the Tool-row mark from the `autoReview`
 * Session projection, the settings section on the bundle's Plugins page, the
 * `auto` mode presentation registered into `ctx.permissionModes`, and the
 * review model content of the Auto confirmation.
 */
import type { Context } from '@deepseek-ai/cordis'
import {
  PermissionIconAutoReviewMedium,
  PermissionIconAutoReviewRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { AutoConfirmation, type AutoConfirmationInjected } from './AutoConfirmation.tsx'
import { createCatalogSource } from './catalog-source.ts'
import { ReviewBadge, type ReviewBadgeInjected } from './ReviewBadge.tsx'
import { createReviewedCallLookup } from './review-model.ts'
import { createReviewModelSource } from './review-model-source.ts'
import { ReviewSettings, type AutoReviewSettings, type ReviewSettingsInjected } from './ReviewSettings.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type AutoReviewLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Auto mode marks, settings, and permission-mode copy. */
    autoReview: AutoReviewLocaleKey
  }
}

/** Bundle package whose Plugins page carries the settings section. */
const PACKAGE = '@deepseek-ai/dsh-experimental-auto-review'
/** Host row id of the plugin, which is also its settings namespace. */
const ROW_ID = 'auto-review'
/** Machine preset id announced to `ctx.permissionModes`. */
const AUTO_PRESET = 'auto'

/**
 * Host events after which the model catalog may list other models or reasoning
 * efforts: the same events the conversation model picker reloads on.
 */
const CATALOG_EVENTS = [
  'llm/adapters-updated', 'llm/models-updated', 'settings/document-updated',
  'credentials/record-updated', 'credentials/reference-updated',
] as const

/** Browser services the mark, settings, and mode registration need. */
export const inject = ['slots', 'locale', 'remote', 'remote.models', 'configForms', 'permissionModes']

/**
 * Register the Auto mode browser contributions.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'auto-review: dictionaries')
  const badge: ReviewBadgeInjected = { reviewedCall: createReviewedCallLookup() }
  const t = ctx.locale.bind(NS)
  ctx.effect(
    () => ctx.permissionModes.register(AUTO_PRESET, () => ({
      label: t('auto.label'),
      badge: t('auto.badge'),
      description: t('auto.description'),
      icons: {
        menu: PermissionIconAutoReviewRegular,
        trigger: PermissionIconAutoReviewMedium,
      },
      confirmation: {
        title: t('auto.confirm.title'),
        description: t('auto.confirm.description'),
        acknowledgeLabel: t('auto.confirm.acknowledge'),
        confirmLabel: t('auto.confirm.enable'),
      },
    })),
    'auto-review: mode presentation',
  )
  ctx.slots.inject('tool.call.annotation', () => ctx.slots.register({
    name: 'tool.call.annotation', id: 'auto-review', locale: NS, inject: () => badge,
  }, ReviewBadge))

  const form = ctx.configForms.get<AutoReviewSettings>(ROW_ID)
  const settings: ReviewSettingsInjected = {
    hooks: { settings: form },
    save: async (value) => {
      try {
        return await form.set('safeCalls', value)
      } catch (_transportFailure) {
        // A rejected write reaches the page as an unsaved field, the same as a refused one.
        return false
      }
    },
  }
  ctx.effect(() => ctx.configForms.whileServed([ROW_ID], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: PACKAGE, locale: NS, inject: () => settings,
  }, ReviewSettings))), 'auto-review: settings section')

  // The Plugins page provides its navigation only while the current Peer may use it.
  const settingsNavigation = createSnapshotStore(false)
  ctx.inject(['pluginNavigation'], (scope: Context) => {
    scope.effect(() => {
      settingsNavigation.set(true)
      return () => { settingsNavigation.set(false) }
    }, 'auto-review: plugin navigation presence')
  })
  const confirmation: AutoConfirmationInjected = {
    hooks: { reviewModel: createReviewModelSource(form, catalog), settingsNavigation },
    openSettings: () => { ctx.get('pluginNavigation')?.openBundle(PACKAGE) },
  }
  ctx.slots.inject('permission.confirmation.content', () => ctx.slots.register({
    name: 'permission.confirmation.content', key: AUTO_PRESET, locale: NS, inject: () => confirmation,
  }, AutoConfirmation))
}
