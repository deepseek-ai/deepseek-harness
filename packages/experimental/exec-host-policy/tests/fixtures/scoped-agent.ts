/** A registered Agent whose context carries its own scope, as the Agent loop mints it. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { registerTestAgent, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { Session } from '@deepseek-ai/dsh-session'

/**
 * Register an Agent over one Session. Registrations through its `ctx`, such as a tool restriction, apply to it alone.
 * @param ctx - context with the `agents` and `tools` services.
 * @param session - the Agent's Session, whose id the Agent takes.
 * @param options - model options of the Agent.
 * @returns the registered Agent, announced with `agent/created`.
 */
export async function registerScopedAgent(ctx: Context, session: Session, options: Agent['options'] = {}): Promise<Agent> {
  let scoped: Context | undefined
  const value: Agent = {
    id: session.id, options, session, model: unsupportedModel(), inbox: unsupportedInbox(), status: 'idle',
    get ctx(): Context {
      if (scoped === undefined) throw new Error('the Agent scope is not minted yet')
      return scoped
    },
    followup: () => {}, steer: () => {}, inject: () => {}, send: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  // A scope inherits the dependency API of the plugin that mints it.
  await ctx.plugin(Object.assign((inner: Context) => { scoped = createScope(inner, value).ctx }, { inject: ['tools'] }))
  await registerTestAgent(ctx, value)
  return value
}
