/**
 * The Session working directory as required runtime context.
 * @module @deepseek-ai/dsh-working-directory-context
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tool-exec-host'
import { WorkingDirectoryError } from '@deepseek-ai/dsh-working-directory'

/** Cordis plugin name. */
export const name = 'working-directory-context'
/** The prompt registry that carries the entry, and the owner of the directory it names. */
export const inject = ['systemPrompt', 'workingDirectory']

/** Runtime-context entry name. */
const CONTEXT = 'working-directory:current'

/**
 * Register the required runtime-context entry `Current working directory: <JSON-quoted path>.` and the outermost
 * prompt-assembly listener that keeps it current. The path is the Session's directory or, while `ctx.toolExecHosts`
 * reports that the model cannot switch hosts, the directory of the execution host the Session selected, which is then
 * the Agent's only machine. Before each assembly for an Agent, the listener validates the Session's directory through
 * `ctx.workingDirectory.ensure`, which may commit a recovery; after the other listeners, it restores the entry with
 * literal text, so a transform cannot remove or replace it.
 * @param ctx - plugin context; its disposal removes both registrations and fails an assembly in progress with
 *   `WorkingDirectoryError` `WORKING_DIRECTORY_UNAVAILABLE`.
 */
export function apply(ctx: Context): void {
  const lifecycle = new AbortController()
  ctx.effect(() => () => {
    lifecycle.abort(new WorkingDirectoryError('working-directory context disposed', 'WORKING_DIRECTORY_UNAVAILABLE'))
  })
  const text = (agent: Agent): string => {
    let directory = ctx.workingDirectory.get(agent.session)
    // While the model cannot switch hosts, a selected execution host is the Agent's only machine.
    if (ctx.get('toolExecHosts')?.allowHostSwitch === false) directory = ctx.workingDirectory.host(agent.session)?.cwd ?? directory
    return `Current working directory: ${JSON.stringify(directory)}.`
  }
  ctx.systemPrompt.context({
    name: CONTEXT,
    order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
    required: true,
    interpolate: false,
    text: ({ agent }) => agent === undefined ? '' : text(agent),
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
