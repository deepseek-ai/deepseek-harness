/**
 * The in-process fork provider: a continuable provider whose children start
 * with the parent's completed turns. The subagent
 * manager selects and forks that history.
 * @module @deepseek-ai/dsh-subagent-fork-in-process
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SubagentCapabilities, SubagentProvider } from '@deepseek-ai/dsh-subagent'

export const name = 'subagent-fork-in-process'
export const inject = ['subagents']

/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `fork`). */
  providerName: string
}

export const Config: z<Config> = z.object({
  providerName: z.string().default('fork'),
})

/** A fork inherits the parent preset and can override the model route. */
class ForkInProcessProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: true,
    agentPreset: false,
    depthLimit: true,
  }
  readonly inheritsParentContext = true
  readonly continuable = true

  constructor(readonly name: string) {}
}

export function apply(ctx: Context, config: Config): void {
  ctx.subagents.registerProvider(new ForkInProcessProvider(config.providerName))
}
