/** Optional Computer Use controls mounted through existing plugin-page and overlay slots. */
import { createElement, type ReactNode } from 'react'
import type { Context, FiberState } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-cua/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-shortcuts/client'
import { IconCursorOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ApplicationApproval, selectApplicationApproval } from './ApplicationApproval.tsx'
import { FirstUseNotice, selectFirstUseNotice } from './FirstUseNotice.tsx'
import { appIconResource } from './app-icon-resource.ts'
import { PermissionController } from './controller.ts'
import { ComputerUseControl, ComputerUsePreview, ComputerUseSettings } from './ComputerUseSettings.tsx'
import { readNativePlatforms } from './native-provider.ts'
import { PermissionToast, type CuaPreferences } from './PermissionPanel.tsx'
import { sessionAppsResource } from './session-apps-resource.ts'
import { COMPUTER_USE_ACTIVITY_ID, observeSessionAppsActivity } from './app-activity.ts'
import { en, ja, es, fr, de, ru, pt, NS, zh, type CuaPermissionLocaleKey } from './locales.ts'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Native permission controls and application consent. */
    cuaPermissions: CuaPermissionLocaleKey
  }
}

/** Client services for the permission UI. The preview setting reads shortcuts.runtime to identify the desktop app. */
export const inject = ['remote', 'slots', 'locale', 'configForms', 'shortcuts']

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
  const transport = ctx.use(async (owner) => { await owner.remote.$mount(contribution) })
  const ui = ctx.inject(['remote:cuaAccess', 'remote:pluginInventory', 'slots', 'locale'], (ctx) => {
    ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }))
    const t = ctx.locale.bind(NS)
    const controller = new PermissionController(ctx.remote.cuaAccess, () => ctx.locale.getSnapshot().active, async () => {
      const result = await readNativePlatforms(ctx.remote.pluginInventory)
      if (!result.ok) return result
      return { ok: true, value: result.value.includes('windows') }
    })
    const face = controller.face()
    const openDetails = () => ctx.get('pluginNavigation')?.openItem('ui-cua')
    ctx.inject(['uiSession'], (scope) => {
      // Both cards read the Host deadline of the pending question they render.
      const keyedHooks = (sessionId: SessionId) => ({
        questionCard: (key: string) => {
          const pending = scope.uiSession.pendingInteractions.getSnapshot().get(sessionId)
          return pending?.kind === 'question' && pending.key === key ? pending : undefined
        },
      })
      scope.slots.inject('conversation.composer', () => scope.slots.register({
        name: 'conversation.composer', priority: -1, locale: NS,
        select: ({ pendingInteraction }: ComposerChainProps) => selectApplicationApproval(pendingInteraction),
        inject: (sessionId: SessionId) => ({
          keyedHooks: keyedHooks(sessionId),
          resolveText: (text: { en: string; [locale: string]: string }) => scope.locale.resolveText(text),
        }),
      }, ApplicationApproval))
      scope.slots.inject('conversation.composer', () => scope.slots.register({
        name: 'conversation.composer', priority: -1, locale: NS,
        select: ({ pendingInteraction }: ComposerChainProps) => selectFirstUseNotice(pendingInteraction),
        inject: (sessionId: SessionId) => ({ keyedHooks: keyedHooks(sessionId), openDetails }),
      }, FirstUseNotice))
    })
    const inputForm = ctx.configForms.get<CuaPreferences>('ui-cua')
    const settings = {
      ...face,
      hooks: { ...face.hooks, cuaInputPreference: inputForm },
      desktopApp: ctx.shortcuts.runtime === 'desktop',
      setSystemInputBlocked: async (blocked: boolean) => {
        const saved = await inputForm.set('blockSystemInput', blocked)
        face.refresh()
        return saved
      },
      setPreviewBlocked: (blocked: boolean) => inputForm.set('blockPreview', blocked),
      setAnimationsBlocked: (blocked: boolean) => inputForm.set('blockAnimations', blocked),
    }
    ctx.effect(() => () => controller.dispose())
    ctx.on('connection/reset', () => { if (inputForm.getSnapshot().value?.enabled) face.refresh() })
    const control = {
      ...settings,
      setEnabled: async (enabled: boolean) => {
        controller.setChanging(true)
        try { return await inputForm.set('enabled', enabled) }
        finally { controller.setChanging(false, inputForm.getSnapshot().value?.enabled === true) }
      },
      openDetails,
    }
    ctx.slots.inject('plugins.item', () => ctx.slots.register({
      name: 'plugins.item', id: 'ui-cua', order: 50, label: () => t('computerUse'), locale: NS,
      inject: () => settings,
    }, ComputerUseSettings))
    ctx.slots.inject('plugins.item.preview', () => ctx.slots.register({
      name: 'plugins.item.preview', key: 'ui-cua', locale: NS,
      inject: () => ({ chinese: () => ctx.locale.getSnapshot().active === 'zh' }),
    }, ComputerUsePreview))
    ctx.slots.inject('plugins.item.control', () => ctx.slots.register({
      name: 'plugins.item.control', key: 'ui-cua', locale: NS, inject: () => control,
    }, ComputerUseControl))
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'cua-permission-outcome', locale: NS, inject: () => face,
    }, PermissionToast))
    // Live applications this Session operated on through Computer Use and each application's native icon.
    const mountActivity = () => ctx.inject(['resources'], (scope) => {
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
    let activity: ReturnType<typeof mountActivity> | undefined
    const syncActivity = () => {
      if (inputForm.getSnapshot().value?.enabled === true) {
        activity ??= mountActivity()
      } else {
        void activity?.dispose()
        activity = undefined
      }
    }
    ctx.effect(() => inputForm.subscribe(syncActivity))
    syncActivity()
  })
  const dispose = ctx.effect(function* () {
    yield transport.dispose
    yield ui.dispose
  }, 'cua-permissions.mount')
  try { await transport } catch (error) { await dispose(); throw error }
  const settled = await ui.settle()
  if (settled.state === FIBER_FAILED) { await dispose(); throw settled.reason }
  return dispose
}
