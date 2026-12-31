/**
 * Shares the preset roster across Settings, the Session header and both pickers. Only the Host can confirm
 * whether a Session can still switch presets. Imported history without a recorded preset can still allow a
 * choice.
 * @see [Use this package](../../README.md#use-this-package)
 */

// Type-only: pulls the Session Controller service merge (ctx.sessions).
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the ctx.remote merge and the forwarded-event key face
// (the settings invalidation rides the allowlist) into this program.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the settings shell's SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the Workspace UI navigation service merge (ctx.uiWorkspace).
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { AgentPresetLabel } from './AgentPresetLabel.tsx'
import { CreatePluginMenuItem } from './CreatePluginMenuItem.tsx'
import type { AgentPresetLabelInjected } from './AgentPresetLabel.tsx'
import { AgentPresetComposerSeat } from './AgentPresetComposerSeat.tsx'
import type { AgentPresetComposerSeatInjected } from './AgentPresetComposerSeat.tsx'
import { createComposerNoticeStore, createComposerNoticeYieldStore } from './composer-notice-store.ts'
import { AgentPresetSeat } from './AgentPresetSeat.tsx'
import type { AgentPresetSeatInjected } from './AgentPresetSeat.tsx'
import { AgentPresetSection } from './AgentPresetSection.tsx'
import type { AgentPresetSectionInjected } from './AgentPresetSection.tsx'
import { AgentPresetSeatController, type AgentPresetStage } from './seat-store.ts'
import { AgentPresetSectionController } from './section-store.ts'
import { en, ja, es, fr, de, ru, pt, zh, type AgentPresetSettingsKey } from './locales.ts'
import { AGENT_PRESET_SETTINGS_NS, AgentPresetSettingsController, chatSettings } from './settings-store.ts'
import { analyticsMode } from './analytics.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Agent-preset surface copy. */
    'settings.agentPreset': AgentPresetSettingsKey
  }
}

export type { AgentPresetComposerSeatInjected, AgentPresetComposerSeatProps } from './AgentPresetComposerSeat.tsx'
export type { AgentPresetLabelInjected, AgentPresetLabelProps } from './AgentPresetLabel.tsx'
export type { AgentPresetSeatInjected, AgentPresetSeatProps } from './AgentPresetSeat.tsx'
export type { AgentPresetSectionInjected, AgentPresetSectionProps } from './AgentPresetSection.tsx'
export type { AgentPresetSeatState } from './seat-store.ts'
export type { AgentPresetSectionState, PresetView } from './section-store.ts'
export type { AgentPresetOption, AgentPresetSettingsState } from './settings-store.ts'
export { AGENT_PRESET_SETTINGS_NS, writeDefaultPreset } from './settings-store.ts'

/** Required services (cordis fiber inject); `uiResponsive` owns the hero chip's `useMediaQuery` prop. */
export const inject = [
  'slots', 'sessions', 'locale', 'remote', 'remote:agentPresets', 'remote:settings', 'configForms', 'uiResponsive',
]

/**
 * Mount the roster surfaces: hero chip, composer chip, session-header label, settings section.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const toolsSettings = ctx.configForms.get<{ enabled: boolean }>('ui-settings')
  const presetSettings = ctx.configForms.get(AGENT_PRESET_SETTINGS_NS)
  const controller = new AgentPresetSettingsController(ctx)
  const staged: AgentPresetStage = { id: undefined, introduce: false }
  const seats = new WeakMapWithValues<SessionBinding, AgentPresetSeatController>()
  const boundSeatDisposers = new Set<() => Promise<void>>()
  ctx.effect(() => async () => {
    await Promise.all([...boundSeatDisposers].map(dispose => dispose()))
  }, 'ui-agent-preset: bound selections')
  const unboundSeat = new AgentPresetSeatController(ctx, () => undefined, staged)
  const seatFor = (binding: SessionBinding): AgentPresetSeatController => {
    const existing = seats.get(binding)
    if (existing !== undefined) return existing
    const seat = new AgentPresetSeatController(ctx, () => {
      if (ctx.sessions.binding(binding.sessionId) !== binding) return undefined
      const summary = ctx.sessions.list.getSnapshot().byId[binding.sessionId]
      return summary !== undefined
        && (ctx.sessions.retainInfo(binding.sessionId).getSnapshot().retainedBy.mainView ?? 0) > 0
        ? summary
        : undefined
    }, staged)
    seats.set(binding, seat)
    const dispose = binding.ctx.effect(() => {
      const stop = ctx.sessions.list.subscribe(() => { void seat.apply() })
      return () => {
        stop()
        seats.delete(binding)
        boundSeatDisposers.delete(dispose)
      }
    }, 'ui-agent-preset: Provider binding')
    boundSeatDisposers.add(dispose)
    return seat
  }
  const section = new AgentPresetSectionController(ctx)
  const composerNoticeDismissed = createComposerNoticeStore()
  const composerNoticeYielded = createComposerNoticeYieldStore()
  const mainBlank = () => Object.values(ctx.sessions.list.getSnapshot().byId)
    .find(session => session.blank && (session.retainedBy.mainView ?? 0) > 0)
  const mainBlankSeat = (): AgentPresetSeatController | undefined => {
    const summary = mainBlank()
    const binding = summary === undefined ? undefined : ctx.sessions.binding(summary.id)
    return binding === undefined ? undefined : seatFor(binding)
  }

  ctx.effect(() => ctx.locale.register('settings.agentPreset', { zh, en, ja, es, fr, de, ru, pt }), 'ui-agent-preset: settings row dictionaries')

  ctx.effect(() => {
    // The roster reflects live declarations and the default is a settings field, so
    // both an external settings edit and a reconnect can move this row.
    const refresh = (): void => {
      void controller.load()
      // The section reads the same roster and marks the same default, so a
      // change made from either surface converges both.
      if (section.store.getSnapshot().status !== 'idle') void section.load(true)
      void unboundSeat.load()
      for (const seat of seats.values) void seat.load()
    }
    const chat = chatSettings(ctx)
    let previous = chat.getSnapshot()
    const disposers = [
      chat.subscribe(() => {
        const current = chat.getSnapshot()
        if (current.revision === previous.revision && current.status === previous.status && current.writable === previous.writable) return
        previous = current
        refresh()
      }),
      ctx.remote.$on('settings/document-updated', (ns) => {
        if (ns !== AGENT_PRESET_SETTINGS_NS) return
        refresh()
      }),
      presetSettings.subscribe(() => {
        const state = section.store.getSnapshot()
        if (state.status !== 'idle' && state.settingsRevision !== presetSettings.getSnapshot().revision) void section.load(true)
      }),
      ctx.on('connection/reset', refresh),
    ]
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'ui-agent-preset: settings refresh')

  let startModeDraft: (() => void) | undefined
  ctx.inject(['slots', 'conversation', 'sessions', 'uiWorkspace'], (scope: ClientContext) => {
    const seatInjected = (sessionId: SessionId | undefined): AgentPresetSeatInjected => {
      const binding = sessionId === undefined ? undefined : ctx.sessions.binding(sessionId)
      const seat = binding === undefined ? unboundSeat : seatFor(binding)
      return {
        hooks: { agentPresetSeat: seat.store },
        load: () => seat.load(),
        select: async (id: string) => {
          const state = seat.store.getSnapshot()
          const from = analyticsMode(state.current)
          const to = analyticsMode(id)
          const enabled = toolsSettings.getSnapshot().value?.enabled
          const outcome = await seat.select(id)
          // A bound pick counts once the Host applies it; an unbound pick counts when staged for the next Session.
          const accepted = outcome.kind === 'applied' || (outcome.kind === 'staged' && sessionId === undefined)
          if (accepted && from !== undefined && to !== undefined && to !== 'other' && from !== to && enabled !== undefined) {
            ctx.get('productAnalytics')?.track('agent_preset_switch', {
              switch_from: from, switch_to: to, code_work_view_enabled: enabled,
            })
          }
          return outcome.kind === 'refused' ? outcome.reason : undefined
        },
        dismissRefusal: (error) => { seat.dismissRefusal(error) },
        introduced: () => { seat.introduced() },
      }
    }

    const composerSeatInjected = (sessionId: SessionId): AgentPresetComposerSeatInjected => {
      const seat = seatInjected(sessionId)
      return {
        ...seat,
        hooks: { ...seat.hooks, composerNoticeDismissed, composerNoticeYielded },
        dismissComposerNotice: () => { composerNoticeDismissed.set(true) },
        yieldComposerNotice: () => {
          const yielded = composerNoticeYielded.getSnapshot()
          if (!yielded.includes(sessionId)) composerNoticeYielded.set([...yielded, sessionId])
        },
      }
    }

    const labelInjected = (): AgentPresetLabelInjected => ({
      hooks: { agentPresets: controller.store },
      load: () => controller.load(),
      readLabel: async (sessionId) => {
        const result = await ctx.remote.agentPresets.label(sessionId)
        return result.ok ? result.value : null
      },
    })

    const t = scope.locale.bind('settings.agentPreset')
    const startAgentDraft = (prompt: string) => {
      const listed = mainBlank()?.projectionValues?.agentPreset
      if (typeof listed !== 'string' || listed === 'ptc') mainBlankSeat()?.stage('ptc', true)
      scope.uiWorkspace.startSession(undefined, { agentPreset: 'ptc', prompt, whenDraftExists: 'append' })
    }

    scope.effect(() => {
      startModeDraft = () => { startAgentDraft(t('modePrompt')) }
      const chip = scope.slots.register({
        name: 'conversation.hero.agentPreset',
        locale: 'settings.agentPreset',
        inject: seatInjected,
      }, AgentPresetSeat)
      const composerChip = scope.slots.register({
        name: 'conversation.input.left',
        id: 'agent-preset',
        locale: 'settings.agentPreset',
        inject: composerSeatInjected,
      }, AgentPresetComposerSeat)
      const label = scope.slots.register({
        name: 'conversation.session.header.actions',
        id: 'agent-preset',
        // Static session context occupies the header's leading negative-order band.
        order: -10,
        locale: 'settings.agentPreset',
        inject: labelInjected,
      }, AgentPresetLabel)
      return () => {
        startModeDraft = undefined
        chip()
        composerChip()
        label()
      }
    }, 'ui-agent-preset: preset chips and header label')

    scope.slots.inject('plugins.add.actions', () => scope.slots.register({
      name: 'plugins.add.actions',
      id: 'create-plugin',
      locale: 'settings.agentPreset',
      inject: () => ({
        hooks: { agentPresets: controller.store },
        load: () => controller.load(),
        startPluginDraft: () => { startAgentDraft(t('pluginPrompt')) },
      }),
    }, CreatePluginMenuItem))
  })

  /** Capture the exact blank Session one Settings action may update. */
  const captureBlankSessionSync = (): ((id: string) => Promise<string | undefined>) => {
    const summary = mainBlank()
    const binding = summary === undefined ? undefined : ctx.sessions.binding(summary.id)
    const seat = binding === undefined ? undefined : seatFor(binding)
    const sessionId = seat?.blankSessionId()
    return async (id: string) => {
      if (seat === undefined || sessionId === undefined || binding === undefined
        || seats.get(binding) !== seat) return undefined
      return await seat.syncBlankSession(sessionId, id)
    }
  }

  const sectionInjected = (): AgentPresetSectionInjected => ({
    hooks: { agentPresetSection: section.store, presetSettings },
    load: () => section.load(),
    view: (id: string) => section.view(id),
    closeView: () => { section.closeView() },
    ...startModeDraft === undefined ? {} : { startModeDraft },
    setChat: (enabled) => {
      const resetBlank = !enabled && mainBlankSeat()?.store.getSnapshot().current === 'chat'
      return section.setChat(enabled, resetBlank ? captureBlankSessionSync() : undefined)
    },
    setLegacy: (enabled) => {
      const current = mainBlank()?.projectionValues?.agentPreset
      const resetBlank = !enabled && typeof current === 'string' && section.store.getSnapshot().legacyIds?.includes(current)
      return section.setLegacy(enabled, resetBlank ? captureBlankSessionSync() : undefined)
    },
    makeDefault: (id: string) => section.makeDefault(id, captureBlankSessionSync()),
  })

  // Ordered after Models: choosing a model is routine, and composing an
  // agent is the deployment-shaping act behind it.
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'agent-presets',
    order: 20,
    label: () => ctx.locale.bind('settings.agentPreset')('nav'),
    locale: 'settings.agentPreset',
    inject: sectionInjected,
  }, AgentPresetSection))
}
