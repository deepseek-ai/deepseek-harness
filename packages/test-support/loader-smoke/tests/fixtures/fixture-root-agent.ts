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

/** Model route, workspace, and optional identity prefix for the fixture Agent. */
export interface Config {
  provider: string
  model: string
  cwd?: string
  /** Session-id prefix; defaults to `main`. */
  id?: string
}

/**
 * Create the fixture root Agent and bind its handle to this plugin's lifetime.
 * @param ctx - Loader context whose Agent registry creates the Agent.
 * @param config - provider/model route, optional workspace, and id prefix.
 * @returns after the Agent is published.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const id = config.id ?? 'main'
  const sessionId = brandString<SessionId>(`${id}-session-${randomUUID()}`)
  const handle = await ctx.agents.create({
    sessionId,
    meta: config.cwd === undefined ? {} : { cwd: config.cwd },
    agentOptions: { provider: config.provider, model: config.model },
  })
  ctx.effect(() => () => handle.dispose(), 'fixture-root-agent.handle')
}
