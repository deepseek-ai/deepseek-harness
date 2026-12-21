/** Progress guidance for agents that share their work with the user. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Cordis plugin name. */
export const name = 'progress-updates'

/** Service that owns scoped prompt sections. */
export const inject = ['systemPrompt']

/**
 * Ask the agent to report progress at natural checkpoints.
 * @param ctx - Scope in which the guidance applies.
 */
export function apply(ctx: Context): void {
  ctx.systemPrompt.section({
    name: 'behavior:progress-updates',
    order: ctx.systemPrompt.getSectionOrder('BEHAVIOR_PROGRESS_UPDATES'),
    text: "Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next.",
  })
}
