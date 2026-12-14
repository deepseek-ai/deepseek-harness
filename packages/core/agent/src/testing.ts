/**
 * Test-only helpers for structural Agent fixtures. Production plugins create
 * and resume Agents through `ctx.agents` or a registered `AgentFactory`.
 * @module @deepseek-ai/dsh-agent/testing
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from './runtime-types.ts'

/**
 * Register and announce an already-constructed structural Agent fixture with
 * source `startup`, returning the awaitable Cordis effect disposer. The
 * caller-scoped effect unregisters and emits `agent/disposed` on dispose.
 * @param ctx - context carrying the mounted AgentRegistry whose scope owns the registration.
 * @param agent - unpublished fixture implementing the full runtime Agent interface.
 * @returns the awaitable Cordis effect disposer with single-shot teardown.
 */
export function registerTestAgent(ctx: Context, agent: Agent): ReturnType<Context['effect']> {
  return ctx.effect(async function* () {
    yield ctx.agents.enter(agent)
    await ctx.agents.announce(agent, 'startup')
  }, 'registerTestAgent()')
}
