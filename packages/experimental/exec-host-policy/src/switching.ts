/**
 * The switch style's model-facing switching: `list_host` and `change_host`, offered only to the Agents whose Session
 * may use more than one machine, and the runtime context that names the selected host for them. Also the rule of
 * every style that keeps a Session's calls and local directory on a machine it may use.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolHostId } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-exec-host'
import type {} from '@deepseek-ai/dsh-fs'
import type { Session } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { ExecHostAliases } from './aliases.ts'
import { CHANGE_HOST_NAME, changeHostTool } from './change-host.ts'
import { LIST_HOST_NAME, listHostTool } from './list-host.ts'
import { ALLOWED_HOSTS_RECORD, HostNotAllowedError, type AllowedHost, type ExecHostSelection } from './selection.ts'
import { hostNotAllowed, type AllowedOf } from './style.ts'

/** Runtime-context placement: directly after the working directory it qualifies. */
const CONTEXT_ORDER_OFFSET = 1

/**
 * Register `list_host`, `change_host`, and the selected-host runtime context, each for the Agents whose Session may
 * use more than one machine. An Agent whose Session may use one machine sees neither tool, so model context treats
 * that machine as its only one.
 * @param ctx - context owning the registrations and the per-Agent restrictions.
 * @param aliases - names of the machines.
 * @param selection - the allowed hosts and the selection of each Session.
 * @param allowed - the machines a call may run on.
 */
export function offerHostSwitching(ctx: Context, aliases: ExecHostAliases, selection: ExecHostSelection, allowed: AllowedOf): void {
  ctx.tools.register(listHostTool(aliases, allowed))
  ctx.tools.register(changeHostTool(ctx.execHosts, aliases, selection, ctx.workingDirectory))

  /** The restriction that hides both tools from each Agent whose Session may use one machine. */
  const masks = new Map<Agent, () => void>()
  const sync = (agent: Agent): void => {
    const lift = masks.get(agent)
    if (selection.severalMachines(agent.session)) {
      masks.delete(agent)
      lift?.()
    } else if (lift === undefined) {
      masks.set(agent, agent.ctx.tools.restrict({ deny: [LIST_HOST_NAME, CHANGE_HOST_NAME] }))
    }
  }
  for (const agent of ctx.get('agents')?.list() ?? []) sync(agent)
  ctx.on('agent/created', ({ agent }) => {
    sync(agent)
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const lift = masks.get(agent)
    masks.delete(agent)
    lift?.()
  })
  ctx.on('session/event', (session, event) => {
    if (pluginRecordOf(event)?.type !== ALLOWED_HOSTS_RECORD) return
    const agent = ctx.get('agents')?.get(session.id)
    // A Session without a registered Agent is restricted when its Agent is created.
    if (agent?.session === session) sync(agent)
  })
  ctx.effect(() => () => {
    for (const lift of masks.values()) lift()
    masks.clear()
  }, 'exec-host-policy.host-tool-masks')

  ctx.systemPrompt.context({
    name: 'exec-host-policy:current',
    order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY') + CONTEXT_ORDER_OFFSET,
    required: true,
    interpolate: false,
    text: ({ agent }) => {
      if (agent === undefined || !selection.severalMachines(agent.session)) return ''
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
}

/**
 * Keep each Session's calls and local directory on a machine it may use. A request that names a host selects that
 * machine: an allowed one passes, and one the Session may not use is refused. A request that names no host selects
 * the local machine when it moves the directory, so a Session that may not use the local machine refuses such a
 * move and passes a request that moves nothing. Two directories are the same when both resolve to one path under
 * any spelling, so `'.'`, a symbolic link, a trailing separator, or a `..` segment that names the directory the
 * Session is in is not a move. An Agent that the Host's Agent registry does not hold is exempt: its creator places
 * it, as the subagent runtime does for a child. A Host without an Agent registry exempts none.
 * @param ctx - context owning the listener.
 * @param aliases - names of the machines, for the refusal.
 * @param selection - the allowed hosts and the selection of each Session.
 */
export function keepSessionsOnAllowedHosts(ctx: Context, aliases: ExecHostAliases, selection: ExecHostSelection): void {
  /** Whether a requested path names another directory than the one the Session is in, as the service resolves it. */
  const moves = async (session: Session, path: string, signal: AbortSignal): Promise<boolean> => {
    const current = ctx.workingDirectory.get(session)
    // An empty path is no move; the working-directory service reports it as invalid.
    if (path === '') return false
    // A path that cannot be resolved rejects the access with the error the service's own resolution reports.
    const requested = ctx.fs.processPath(await ctx.fs.resolve(path, { cwd: current, signal }))
    try {
      return ctx.fs.processPath(await ctx.fs.resolve(current, { signal })) !== requested
    } catch {
      // A recorded directory that cannot be resolved names no directory the request could match.
      signal.throwIfAborted()
      return true
    }
  }
  ctx.on('working-directory/access', async ({ agent, path, signal, host }, next) => {
    const { session } = agent
    // An Agent that the registry does not hold is being placed by its creator, which chooses its host.
    const agents = ctx.get('agents')
    if (agents !== undefined && agents.get(session.id) !== agent) return await next()
    if (host === null && !selection.allows(session, undefined)) {
      throw hostNotAllowed(aliases, selection.allowed(session), undefined, '')
    }
    if (host !== undefined && host !== null && !selection.allows(session, host.id)) {
      throw hostNotAllowed(aliases, selection.allowed(session), brandString<ToolHostId>(host.id), '')
    }
    if (host === undefined && path !== null && !selection.allows(session, undefined) && await moves(session, path, signal)) {
      throw movedLocalDirectory(aliases, selection.allowed(session))
    }
    return await next()
  })
}

/**
 * Refuse a move of the Session's local directory, which selects the local machine the Session may not use.
 * @param aliases - names of the machines.
 * @param allowed - the machines the Session may use.
 * @returns the refusal, which names the allowed machines or reports that none of them is registered.
 */
function movedLocalDirectory(aliases: ExecHostAliases, allowed: readonly AllowedHost[]): HostNotAllowedError {
  const change = 'The local directory of this session cannot change: its tool calls cannot run on the local machine.'
  if (aliases.list(allowed).length === 0) return new HostNotAllowedError(`${change} None of its allowed hosts is available.`)
  return new HostNotAllowedError(`${change} Allowed hosts: ${aliases.names(allowed)}.`)
}
