/** Source-safe task-board browser registration. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TeamDisableConfirmation, type TeamDisableConfirmationInjected, type TeamDisableRequest } from './TeamDisableConfirmation.tsx'
import { TeamModePane, TeamModeToggle, type TeamModePaneInjected } from './TeamModeToggle.tsx'
import { TeamModelIcon } from './TeamModelIcon.tsx'
import { teamActivities, TeamTaskContent } from './TeamBoard.tsx'
import { TeamCommandRow } from './TeamCommandRow.tsx'
import { en, ja, es, fr, de, ru, pt, NS, zh, type TeamKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Shared task-board copy. */
    'agent-team': TeamKey
  }
}

/** Required browser services for slots and localized copy. */
export const inject = ['slots', 'locale']

/**
 * Register the task-board dictionaries, team-mode controls, the shared-tasks
 * activity source, and its keyed expanded content slot.
 * @param ctx - Client Context carrying the injected locale and slot services.
 */
export function registerAgentTeamUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'client-ui-agent-team: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
    name: 'conversation.chat.commandview', key: 'team', locale: NS,
  }, TeamCommandRow))
  ctx.inject(['remote', 'remote:agentTeams'], (scope) => {
    scope.slots.inject('shell.overlay', function* () {
      const disableRequest = createSnapshotStore<TeamDisableRequest | null>(null)
      const selectTeamMode = async (sessionId: SessionId, enabled: boolean): Promise<string | null> => {
        const response = await scope.remote.agentTeams.setEnabled(sessionId, enabled)
        if (!response.ok) throw response.error
        const settings = scope.get('configForms')?.get('agent-team')
        const saved = await settings?.set('defaultEnabled', enabled).catch((error: unknown) => {
          scope.logger.warn(error)
          return false
        })
        return saved === false ? t('mode.defaultFailed') : null
      }
      yield () => { disableRequest.set(null) }
      yield scope.slots.register({
        name: 'shell.overlay', id: 'agent-team.disable', locale: NS,
        inject: (): TeamDisableConfirmationInjected => ({
          hooks: { disableRequest },
          cancelDisable: (sessionId, warning) => {
            if (disableRequest.getSnapshot()?.sessionId !== sessionId) return
            disableRequest.set(warning === undefined ? null : { sessionId, warning })
          },
          disableTeam: sessionId => selectTeamMode(sessionId, false),
        }),
      }, TeamDisableConfirmation)
      yield scope.slots.inject('conversation.input.model.teamIcon', () => scope.slots.register({
        name: 'conversation.input.model.teamIcon',
      }, TeamModelIcon))
      yield scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
        name: 'conversation.input.model.options',
        id: 'agent-team',
        locale: NS,
      }, TeamModeToggle))
      yield scope.slots.inject('conversation.input.model.pane', () => scope.slots.register({
        name: 'conversation.input.model.pane', key: 'agent-team', locale: NS,
        inject: (sessionId): TeamModePaneInjected => ({
          selectTeamMode: enabled => selectTeamMode(sessionId, enabled),
          requestDisableConfirmation: () => { disableRequest.set({ sessionId }) },
        }),
      }, TeamModePane))
    })
  })
  ctx.inject(['sessions', 'sessionPanelActivities'], (scope) => {
    scope.effect(() => scope.sessionPanelActivities.register({
      id: 'shared-tasks',
      // After subagents (200) and sidechat (220), before background jobs (300).
      order: 250,
      showOnIsland: false,
      title: () => t('tasks'),
      observe: (sessionId) => {
        let cachedTeam: ReturnType<typeof scope.sessions.list.getSnapshot>['projectionsBySession'][SessionId]['values']['agentTeam']
        let cachedRevision = -1
        let cached: readonly SessionPanelActivityItem[] = []
        return {
          getSnapshot: () => {
            const team = scope.sessions.list.getSnapshot().projectionsBySession[sessionId]?.values.agentTeam
            const revision = ctx.locale.getSnapshot().revision
            if (team !== cachedTeam || revision !== cachedRevision) {
              cachedTeam = team
              cachedRevision = revision
              cached = teamActivities(team, t)
            }
            return cached
          },
          subscribe: (listener) => {
            const offs = [scope.sessions.list.subscribe(listener), ctx.locale.subscribe(listener)]
            return () => {
              for (const off of offs) off()
            }
          },
        }
      },
    }), 'client-ui-agent-team: activity')
  })
  ctx.slots.inject('conversation.session.panel.activity.item.content', () => ctx.slots.register({
    name: 'conversation.session.panel.activity.item.content',
    key: 'shared-tasks',
    locale: NS,
  }, TeamTaskContent))
}
