/**
 * Gives every Session that starts the configured allowed hosts and keeps its tool calls on the local machine, as a
 * Host plugin that acts for a person does. The hosts are recorded without contacting them.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import z from '@deepseek-ai/schemastery'
import type { AllowedHost } from '../../src/index.ts'

/** Cordis plugin name. */
export const name = 'allow-hosts'
/** The service that records the hosts. */
export const inject = ['execHostPolicy']

/** The machines every new Session may use, and the one its tool calls start on. */
export interface Config {
  hosts: AllowedHost[]
  /** The machine each new Session's tool calls run on; omitted keeps the local machine. */
  current?: AllowedHost
}

/** Loader configuration; the entries are passed to the service as written. */
export const Config: z<Config> = z.object({
  hosts: z.array(z.any()).required(),
  current: z.any(),
})

/**
 * Record the configured hosts on each Session when its Agent is created, and select the configured machine.
 * @param ctx - context with `execHostPolicy`.
 * @param config - the machines every new Session may use, and the one its calls start on.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.on('agent/created', async ({ agent, source }) => {
    if (source !== 'startup') return undefined
    ctx.execHostPolicy.setAllowedHosts(agent.session, config.hosts)
    if (config.current !== undefined) await ctx.execHostPolicy.setCurrentHost(agent, config.current)
    return undefined
  })
}
