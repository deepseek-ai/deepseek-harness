/**
 * Session directory validation and scoped working-directory context.
 * @module @deepseek-ai/dsh-working-directory-context
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-exec-host-policy'
import { WorkingDirectoryError } from '@deepseek-ai/dsh-working-directory'

/** Cordis plugin name. */
export const name = 'working-directory-context'
/** The prompt registry that carries the entry, and the owner of the directory it names. */
export const inject = ['systemPrompt', 'workingDirectory']

/** Visibility of the directory in model requests. */
export interface Config {
  /** Keep the directory when optional runtime context is suppressed. Defaults to true. */
  required?: boolean
}

/** Directory context settings for the Host or a preset. */
export const Config: z<Config> = z.object({
  required: z.boolean().default(true),
})

/** Runtime-context entry name. */
const CONTEXT = 'working-directory:current'

/**
 * Name the Session's directory or the selected execution host's directory when the model cannot switch hosts.
 * The Host validates the local directory through `ctx.workingDirectory.ensure` before assembly, which may commit
 * a recovery. It restores the literal entry after other listeners run, before optional context is suppressed.
 * @param ctx - plugin context. Disposing the validation listener fails an assembly in progress with
 *   `WorkingDirectoryError` `WORKING_DIRECTORY_UNAVAILABLE`.
 * @param config - a scoped `required: false` overrides visibility and leaves validation to the Host.
 */
export function apply(ctx: Context, config?: Config): void {
  const required = config?.required !== false
  const text = (agent: Agent): string => {
    let directory = ctx.workingDirectory.get(agent.session)
    // While the model cannot switch hosts, a selected execution host is the Agent's only machine.
    if (ctx.get('execHostPolicy')?.canSwitchHosts(agent.session) === false) directory = ctx.workingDirectory.host(agent.session)?.cwd ?? directory
    return `Current working directory: ${JSON.stringify(directory)}.`
  }
  ctx.systemPrompt.context({
    name: CONTEXT,
    order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
    required,
    interpolate: false,
    text: ({ agent }) => agent === undefined ? '' : text(agent),
  })
  if (!required && scopeOf(ctx) !== undefined) return

  const lifecycle = new AbortController()
  ctx.effect(() => () => {
    lifecycle.abort(new WorkingDirectoryError('working-directory context disposed', 'WORKING_DIRECTORY_UNAVAILABLE'))
  })
  ctx.on('system-prompt/assemble', async (_assembly, { agent, signal }, next) => {
    if (agent === undefined) return next()
    await ctx.workingDirectory.ensure(agent, signal)
    const assembly = await next()
    lifecycle.signal.throwIfAborted()
    const entry = assembly.contexts.find(candidate => candidate.name === CONTEXT)
    if (entry === undefined) assembly.contexts.unshift({ name: CONTEXT, text: text(agent), interpolate: false })
    else {
      entry.text = text(agent)
      entry.interpolate = false
    }
    return assembly
  }, { prepend: true })
}
