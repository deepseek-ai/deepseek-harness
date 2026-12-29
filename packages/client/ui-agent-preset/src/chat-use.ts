/** Recognize Chat use from the current Agent without enumerating stored Sessions. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

/**
 * Observe built-in Chat creation and selection, and the first use of imported history.
 * @param ctx Scope that owns the listeners.
 * @param onUse Called when Chat should be offered unless the user has already chosen.
 */
export function observeChatUse(ctx: Context, onUse: () => void): void {
  ctx.inject(['agents', 'agentPresets', 'sessionProjections'], async (scope) => {
    const imported = scope.sessionProjections.register({
      key: 'deepseekChatImport',
      stateVersion: 1,
      stateSchema: z.boolean(),
      init: () => false,
      apply: (seen, event) => {
        if (seen) return true
        if (event.type === 'assistant/message') {
          const { provider, model } = event.data.message.source
          return provider === 'deepseek-chat-export' && model === 'deepseek-chat-export'
        }
        // An imported conversation may contain only failed or unanswered turns.
        return event.type === 'turn/end' && event.data.reason.kind === 'error'
          && event.data.reason.error.code.startsWith('DEEPSEEK_EXPORT_')
      },
    })
    // Activation reports registration errors. A concurrent resume can still proceed.
    const optionalHistory = imported.catch(() => undefined)
    const isChat = (agent: Agent): boolean => {
      const preset = scope.agentPresets.remoteLabel(agent)
      return preset?.id === 'chat' && preset.name === undefined
    }
    scope.on('agent/created', async ({ agent, source }) => {
      if (isChat(agent)) {
        onUse()
        return
      }
      if (source !== 'resume' || scope.agentPresets.presetForSession(agent.session) !== null) return
      const history = await optionalHistory
      if (scope.fiber.isLive && !scope.fiber.isDisposed && history?.stateOf(agent.session)) onUse()
    })
    scope.on('agent-preset/selected', (sessionId, id) => {
      if (id !== 'chat') return
      const agent = scope.agents.get(sessionId)
      if (agent !== undefined && isChat(agent)) onUse()
    })
    await imported
  })
}
