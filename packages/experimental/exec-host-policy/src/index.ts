/**
 * Tool execution hosts: selects an execution-host registry that offers the entries of the root a scope selects, native
 * tools or the PTC program entry, on the execution hosts of `ctx.execHosts`. A call runs only on a machine its
 * Session may use, which a Host plugin records through `ctx.execHostPolicy`. In the switch style, the Session's
 * recorded selection names the host and directory of its following calls, and `change_host` is offered to the model
 * of a Session that may use more than one machine; in the parameter style, each call names its host in an optional
 * argument; in the prefix style, each allowed host receives prefixed copies of the tools. Tools declaring
 * `host: 'bound'` run on the chosen host, and other tools fail there, except `'explicit'` and `'independent'` tools.
 * The registry offers whichever root the scope selects, including one that loads or reloads later.
 * @module @deepseek-ai/dsh-exec-host-policy
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-exec-host'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-session-projection'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import z from '@deepseek-ai/schemastery'
import { ExecHostAliases } from './aliases.ts'
import { ExecHostToolRegistry, hostNotAllowed, type AllowedOf, type ExecHostStyle, type TargetIn } from './style.ts'
import { ALLOWED_HOSTS_RECORD, ExecHostSelection, LOCAL_ONLY, type AllowedHost } from './selection.ts'
import { ExecHostPolicyService } from './service.ts'
import { ParameterStyle } from './parameter-style.ts'
import { PrefixStyle } from './prefix-style.ts'
import { SwitchStyle } from './switch-style.ts'
import { keepSessionsOnAllowedHosts, offerHostSwitching } from './switching.ts'

export { ExecHostAliasConflictError } from './aliases.ts'
export type { ExecHostAlias } from './aliases.ts'
export { HostNotAllowedError, WorktreeSessionError } from './selection.ts'
export type { AllowedHost, AllowedHostsRecord } from './selection.ts'
export { ExecHostSelectionError, ExecHostPolicyService } from './service.ts'

/** Cordis plugin name. */
export const name = 'exec-host-policy'
/**
 * Tool registration, execution hosts, the selection projection, the prompt context, the local directory each
 * selection keeps, and the filesystem that resolves a requested local directory.
 */
export const inject = ['tools', 'execHosts', 'sessionProjections', 'systemPrompt', 'workingDirectory', 'fs']

/** Execution-host style and host names. */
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
}

/** Loader configuration and defaults. */
export const Config: z<Partial<Config>, Config> = z.object({
  style: z.union(['switch', 'parameter', 'prefix'] as const).default('switch'),
  parameter: z.string().min(1).default('host'),
  separator: z.string().min(1).default('_'),
  localAlias: z.string().min(1).default('local'),
})

/**
 * Select the execution-host registry of the mounting scope, with the selection projection and the
 * `ctx.execHostPolicy` service. The switch style also registers the host tools and the selected-host prompt
 * context, which only an Agent whose Session may use more than one machine sees.
 * @param ctx - context owning the root selection, registrations, and their lifetime.
 * @param config - style and host names.
 * @returns once the execution-host registry is selected.
 * @throws ToolCompositionError when the style cannot offer the selected root's entries.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const aliases = new ExecHostAliases(ctx.execHosts, config.localAlias)
  const selection = await ExecHostSelection.register(ctx)
  const allowed: AllowedOf = exec => exec.agent === undefined ? LOCAL_ONLY : selection.allowed(exec.agent.session)
  const target: TargetIn = (exec, id) => {
    /* v8 ignore next -- only a call of an Agent names an execution host */
    if (exec.agent === undefined) return { id }
    const cwd = selection.cwd(exec.agent.session, id)
    /* v8 ignore next -- every caller resolves the host among the Session's allowed hosts, which give it a directory */
    if (!selection.allows(exec.agent.session, id) || cwd === undefined) throw hostNotAllowed(aliases, selection.allowed(exec.agent.session), id, '')
    return { id, cwd }
  }
  new ExecHostPolicyService(ctx, aliases, selection, ctx.workingDirectory)
  keepSessionsOnAllowedHosts(ctx, aliases, selection)
  let style: ExecHostStyle
  switch (config.style) {
    case 'switch':
      // A program call inherits the target of its run_code call, so a selection inside the program applies later.
      style = new SwitchStyle((exec) => {
        if (exec.agent === undefined) return undefined
        const { session } = exec.agent
        const selected = selection.selected(session)
        if (selection.allows(session, selected?.id)) return selected
        const hosts = selection.allowed(session)
        throw hostNotAllowed(aliases, hosts, selected?.id, hosts.length > 1 ? 'Select one with change_host.' : '')
      })
      offerHostSwitching(ctx, aliases, selection, allowed)
      break
    case 'parameter':
      style = new ParameterStyle(aliases, { parameter: config.parameter }, target, allowed)
      break
    case 'prefix': {
      // A scope that is a live Agent sees the prefixed copies of its Session's hosts.
      const allowedIn = (scope: ScopeKey | undefined): readonly AllowedHost[] => {
        const agent = ctx.get('agents')?.list().find(live => live === scope)
        return agent === undefined ? LOCAL_ONLY : selection.allowed(agent.session)
      }
      style = new PrefixStyle(aliases, { separator: config.separator }, target, allowed, allowedIn)
      // The prefixed entries follow the registered execution hosts and each Session's allowed hosts.
      ctx.on('exec-hosts/change', () => { ctx.emit('tools/change') })
      ctx.on('session/event', (_session, event) => {
        if (pluginRecordOf(event)?.type === ALLOWED_HOSTS_RECORD) ctx.emit('tools/change')
      })
      break
    }
  }

  ctx.tools.setHosts(new ExecHostToolRegistry(style))
}
