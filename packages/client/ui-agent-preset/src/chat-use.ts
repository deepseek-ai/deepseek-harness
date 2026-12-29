/** Recognize Chat use from the current Agent without enumerating stored Sessions. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

/**
 * Observe built-in Chat creation and selection, and the first use of imported history.
 * An unbound resume waits for the Host-only export marker. Cancellation or a
 * failed read leaves the preference unchanged and does not block Session recovery.
 * @param ctx Scope owning the listeners and the checkpointed projection.
 * @param onUse Called when Chat should be offered unless the user has already chosen.
 */
export function observeChatUse(ctx: Context, onUse: () => void): void {
  ctx.inject(['agents', 'agentPresets', 'sessionProjections'], async (scope) => {
    const lifetime = scope.fiber.signal
    const imported = scope.sessionProjections.register({
      key: 'hasDeepSeekChatHistory',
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
    scope.on('agent/created', async ({ agent, source, signal }) => {
      const history = source === 'resume' ? await optionalHistory : undefined
      if (signal?.aborted || lifetime.aborted || scope.fiber.isDisposed) return
      if (isChat(agent)) {
        onUse()
        return
      }
      if (!history || scope.agentPresets.presetForSession(agent.session) !== null) return
      try {
        if (!history.stateOf(agent.session)) return
      } catch (error) {
        scope.logger.warn('Could not identify imported history. Chat mode can be enabled in Settings.', error)
        return
      }
      onUse()
    })
    scope.on('agent-preset/selected', (sessionId, id) => {
      if (id !== 'chat') return
      const agent = scope.agents.get(sessionId)
      if (agent !== undefined && isChat(agent)) onUse()
    })
    await imported
  })
}
