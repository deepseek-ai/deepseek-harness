/**
 * Safe calls: tool calls that run without a review. A response skips review
 * only when every call in it is safe. The lists name DSH's built-in tools and
 * must follow changes to them; anything this module can't decide is reviewed.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import { parsePatch } from '@deepseek-ai/dsh-fs-patch'
import type { ToolCallBlock } from '@deepseek-ai/dsh-llm'
import { writableRoots } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'

/**
 * Tools that only read files or the harness's own state, safe on any path.
 * Reading on the user's machine is not a harm; sending data out is, and none of these can.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  // Files.
  'read', 'read_image', 'glob', 'grep',
  // Goal, jobs, schedules, team tasks and agents of this harness.
  'get_goal', 'job_list', 'job_output', 'schedule_list', 'schedule_view', 'team_task_get', 'team_task_list',
  'list_agents', 'list_subagent_models',
  // Terminal output the agent or the user already has open.
  'terminal_list', 'terminal_read', 'user_terminal_list', 'user_terminal_read',
  // Recorded Sessions.
  'session_event_read', 'session_event_search', 'session_event_trace', 'session_search', 'session_trace',
  // The agent's own todo list, and questions to the user.
  'todo_write', 'ask_user_question',
])

/** Tools that write files, safe when every target is writable under workspace-write. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])

/** Whether a parsed value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Paths one write-tool call would write, or undefined when it can't be told,
 * the call deletes a file, or it is not a write.
 */
function writeTargets(name: string, args: Record<string, unknown>): string[] | undefined {
  switch (name) {
    case 'write':
    case 'edit':
      return typeof args['file_path'] === 'string' ? [args['file_path']] : undefined
    case 'str_replace_editor':
      if (typeof args['path'] !== 'string') return undefined
      // `view` only reads.
      return args['command'] === 'view' ? [] : [args['path']]
    case 'apply_patch': {
      if (typeof args['input'] !== 'string') return undefined
      let operations
      try {
        operations = parsePatch(args['input'])
      } catch {
        // An invalid patch fails in the tool; the reviewer decides the call.
        return undefined
      }
      // Deleting a file destroys data; deletions are reviewed.
      if (operations.some(operation => operation.kind === 'delete')) return undefined
      return operations.flatMap(operation => operation.kind === 'update' && operation.moveTo !== undefined
        ? [operation.path, operation.moveTo]
        : [operation.path])
    }
    /* v8 ignore next 2 -- only WRITE_TOOLS names reach this switch. */
    default:
      return undefined
  }
}

/**
 * The roots workspace-write grants, as targets of the Session's filesystem.
 * `hostRoots` are paths of the harness host; a filesystem that cannot map one,
 * such as a remote one, writes somewhere those roots do not describe.
 * @param fs - the filesystem the write tools use.
 * @param hostRoots - canonical writable roots on the harness host.
 * @param signal - cancellation for path resolution.
 * @returns the root targets, or undefined when a root is not a path of `fs`.
 */
async function rootTargets(fs: FileSystem, hostRoots: readonly string[], signal: AbortSignal): Promise<FsTarget[] | undefined> {
  const targets: FsTarget[] = []
  for (const root of hostRoots) {
    const path = fs.processPathFromHostPath(root)
    if (path === undefined) return undefined
    targets.push(await fs.resolve(path, { signal }))
  }
  return targets
}

/**
 * Decide whether every call of one response may run without review.
 * @param ctx - Host context; uses the tools, filesystem, working-directory and sandbox-policy services when present.
 * @param agent - the reviewed agent.
 * @param calls - the response's tool calls, in order.
 * @param signal - cancellation for path resolution.
 * @returns true only when every call is safe.
 */
export async function allCallsSafe(
  ctx: Context,
  agent: Agent,
  calls: readonly ToolCallBlock[],
  signal: AbortSignal,
): Promise<boolean> {
  let roots: FsTarget[] | undefined
  for (const call of calls) {
    let args: unknown
    try {
      args = JSON.parse(call.arguments === '' ? '{}' : call.arguments)
    } catch {
      return false
    }
    if (!isRecord(args)) return false
    // An escalation request is never routine.
    if (args['sandbox_permissions'] !== undefined) return false
    if (READ_ONLY_TOOLS.has(call.name)) continue
    if (!WRITE_TOOLS.has(call.name)) return false
    const targets = writeTargets(call.name, args)
    if (targets === undefined) return false
    if (targets.length === 0) continue
    // A write targeting a non-local execution host writes outside the harness host's writable roots.
    const definition = ctx.get('tools')?.get(call.name, agent)
    if (definition?.resolveHost !== undefined) {
      try {
        if (definition.resolveHost(args, { callId: call.id, name: call.name, arguments: args, agent, signal }) !== undefined) return false
      } catch {
        return false
      }
    }
    const fs = ctx.get('fs')
    const policy = ctx.get('sandboxPolicy')
    const workingDirectory = ctx.get('workingDirectory')
    if (fs === undefined || policy === undefined || workingDirectory === undefined) return false
    try {
      // Ensuring first lets the policy read a working directory that was just restored.
      const cwd = await workingDirectory.ensure(agent, signal)
      // The same roots workspace-write grants this Session's file tools. A root this
      // host cannot validate only means the shortcut cannot decide; the reviewer can.
      roots ??= await rootTargets(fs, writableRoots(policy.resolve({ session: agent.session, mode: 'workspace-write' })), signal)
      if (roots === undefined) return false
      for (const path of targets) {
        const target = await fs.resolve(path, { cwd, signal })
        if (!roots.some(root => fs.contains(root, target))) return false
      }
    } catch (error: unknown) {
      if (signal.aborted) throw error
      // A root or path this host cannot resolve fails in the tool; the reviewer decides the call.
      return false
    }
  }
  return true
}
