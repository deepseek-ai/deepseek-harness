/** Test-only Loader plugin that creates one root fixture Agent through `ctx.agents`. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** Fixture plugin name. */
export const name = 'fixture-root-agent'
/** Services that must be active before fixture creation runs. */
export const inject = ['agents', 'agentLoop']

/** Model route and optional workspace for the fixture Agent. */
export interface Config {
  provider: string
  model: string
  cwd?: string
}

/**
 * Create the fixture root Agent and bind its handle to this plugin's lifetime.
 * @param ctx - Loader context whose Agent registry creates the Agent.
 * @param config - provider/model route and optional workspace.
 * @returns after the Agent is published.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const sessionId = brandString<SessionId>(`main-session-${randomUUID()}`)
  const handle = await ctx.agents.create({
    sessionId,
    meta: config.cwd === undefined ? {} : { cwd: config.cwd },
    agentOptions: { provider: config.provider, model: config.model },
  })
  ctx.effect(() => () => handle.dispose(), 'fixture-root-agent.handle')
}
