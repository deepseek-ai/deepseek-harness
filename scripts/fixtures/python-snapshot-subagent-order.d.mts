import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name for the subagent snapshot fixture. */
export const name: 'python-snapshot-subagent-order'

/**
 * Hold the matching child's first step until the parent starts its next model request.
 * @param ctx - Scenario-local host context.
 * @param config - Parent Session, child prompt and subagent call to synchronize.
 */
export function apply(ctx: Context, config: { parentSessionId: string; prompt: string; callId: string }): void
