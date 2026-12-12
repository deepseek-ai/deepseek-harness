/** Optional Computer Use controls mounted through existing plugin-page and overlay slots. */
import { createElement, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-cua/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import { IconCursorOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ApplicationApproval, selectApplicationApproval } from './ApplicationApproval.tsx'
import { appIconResource } from './app-icon-resource.ts'
import { PermissionController } from './controller.ts'
import { readNativePlatforms } from './native-provider.ts'
import { PermissionPanel, PermissionSetup, PermissionToast, type CuaPreferences } from './PermissionPanel.tsx'
import { sessionAppsResource } from './session-apps-resource.ts'
import { COMPUTER_USE_ACTIVITY_ID, observeSessionAppsActivity } from './app-activity.ts'
import { en, ja, es, fr, de, ru, pt, NS, zh, type CuaPermissionLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Native permission controls and application consent. */
    cuaPermissions: CuaPermissionLocaleKey
  }
}

/** Existing browser registries needed by the optional permission UI. */
export const inject = ['remote', 'slots', 'locale', 'configForms']

/** 16px Computer use glyph rendered on the Session header island. */
function CuaActivityIcon(): ReactNode {
  return createElement(IconCursorOutlineRegular, { size: 16 })
}

/**
 * Mount the optional permission Remote and its browser controls.
 * @param ctx Browser plugin context.
 * @param contribution Generated permission Remote definitions.
 * @returns Cleanup for the optional Remote and UI registrations.
 */
export async function mountCuaPermissions(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const transport = ctx.plugin(async (owner) => { await owner.remote.$mount(contribution) })
  const ui = ctx.inject(['remote.cuaAccess', 'remote.pluginInventory', 'slots', 'locale'], (ctx) => {
    ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }))
    const t = ctx.locale.bind(NS)
    const controller = new PermissionController(ctx.remote.cuaAccess, () => ctx.locale.getSnapshot().active, async () => {
      const result = await readNativePlatforms(ctx.remote.pluginInventory)
      if (!result.ok) return result
      return { ok: true, value: result.value.includes('windows') }
    })
    const face = controller.face()
    ctx.slots.inject('conversation.composer', () => ctx.slots.register({
      name: 'conversation.composer', priority: -1, locale: NS,
      select: ({ pendingInteraction }: ComposerChainProps) => selectApplicationApproval(pendingInteraction),
      inject: () => ({ resolveText: (text: { en: string; [locale: string]: string }) => ctx.locale.resolveText(text) }),
    }, ApplicationApproval))
    ctx.inject(['pluginChanges'], (scope) => {
      const changes = scope.pluginChanges.bundle('@deepseek-ai/dsh-cua-bundle')
      const synchronize = () => { controller.setChanging(changes.getSnapshot()) }
      synchronize()
      scope.effect(() => {
        const unsubscribe = changes.subscribe(synchronize)
        return () => { unsubscribe(); controller.setChanging(false) }
      })
    })
    const inputForm = ctx.configForms.get<CuaPreferences>('ui-cua')
    const settings = {
      ...face,
      hooks: { ...face.hooks, cuaInputPreference: inputForm },
      setSystemInputBlocked: async (blocked: boolean) => {
        const saved = await inputForm.set('blockSystemInput', blocked)
        face.refresh()
        return saved
      },
      setPreviewBlocked: (blocked: boolean) => inputForm.set('blockPreview', blocked),
      setAnimationsBlocked: (blocked: boolean) => inputForm.set('blockAnimations', blocked),
    }
    ctx.effect(() => () => controller.dispose())
    ctx.on('connection/reset', face.refresh)
    ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
      name: 'plugins.bundle.config', key: '@deepseek-ai/dsh-cua-bundle', locale: NS, inject: () => settings,
    }, PermissionPanel))
    ctx.slots.inject('plugins.bundle.activation', () => ctx.slots.register({
      name: 'plugins.bundle.activation', key: '@deepseek-ai/dsh-cua-bundle', locale: NS, inject: () => face,
    }, PermissionSetup))
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'cua-permission-outcome', locale: NS, inject: () => face,
    }, PermissionToast))
    // Live applications this Session operated on through Computer Use and each application's native icon.
    ctx.inject(['resources'], (scope) => {
      const icons = appIconResource(scope.remote.cuaAccess)
      const apps = sessionAppsResource(scope.remote.cuaAccess)
      scope.effect(() => scope.resources.register(icons.provider), 'cua: application icon resource')
      scope.effect(() => scope.resources.register(apps.provider), 'cua: session applications resource')
      scope.on('connection/reset', () => { icons.refresh(); apps.refresh() })
      scope.inject(['sessionPanelActivities'], (panelScope) => {
        panelScope.effect(() => panelScope.sessionPanelActivities.register({
          id: COMPUTER_USE_ACTIVITY_ID,
          // After background jobs (300): work in progress, then the applications Computer Use reached.
          order: 400,
          title: () => t('apps.section'),
          observe: sessionId => observeSessionAppsActivity(
            scope.resources, ctx.locale, sessionId,
            () => ({ active: t('apps.active'), idle: t('apps.idle'), finished: t('apps.finished') }),
          ),
        }), 'cua: Session panel activity')
      })
      scope.slots.inject('conversation.session.panel.activity.icon', () => scope.slots.register({
        name: 'conversation.session.panel.activity.icon',
        key: COMPUTER_USE_ACTIVITY_ID,
      }, CuaActivityIcon))
    })
  })
  const dispose = ctx.effect(function* () {
    yield transport.dispose
    yield ui.dispose
  }, 'cua-permissions.mount')
  try { await Promise.all([transport, ui]) } catch (error) { await dispose(); throw error }
  return dispose
}
