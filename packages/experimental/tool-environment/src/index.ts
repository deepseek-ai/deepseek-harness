/**
 * Tool environments: selects an environment registry that offers the entries of the root a scope selects, native
 * tools or the PTC program entry, in the execution environments of `ctx.environments`. In the switch style, the
 * Session's recorded selection names the host and directory of its following calls, which `change_host` offers to
 * the model only when configured and a Host plugin may record through `ctx.toolEnvironments`; in the parameter
 * style, each call names its host in an optional argument; in the prefix style, each host receives prefixed
 * copies of the tools. Tools declaring `environment: 'bound'` run on the chosen host, and other tools fail there,
 * except `'explicit'` and `'independent'` tools. The registry offers whichever root the scope selects,
 * including one that loads or reloads later.
 * @module @deepseek-ai/dsh-tool-environment
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-environment'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'
import z from '@deepseek-ai/schemastery'
import { EnvironmentAliases } from './aliases.ts'
import { changeHostTool, directorySchema, resolveDirectory } from './change-host.ts'
import { listHostTool } from './list-host.ts'
import { EnvironmentToolRegistry, type EnvironmentStyle, type TargetIn } from './style.ts'
import { EnvironmentSelection } from './selection.ts'
import { ToolEnvironmentService } from './service.ts'
import { ParameterStyle } from './parameter-style.ts'
import { PrefixStyle } from './prefix-style.ts'
import { SwitchStyle } from './switch-style.ts'

export { EnvironmentAliasConflictError } from './aliases.ts'
export type { EnvironmentAlias } from './aliases.ts'
export { WorktreeSessionError } from './selection.ts'
export {
  ToolEnvironmentSelectionError, ToolEnvironmentService,
  type ToolEnvironmentHost, type ToolEnvironmentSelection,
} from './service.ts'

/** Cordis plugin name. */
export const name = 'tool-environment'
/** Tool registration, environments, the selection projection, the prompt context, and the local directory each selection keeps. */
export const inject = ['tools', 'environments', 'sessionProjections', 'systemPrompt', 'workingDirectory']

/** Environment style, host names, and whether the model may switch hosts. */
export interface Config {
  /**
   * How the model chooses an environment. `switch`: the `change_host` tool selects the environment of the
   * following calls. `parameter`: bound tools take an optional parameter naming the environment. `prefix`:
   * each environment receives a copy of every bound tool under a prefixed name.
   */
  style: 'switch' | 'parameter' | 'prefix'
  /** Name of the environment parameter of the `parameter` style. */
  parameter: string
  /** Separator between environment name and tool name in the `prefix` style. */
  separator: string
  /** Name the model uses for the local environment. */
  localAlias: string
  /**
   * Whether the switch style offers `list_host` and `change_host` to the model. False by default: the model then
   * runs every call on the locally selected host, and only a Host plugin selects another one through `ctx.toolEnvironments`.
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
 * Select the environment registry of the mounting scope, with the selection projection. In the switch style,
 * `allowHostSwitch` enables both `change_host` and the selected-host prompt context.
 * @param ctx - context owning the root selection, registrations, and their lifetime.
 * @param config - style, host names, and whether the model can switch hosts.
 * @returns once the environment registry is selected.
 * @throws ToolCompositionError when the style cannot offer the selected root's entries.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const aliases = new EnvironmentAliases(ctx.environments, config.localAlias)
  const selection = await EnvironmentSelection.register(ctx)
  const target: TargetIn = (exec, id) => {
    const cwd = exec.agent === undefined ? undefined : selection.cwd(exec.agent.session, id)
    return cwd === undefined ? { id } : { id, cwd }
  }
  let style: EnvironmentStyle
  switch (config.style) {
    case 'switch':
      // A program call inherits the target of its run_code call, so a selection inside the program applies later.
      style = new SwitchStyle(exec => exec.agent === undefined ? undefined : selection.selected(exec.agent.session))
      if (config.allowHostSwitch) ctx.tools.register(listHostTool(aliases))
      // The model switches hosts only when configured; a Host plugin records a selection through the service.
      const resolve = ctx.environments.define(resolveDirectory, { result: directorySchema })
      new ToolEnvironmentService(ctx, ctx.environments, aliases, selection, ctx.workingDirectory, resolve)
      if (!config.allowHostSwitch) break
      ctx.tools.register(changeHostTool(ctx.environments, aliases, selection, ctx.workingDirectory))
      ctx.systemPrompt.context({
        name: 'tool-environment:current',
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

  ctx.tools.setEnvironments(new EnvironmentToolRegistry(style))
  // Environment registrations can change prefix-style entries.
  if (config.style === 'prefix') ctx.on('environments/change', () => { ctx.emit('tools/change') })
}
