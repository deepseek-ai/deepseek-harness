/**
 * The switch style's model-facing switching: `list_host` and `change_host`, offered only to the Agents whose Session
 * may use more than one machine, and the runtime context that names the selected host for them. Also the rule of
 * every style that keeps a Session on a host it may use when its local directory moves.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-exec-host'
import type {} from '@deepseek-ai/dsh-fs'
import type { Session } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { ExecHostAliases } from './aliases.ts'
import { CHANGE_HOST_NAME, changeHostTool } from './change-host.ts'
import { LIST_HOST_NAME, listHostTool } from './list-host.ts'
import { ALLOWED_HOSTS_RECORD, HostNotAllowedError, type ExecHostSelection } from './selection.ts'
import type { AllowedOf } from './style.ts'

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
    if (selection.allowed(agent.session).length > 1) {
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
      if (agent === undefined || selection.allowed(agent.session).length <= 1) return ''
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
 * Keep each Session on a machine it may use when its local directory moves: a move that names no host selects
 * the local machine, so a Session that may not use it refuses a move a caller requests, and returns to its host
 * after the working-directory service restored a directory that disappeared. The request does not carry the host
 * of a move, so a move that names one is refused as well. A request that names the directory the Session is in,
 * under any spelling the filesystem resolves to it, moves nothing and is not refused. An Agent that is not
 * registered yet is exempt: its creator places it, as the subagent runtime does for a child.
 * @param ctx - context owning the listener.
 * @param aliases - names of the machines, for the refusal.
 * @param selection - the allowed hosts and the selection of each Session.
 */
export function keepSessionsOnAllowedHosts(ctx: Context, aliases: ExecHostAliases, selection: ExecHostSelection): void {
  /** Whether a requested path names another directory than the one the Session is in, as the service resolves it. */
  const moves = async (session: Session, path: string, signal: AbortSignal): Promise<boolean> => {
    const current = ctx.workingDirectory.get(session)
    let requested: string
    try {
      requested = ctx.fs.processPath(await ctx.fs.resolve(path, { cwd: current, signal }))
    } catch {
      // The working-directory service resolves the path again and reports why it cannot.
      return false
    }
    return requested !== current
  }
  ctx.on('working-directory/access', async ({ agent, path, signal }, next) => {
    const { session } = agent
    if (selection.allows(session, undefined) || ctx.get('agents')?.get(session.id) !== agent) return await next()
    if (path !== null && await moves(session, path, signal)) {
      throw new HostNotAllowedError(`The local directory of this session cannot change: its tool calls cannot run on the local machine. Allowed hosts: ${aliases.names(selection.allowed(session))}.`)
    }
    const selected = selection.selected(session)
    const directory = await next()
    // While the list still lacks the local machine and holds the earlier host, an access that selected the local
    // machine, as the restore of a directory that disappeared does, returns the Session to that host. A writer that
    // replaced the list or the host meanwhile keeps its choice.
    if (selected !== undefined && selection.selected(session) === undefined
      && !selection.allows(session, undefined) && selection.allows(session, selected.id)) {
      selection.select(session, ctx.workingDirectory.get(session), { host: selected.id, cwd: selected.cwd })
    }
    return directory
  })
}
