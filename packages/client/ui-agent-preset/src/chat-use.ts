/** Recognize Chat use from the current Agent without enumerating stored Sessions. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'

/**
 * Observe built-in Chat creation and selection, and the first use of imported history.
 * @param ctx Scope that owns the listeners.
 * @param onUse Called when Chat should be offered unless the user has already chosen.
 */
export function observeChatUse(ctx: Context, onUse: () => void): void {
  ctx.inject(['agents', 'agentPresets'], (scope) => {
    const isChat = (agent: Agent): boolean => {
      const preset = scope.agentPresets.remoteLabel(agent)
      return preset?.id === 'chat' && preset.name === undefined
    }
    const looksImported = ({ session }: Agent): boolean => {
      // FIXME: A turn blocked before its first request looks imported. A projection of
      // DeepSeek export markers could distinguish those Sessions without scanning history.
      return scope.agentPresets.presetForSession(session) === null
        && scope.agents.turnBoundaryOf(session).lastTurn > 0
        && session.requestHeader() === undefined
    }
    scope.on('agent/created', ({ agent, source }) => {
      if (isChat(agent) || (source === 'resume' && looksImported(agent))) onUse()
    })
    scope.on('agent-preset/selected', (sessionId, id) => {
      if (id !== 'chat') return
      const agent = scope.agents.get(sessionId)
      if (agent !== undefined && isChat(agent)) onUse()
    })
  })
}
