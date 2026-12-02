/**
 * Handles bare /permission and shares the composer's catalog and full-access confirmation. Submit through
 * the Host command and treat the Session projection as confirmation. Settings changes the default for
 * future Sessions only.
 * @see [The picker](../../README.md#the-picker)
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { PermissionCatalog, PermissionSelection } from '@deepseek-ai/dsh-permission-presets/client'
// Direct dependency: catalog settlements are fenced by the actual connection
// generation rather than by a parallel domain counter.
import type {} from '@deepseek-ai/dsh-client-connection/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the settings slot types (this package registers a General row).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the ctx.remote merge and the forwarded-event key face
// (the settings invalidation rides the allowlist) into this program.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { CommandUiContract, SelectOption } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { ClientSessionContext } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { HostObservable, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PermissionCatalogDirectory } from './catalog.ts'
import { PermissionSelect } from './PermissionSelect.tsx'
import type { PermissionSelectInjected } from './PermissionSelect.tsx'
import { PermissionRow } from './PermissionRow.tsx'
import type { PermissionRowInjected } from './PermissionRow.tsx'
import {
  accessEn, accessJa, accessEs, accessFr, accessDe, accessRu, accessPt, accessZh, en, ja, es, fr, de, ru, pt, PERMISSION_ACCESS_NS, zh,
} from './locales.ts'
import {
  AUTO_REVIEW_PRESET, confirmationFor, displayPermissionPreset, reminderOf, type AutoConfirmationOptions,
} from './presentation.ts'
import { PermissionPresetSettingsController } from './settings-store.ts'

export type { PermissionRowInjected, PermissionRowProps } from './PermissionRow.tsx'
export type { PermissionCatalogState } from './catalog.ts'
export type { PermissionSelectInjected, PermissionSelectProps } from './PermissionSelect.tsx'
export type {
  PermissionDefaultOption, PermissionSettingsState,
} from './settings-store.ts'

/** Required services (cordis fiber inject). */
export const inject = [
  'commandUi', 'connection', 'sessions', 'slots', 'locale', 'remote',
  'remote:permissionPresets', 'remote:settings',
  'configForms', 'settingsSchema',
]

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional navigation contributed by the Auto mode browser plugin while its settings page is reachable. */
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
    /** Current-session permission picker and confirmation copy. */
    'permission.access': keyof typeof accessEn
  }
}

/** Read one session's current permissions projection value (undefined = capability absent). */
function selectionOf(session: SessionFace | undefined): PermissionSelection | undefined {
  return session?.projections.faceOf('permissions').getSnapshot() as PermissionSelection | undefined
}

/** Join the process catalog with one Session's current value. */
function optionsOf(
  catalog: PermissionCatalog,
  currentValue: string,
  t: TranslateNS<typeof PERMISSION_ACCESS_NS>,
  auto: AutoConfirmationOptions,
): SelectOption[] {
  return catalog.options
    .map((option) => {
      // The active preset needs no risk gate: picking it changes nothing.
      const confirmation = option.value === currentValue ? undefined : confirmationFor(option.value, key => t(key), auto)
      return {
        id: option.value,
        label: option.value === AUTO_REVIEW_PRESET
          ? t('auto.label')
          : displayPermissionPreset(option.value, option.name, t),
        ...(option.value === AUTO_REVIEW_PRESET ? { badge: t('auto.badge') } : {}),
        ...(option.value === AUTO_REVIEW_PRESET
          ? { detail: t('auto.description') }
          : option.description !== undefined ? { detail: option.description } : {}),
        ...(option.value === currentValue ? { active: true } : {}),
        ...(confirmation === undefined ? {} : { confirmation }),
      }
    })
}

/**
 * Client plugin body: register the /permission popup picker over the
 * permissions projection.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const command = ctx.commandUi
  const sessions = ctx.sessions
  const accessDictionaries = {
    zh: accessZh,
    en: accessEn,
    ja: accessJa,
    es: accessEs,
    fr: accessFr,
    de: accessDe,
    ru: accessRu,
    pt: accessPt,
  }
  ctx.effect(
    () => ctx.locale.register(PERMISSION_ACCESS_NS, accessDictionaries),
    'ui-permission: current-session dictionaries',
  )
  const t = ctx.locale.bind(PERMISSION_ACCESS_NS)
  /** The Auto mode settings service while its plugin provides it. */
  const autoSettings = createSnapshotStore<ClientContext['autoPermissionSettings'] | undefined>(undefined)
  ctx.inject(['autoPermissionSettings'], (scope: ClientContext) => {
    scope.effect(() => {
      autoSettings.set(scope.autoPermissionSettings)
      return () => { autoSettings.set(undefined) }
    }, 'ui-permission: auto settings navigation presence')
  })
  const autoSettingsAvailable: HostObservable<boolean> = {
    getSnapshot: () => autoSettings.getSnapshot() !== undefined,
    subscribe: listener => autoSettings.subscribe(listener),
  }
  /** Observe one source of whichever Auto settings service is current; undefined while none is. */
  const followAutoSettings = <T>(
    pick: (service: ClientContext['autoPermissionSettings']) => HostObservable<T>,
  ): HostObservable<T | undefined> => ({
    getSnapshot: () => {
      const service = autoSettings.getSnapshot()
      return service === undefined ? undefined : pick(service).getSnapshot()
    },
    subscribe: (listener) => {
      const attach = (): (() => void) | undefined => {
        const service = autoSettings.getSnapshot()
        return service === undefined ? undefined : pick(service).subscribe(listener)
      }
      let detach = attach()
      const off = autoSettings.subscribe(() => {
        detach?.()
        detach = attach()
        listener()
      })
      return () => { off(); detach?.() }
    },
  })
  const reviewModel = followAutoSettings(service => service.reviewModel)
  const autoConfirmationSetting = followAutoSettings(service => service.confirmationSetting)
  const openAutoSettings = (): void => { autoSettings.getSnapshot()?.open() }
  const skipAutoConfirmation = (): void => { autoSettings.getSnapshot()?.skipConfirmation() }
  const sessionFor = (session: ClientSessionContext): SessionFace | undefined =>
    sessions.binding(session.sessionId)?.session
  const submit = async (sessionId: SessionId, preset: string): Promise<boolean> => {
    const live = sessions.binding(sessionId)?.session
    if (live === undefined) throw new Error('this session is not materialized yet')
    const result = await live.command(`/permission ${preset}`)
    if (!result.ok) {
      throw new Error(`permission switch failed: ${result.error.code}: ${result.error.message}`)
    }
    if (!result.value.matched) throw new Error('the host offers no /permission command')
    return true
  }

  const catalog = new PermissionCatalogDirectory(ctx)
  ctx.effect(() => () => { catalog.dispose() }, 'ui-permission: process catalog directory')
  ctx.effect(
    // Only an invalidation makes displayed options stale; publishing the result
    // of a read a displayed picker waits for must leave it open with its failure
    // and retry state intact.
    () => catalog.invalidations.subscribe(() => { command.dismiss('permission') }),
    'ui-permission: dismiss stale slash choices',
  )

  ctx.effect(() => ctx.locale.register('settings.permission', { zh, en, ja, es, fr, de, ru, pt }), 'ui-permission: settings row dictionaries')

  // The shared ConfigForm mirror updates after document commits and reconnects.
  const describe = ctx.configForms.describe()
  const controller = new PermissionPresetSettingsController(describe, ctx, catalog)
  const load = (): Promise<void> => controller.load()
  const select = (preset: string): Promise<void> => controller.select(preset)
  const injected = (): PermissionRowInjected => ({
    hooks: { permission: controller.store },
    load,
    select,
  })

  ctx.effect(() => () => { controller.dispose() }, 'ui-permission: settings row directory')

  ctx.slots.inject('settings.general.group.display.item', () => ctx.slots.register({
    name: 'settings.general.group.display.item',
    id: 'permission',
    order: 0,
    locale: 'settings.permission',
    inject: injected,
  }, PermissionRow))

  ctx.slots.inject('conversation.input.permission', () => ctx.slots.register({
    name: 'conversation.input.permission',
    locale: PERMISSION_ACCESS_NS,
    inject: (sessionId: SessionId): PermissionSelectInjected => ({
      hooks: { permissionCatalog: catalog.store, autoSettingsAvailable, reviewModel, autoConfirmationSetting },
      skipAutoConfirmation,
      openAutoSettings,
      select: preset => submit(sessionId, preset),
    }),
  }, PermissionSelect))

  ctx.effect(() => command.decorate({
    name: 'permission',
    // The Session's current value alone decides availability. A missing catalog
    // surfaces through `options()`, which keeps the picker's own retry entry
    // reachable after a failed read instead of hiding the command.
    available: session => selectionOf(sessionFor(session)) !== undefined,
    ui: {
      kind: 'popupSelect',
      options: async (session) => {
        const selection = selectionOf(sessionFor(session))
        if (selection === undefined) throw new Error('permission presets are not available on this host')
        const [presets] = await Promise.all([
          catalog.load(),
          autoSettings.getSnapshot() === undefined ? undefined : describe.ensure(),
        ])
        // Read the Auto settings after both loads settle so a cold open sees the settings mirror.
        const service = autoSettings.getSnapshot()
        const auto: AutoConfirmationOptions = service === undefined
          ? {}
          : {
            settings: { reviewModel: service.reviewModel.getSnapshot(), open: openAutoSettings },
            reminder: reminderOf(service.confirmationSetting.getSnapshot(), skipAutoConfirmation),
          }
        return optionsOf(presets, selection.currentValue, t, auto)
      },
      onSelect: (option, session) => submit(session.sessionId, option.id).then(() => undefined),
    },
  }), 'ui-permission: /permission decoration')
}
