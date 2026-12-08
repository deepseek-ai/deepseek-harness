/**
 * Tool execution hosts: selects an execution-host registry that offers the entries of the root a scope selects, native
 * tools or the PTC program entry, on the execution hosts of `ctx.execHosts`. In the switch style, the
 * Session's recorded selection names the host and directory of its following calls, which `change_host` offers to
 * the model only when configured and a Host plugin may record through `ctx.toolExecHosts`; in the parameter
 * style, each call names its host in an optional argument; in the prefix style, each host receives prefixed
 * copies of the tools. Tools declaring `host: 'bound'` run on the chosen host, and other tools fail there,
 * except `'explicit'` and `'independent'` tools. The registry offers whichever root the scope selects,
 * including one that loads or reloads later.
 * @module @deepseek-ai/dsh-tool-exec-host
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-exec-host'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'
import z from '@deepseek-ai/schemastery'
import { ExecHostAliases } from './aliases.ts'
import { changeHostTool, directorySchema, resolveDirectory } from './change-host.ts'
import { listHostTool } from './list-host.ts'
import { ExecHostToolRegistry, type ExecHostStyle, type TargetIn } from './style.ts'
import { ExecHostSelection } from './selection.ts'
import { ToolExecHostService } from './service.ts'
import { ParameterStyle } from './parameter-style.ts'
import { PrefixStyle } from './prefix-style.ts'
import { SwitchStyle } from './switch-style.ts'

export { ExecHostAliasConflictError } from './aliases.ts'
export type { ExecHostAlias } from './aliases.ts'
export { WorktreeSessionError } from './selection.ts'
export {
  ToolExecHostSelectionError, ToolExecHostService,
  type ToolExecHost, type ToolExecHostSelection,
} from './service.ts'

/** Cordis plugin name. */
export const name = 'tool-exec-host'
/** Tool registration, execution hosts, the selection projection, the prompt context, and the local directory each selection keeps. */
export const inject = ['tools', 'execHosts', 'sessionProjections', 'systemPrompt', 'workingDirectory']

/** Execution-host style, host names, and whether the model may switch hosts. */
export interface Config {
  /**
   * How the model chooses an execution host. `switch`: the `change_host` tool selects the host of the
   * following calls. `parameter`: bound tools take an optional parameter naming the host. `prefix`:
   * each execution host receives a copy of every bound tool under a prefixed name.
   */
  style: 'switch' | 'parameter' | 'prefix'
  /** Name of the host parameter of the `parameter` style. */
  parameter: string
  /** Separator between execution host name and tool name in the `prefix` style. */
  separator: string
  /** Name the model uses for the local host. */
  localAlias: string
  /**
   * Whether the switch style offers `list_host` and `change_host`, shows the selected host in the model's runtime context,
   * and names the host of instruction and skill paths. Without it, a selected execution host is the model's only
   * machine. False by default; a Host plugin can still select the host through `ctx.toolExecHosts`.
   */
  allowHostSwitch: boolean
}

/** Loader configuration and defaults. */
export const Config: z<Partial<Config>, Config> = z.object({
  style: z.union(['switch', 'parameter', 'prefix'] as const).default('switch'),
  parameter: z.string().min(1).default('host'),
  separator: z.string().min(1).default('_'),
  localAlias: z.string().min(1).default('local'),
  allowHostSwitch: z.boolean().default(false),
})

/** Runtime-context placement: directly after the working directory it qualifies. */
const CONTEXT_ORDER_OFFSET = 1

/**
 * Select the execution-host registry of the mounting scope, with the selection projection. The switch style describes
 * the selected host to model context as the model's only machine, or, with `allowHostSwitch`, as one of named hosts,
 * and then also enables the host tools and the selected-host prompt context.
 * @param ctx - context owning the root selection, registrations, and their lifetime.
 * @param config - style, host names, and whether the model can switch hosts.
 * @returns once the execution-host registry is selected.
 * @throws ToolCompositionError when the style cannot offer the selected root's entries.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const aliases = new ExecHostAliases(ctx.execHosts, config.localAlias)
  const selection = await ExecHostSelection.register(ctx)
  const target: TargetIn = (exec, id) => {
    const cwd = exec.agent === undefined ? undefined : selection.cwd(exec.agent.session, id)
    return cwd === undefined ? { id } : { id, cwd }
  }
  let style: ExecHostStyle
  switch (config.style) {
    case 'switch':
      // A program call inherits the target of its run_code call, so a selection inside the program applies later.
      style = new SwitchStyle(exec => exec.agent === undefined ? undefined : selection.selected(exec.agent.session))
      if (config.allowHostSwitch) ctx.tools.register(listHostTool(aliases))
      // The model switches hosts only when configured; a Host plugin records a selection through the service.
      const resolve = ctx.execHosts.define(resolveDirectory, { result: directorySchema })
      new ToolExecHostService(ctx, ctx.execHosts, aliases, selection, ctx.workingDirectory, resolve)
      ctx.workingDirectory.describeHosts(config.allowHostSwitch ? { kind: 'named', local: config.localAlias } : { kind: 'single' })
      if (!config.allowHostSwitch) break
      ctx.tools.register(changeHostTool(ctx.execHosts, aliases, selection, ctx.workingDirectory))
      ctx.systemPrompt.context({
        name: 'tool-exec-host:current',
        order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY') + CONTEXT_ORDER_OFFSET,
        required: true,
        interpolate: false,
        text: ({ agent }) => {
          if (agent === undefined) return ''
          const selected = selection.selected(agent.session)
          // Stated also for the local host, so a selection that ended without change_host is visible.
          if (selected === undefined) return `Tool calls run on the local machine, host ${JSON.stringify(aliases.localAlias)}.`
          const { alias, displayName } = aliases.describe(selected.id)
          return [
            `Tool calls run on host ${JSON.stringify(alias)} (${displayName}) in directory ${JSON.stringify(selected.cwd)}; relative paths resolve against that directory.`,
            `The working directory applies to host ${JSON.stringify(aliases.localAlias)}.`,
            'Tools that do not support this host fail.',
          ].join(' ')
        },
      })
      break
    case 'parameter':
      style = new ParameterStyle(aliases, { parameter: config.parameter }, target)
      break
    case 'prefix':
      style = new PrefixStyle(aliases, { separator: config.separator }, target)
      break
  }

  ctx.tools.setHosts(new ExecHostToolRegistry(style))
  // Execution host registrations can change prefix-style entries.
  if (config.style === 'prefix') ctx.on('exec-hosts/change', () => { ctx.emit('tools/change') })
}
