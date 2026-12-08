/** Queue window changes for the owning Agent's next model request. */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CuaBackend } from '@deepseek-ai/dsh-cua'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Activity detected since the Agent last used a window. */
    'cua-activity': { kind: 'cua-activity'; form: 'notice'; summary: string }
  }
}

/**
 * Queue the first interaction that consumed a window watch.
 * @param agent - Agent that held the watch.
 * @param windowId - Window that received input.
 * @param source - Input attributed by the native helper.
 */
export const reportWindowActivity: NonNullable<CuaBackend['windowActivity']> = (agent, windowId, source) => {
  const actor = source === 'agent' ? 'Another agent' : 'A user or an automated program'
  agent.inject(createUserMessage({
    source: { kind: 'cua-activity', form: 'notice', summary: 'Computer use activity update' },
    content: [{ type: 'text', text: `<system-reminder>\n${actor} interacted with window ${windowId}. Check its current state before acting on an earlier observation.\n</system-reminder>` }],
  }))
}
