/**
 * Permission preset plugin, browser half:
 * - Provides the `permissionModes` registry so built-in and plugin-contributed
 *   modes announce their selection labels, icons, badges, and confirmation copy.
 * - Mounts one shared `PermissionConfirmationHost` in `shell.overlay` with the
 *   `permission.confirmation.content` keyed slot for preset-owned middle content
 *   and host-persisted `skipConfirmations` opt-outs.
 * - Contributes the composer picker (`conversation.input.permission`), the
 *   `/permission` slash-command popup decoration, and the General-settings
 *   default selector (`settings.general.group.display.item`).
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import {
  PermissionIconFullAccessMedium, PermissionIconFullAccessRegular,
  PermissionIconReadOnlyMedium, PermissionIconReadOnlyRegular,
  PermissionIconWorkspaceWriteMedium, PermissionIconWorkspaceWriteRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PermissionCatalog, PermissionSelection } from '@deepseek-ai/dsh-permission-presets/client'
// Direct dependency: catalog settlements are fenced by the actual connection
// generation rather than by a parallel domain counter.
import type {} from '@deepseek-ai/dsh-client-connection/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the settings, layout, renderer, session, conversation, and remote slot/service merges.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { CommandUiContract, SelectOption } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { ClientSessionContext } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { PermissionCatalogDirectory } from './catalog.ts'
import {
  PermissionConfirmationController,
  type PendingPermissionConfirmation,
} from './confirmation.ts'
import { PermissionConfirmationHost, type PermissionConfirmationHostInjected } from './PermissionConfirmationHost.tsx'
import { PermissionSelect, type PermissionSelectInjected } from './PermissionSelect.tsx'
import { PermissionRow, type PermissionRowInjected } from './PermissionRow.tsx'
import {
  accessDe, accessEn, accessEs, accessFr, accessJa, accessPt, accessRu, accessZh,
  de, en, es, fr, ja, PERMISSION_ACCESS_NS, pt, ru, zh,
} from './locales.ts'
import { displayPermissionPreset, FULL_ACCESS_PRESET } from './presentation.ts'
import {
  createPermissionModeRegistry,
  resolveModePresentation,
  type PermissionModeMap,
  type PermissionModeRegistry,
} from './registry.ts'
import { PermissionPresetSettingsController } from './settings-store.ts'

export type { PermissionRowInjected, PermissionRowProps } from './PermissionRow.tsx'
export type { PermissionCatalogState } from './catalog.ts'
export type {
  PendingPermissionConfirmation, PermissionSkipState,
} from './confirmation.ts'
export type {
  PermissionConfirmationContentOwnerProps,
  PermissionConfirmationHostInjected,
  PermissionConfirmationHostProps,
} from './PermissionConfirmationHost.tsx'
export type { PermissionSelectInjected, PermissionSelectProps } from './PermissionSelect.tsx'
export type {
  PermissionModeConfirmation,
  PermissionModeIcons,
  PermissionModeMap,
  PermissionModeOption,
  PermissionModePresentation,
  PermissionModeRegistry,
  PermissionModeResolver,
} from './registry.ts'
export type {
  PermissionDefaultOption, PermissionSettingsState,
} from './settings-store.ts'
export { createPermissionModeRegistry, resolveModeConfirmation, resolveModePresentation } from './registry.ts'

/** Required services (cordis fiber inject). */
export const inject = [
  'commandUi', 'connection', 'sessions', 'slots', 'locale', 'remote',
  'remote:permissionPresets', 'remote:settings',
  'configForms', 'settingsSchema',
]

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Browser registry where permission modes announce their selection and confirmation UI metadata. */
    permissionModes: PermissionModeRegistry
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Current-session permission picker and shared confirmation chrome copy. */
    'permission.access': keyof typeof accessEn
  }
}

/** Read one session's current permissions projection value (undefined = capability absent). */
function selectionOf(session: SessionFace | undefined): PermissionSelection | undefined {
  return session?.projections.faceOf('permissions').getSnapshot() as PermissionSelection | undefined
}

/** Join the process catalog with one Session's current value using the mode registry. */
function optionsOf(
  catalog: PermissionCatalog,
  currentValue: string,
  modes: PermissionModeMap,
): SelectOption[] {
  return catalog.options.map((option) => {
    const presentation = resolveModePresentation(modes, option)
    return {
      id: option.value,
      label: presentation.label,
      ...(presentation.badge === undefined ? {} : { badge: presentation.badge }),
      ...(presentation.description === undefined ? {} : { detail: presentation.description }),
      ...(option.value === currentValue ? { active: true } : {}),
    }
  })
}

/**
 * Client plugin body: provide the `permissionModes` registry, mount the shared
 * confirmation host, and wire the composer picker, `/permission` popup, and
 * General settings default row.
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
  ctx.effect(
    () => ctx.locale.register('settings.permission', { zh, en, ja, es, fr, de, ru, pt }),
    'ui-permission: settings row dictionaries',
  )
  const tAccess = ctx.locale.bind(PERMISSION_ACCESS_NS)
  const tSettings = ctx.locale.bind('settings.permission')

  const registry = createPermissionModeRegistry()
  const disposeService = ctx.reflect.provide('permissionModes', registry)
  ctx.effect(() => () => { void disposeService() }, 'ui-permission: mode registry')

  ctx.effect(() => registry.register('read-only', option => ({
    label: displayPermissionPreset('read-only', option?.name ?? 'read-only', tAccess),
    ...(option?.description === undefined ? {} : { description: option.description }),
    icons: { menu: PermissionIconReadOnlyRegular, trigger: PermissionIconReadOnlyMedium },
  })), 'ui-permission: built-in read-only mode')

  ctx.effect(() => registry.register('workspace-write', option => ({
    label: displayPermissionPreset('workspace-write', option?.name ?? 'workspace-write', tAccess),
    ...(option?.description === undefined ? {} : { description: option.description }),
    icons: { menu: PermissionIconWorkspaceWriteRegular, trigger: PermissionIconWorkspaceWriteMedium },
  })), 'ui-permission: built-in workspace-write mode')

  ctx.effect(() => registry.register(FULL_ACCESS_PRESET, option => ({
    label: displayPermissionPreset(FULL_ACCESS_PRESET, option?.name ?? FULL_ACCESS_PRESET, tAccess),
    ...(option?.description === undefined ? {} : { description: option.description }),
    icons: { menu: PermissionIconFullAccessRegular, trigger: PermissionIconFullAccessMedium },
    confirmation: {
      title: tAccess('confirm.title'),
      description: tAccess('confirm.description'),
      acknowledgeLabel: tAccess('confirm.acknowledge'),
      cancelLabel: tAccess('confirm.cancel'),
      confirmLabel: tAccess('confirm.enable'),
    },
    defaultConfirmation: {
      title: tSettings('confirm.title'),
      description: tSettings('confirm.description'),
      acknowledgeLabel: tSettings('confirm.acknowledge'),
      cancelLabel: tSettings('confirm.cancel'),
      confirmLabel: tSettings('confirm.enable'),
    },
  })), 'ui-permission: built-in full-access mode')

  const describe = ctx.configForms.describe()
  const confirmations = new PermissionConfirmationController(describe, ctx, registry)
  ctx.effect(() => () => { confirmations.dispose() }, 'ui-permission: confirmation controller')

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
  ctx.effect(
    () => catalog.store.subscribe(() => {
      const value = catalog.store.getSnapshot().value
      if (value === null) {
        confirmations.clearIf(() => true)
        return
      }
      confirmations.clearIf((pending) => {
        const list = pending.target === 'default' ? value.defaultOptions : value.options
        return !list.some(option => option.value === pending.preset)
      })
    }),
    'ui-permission: clear confirmation for removed preset',
  )

  const confirm = (remember: boolean): void => { confirmations.confirm(remember) }
  const cancel = (): void => { confirmations.cancel() }
  const confirmationInjected = (): PermissionConfirmationHostInjected => ({
    hooks: {
      pendingConfirmation: confirmations.pending,
      permissionModes: registry.store,
      permissionSkip: confirmations.skipObservable,
    },
    confirm,
    cancel,
  })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'permission-confirmation',
    locale: PERMISSION_ACCESS_NS,
    children: {
      'permission.confirmation.content': { kind: 'keyed', scope: 'root' },
    },
    inject: confirmationInjected,
  }, PermissionConfirmationHost))

  const controller = new PermissionPresetSettingsController(describe, ctx, catalog)
  const load = (): Promise<void> => controller.load()
  const selectDefault = (preset: string, options?: { readonly rememberSkip?: boolean }): Promise<void> =>
    controller.select(preset, options)
  const requestDefaultConfirmation = (preset: string, onConfirm: (remember: boolean) => void): boolean =>
    confirmations.request({ preset, target: 'default', onConfirm, persistSkipInConfirm: true })
  const clearDefaultConfirmation = (): void => {
    confirmations.clearIf(item => item.target === 'default')
  }
  const injectedRow = (): PermissionRowInjected => ({
    hooks: {
      permission: controller.store,
      permissionModes: registry.store,
      pendingConfirmation: confirmations.pending,
    },
    load,
    select: selectDefault,
    requestConfirmation: requestDefaultConfirmation,
    clearConfirmation: clearDefaultConfirmation,
  })
  ctx.effect(() => () => { controller.dispose() }, 'ui-permission: settings row directory')

  ctx.slots.inject('settings.general.group.display.item', () => ctx.slots.register({
    name: 'settings.general.group.display.item',
    id: 'permission',
    order: 0,
    locale: 'settings.permission',
    inject: injectedRow,
  }, PermissionRow))

  const ensureSettings = (): void => { void describe.ensure() }
  const requestSessionConfirmation = (preset: string, onConfirm: () => void): boolean =>
    confirmations.request({ preset, target: 'session', onConfirm })
  const clearSessionConfirmation = (): void => {
    confirmations.clearIf(item => item.target === 'session')
  }
  ctx.slots.inject('conversation.input.permission', () => ctx.slots.register({
    name: 'conversation.input.permission',
    locale: PERMISSION_ACCESS_NS,
    inject: (sessionId: SessionId): PermissionSelectInjected => ({
      hooks: {
        permissionCatalog: catalog.store,
        permissionModes: registry.store,
        pendingConfirmation: confirmations.pending,
      },
      ensureSettings,
      requestConfirmation: requestSessionConfirmation,
      clearConfirmation: clearSessionConfirmation,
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
        const [presets] = await Promise.all([catalog.load(), describe.ensure()])
        return optionsOf(presets, selection.currentValue, registry.store.getSnapshot())
      },
      confirm: (option, session, signal) => {
        const current = selectionOf(sessionFor(session))?.currentValue
        if (option.id === current) return true
        let settle: ((confirmed: boolean) => void) | undefined
        const request: PendingPermissionConfirmation = {
          preset: option.id,
          target: 'session',
          onConfirm: () => { settle?.(true) },
          onCancel: () => { settle?.(false) },
        }
        if (!confirmations.request(request)) return true
        if (signal.aborted) {
          confirmations.clearIf(item => item === request)
          return false
        }
        return new Promise<boolean>((resolve) => {
          let done = false
          const onAbort = (): void => {
            confirmations.clearIf(item => item === request)
            finish(false)
          }
          const finish = (confirmed: boolean): void => {
            if (done) return
            done = true
            signal.removeEventListener('abort', onAbort)
            resolve(confirmed)
          }
          settle = finish
          signal.addEventListener('abort', onAbort, { once: true })
        })
      },
      onSelect: (option, session) => submit(session.sessionId, option.id).then(() => undefined),
    },
  }), 'ui-permission: /permission decoration')
}
