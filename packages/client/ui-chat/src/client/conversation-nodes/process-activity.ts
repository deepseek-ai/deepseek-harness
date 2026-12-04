/** Tool-category and live-detail interpretation owned by Chat grouping. */
import { reasoningText } from '../reasoning-text.ts'
import type { ToolArgs } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ProcessActivity, ProcessActivitySummary, RunningProcessActivity } from '../contract/process-groups.ts'
import type { ChatNode } from '../contract/chat-nodes.ts'
import { isRunningTool } from '../contract/chat-nodes.ts'
import type { ToolCallBlock } from '../contract/snapshot.ts'

function categorized(kind: RunningProcessActivity, names: readonly string[]): [string, RunningProcessActivity][] {
  return names.map(name => [name, kind])
}

/**
 * Category of each fixed tool name DSH registers or recorded Sessions contain, including names that keep the
 * generic `tools` category. A listed tool never shows its wire name as live detail. A spec requires every tool in
 * `docs/tool-catalog.md` to appear here; deployment-named tools, such as MCP tools, stay unlisted.
 */
export const KNOWN_TOOL_ACTIVITIES: ReadonlyMap<string, RunningProcessActivity> = new Map([
  ...categorized('read', ['read']),
  ...categorized('readImage', ['read_image']),
  ...categorized('search', ['grep', 'glob', 'cordis_inspect', 'cordis_package_inspect', 'cordis_runtime_inspect']),
  ...categorized('write', ['write']),
  ...categorized('edit', ['edit', 'apply_patch', 'str_replace_editor']),
  ...categorized('commands', [
    'bash', 'pwsh', 'exec_command', 'write_stdin', 'job_kill', 'job_list', 'job_output',
    'terminal_close', 'terminal_list', 'terminal_open', 'terminal_read', 'terminal_send', 'terminal_signal',
    'user_terminal_list', 'user_terminal_read',
  ]),
  ...categorized('code', ['run_code', 'cua_run_code']),
  ...categorized('webSearch', ['web_search']),
  ...categorized('webFetch', ['web_fetch']),
  ...categorized('subagents', [
    'subagent', 'subagent_fork', 'subagent_oar', 'list_subagent_models', 'list_agents', 'send_message',
    'session_send_message', 'interrupt_agent', 'wait_agent', 'spawn_teammate',
    'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  ]),
  ...categorized('plan', [
    'todo_write', 'create_goal', 'update_goal', 'get_goal', 'exit_plan_mode',
    'timeline_pull', 'timeline_read', 'timeline_reply', 'timeline_tasks', 'timeline_tree',
  ]),
  ...categorized('questions', ['ask_user_question', 'request_user_input']),
  ...categorized('tools', [
    'change_host', 'cordis_define', 'cordis_inspect_list', 'cordis_inspect_query', 'cordis_inspect_self', 'cordis_run', 'cordis_stop',
    'cordis_undefine', 'document_convert', 'document_recalculate', 'document_render', 'enter_worktree', 'exit_worktree',
    'im_history', 'im_members', 'im_read', 'im_read_file', 'im_read_image', 'im_reply', 'im_send', 'im_send_file',
    'list_mcp_resource_templates', 'list_mcp_resources', 'read_mcp_resource', 'list_session', 'list_workspace',
    'load_workspace_dependencies', 'lsp', 'plugin_manager', 'plugin_market', 'present', 'ralph', 'skill', 'workflow',
    'schedule_create', 'schedule_delete', 'schedule_edit', 'schedule_list', 'schedule_update', 'schedule_view',
    'session_event_read', 'session_event_search', 'session_event_trace', 'session_search', 'session_trace',
    'stagehand_act', 'stagehand_extract', 'stagehand_navigate', 'stagehand_observe', 'stagehand_screenshot', 'stagehand_tabs',
    // Registered only in structured subagent scopes, so the catalog spec cannot list it.
    'structured_output',
  ]),
])

function activity(name: string): RunningProcessActivity {
  const known = KNOWN_TOOL_ACTIVITIES.get(name)
  if (known !== undefined) return known
  if (name.endsWith('_inspect')) return 'search'
  if (name.startsWith('terminal_')) return 'commands'
  // Deployments name further delegation tools through `tool-subagent` config.
  if (name.startsWith('subagent_')) return 'subagents'
  return 'tools'
}

const LIVE_TOOL_DETAIL_MAX_CHARS = 160
const LIVE_TOOL_DETAIL_PREFIX_CHARS = 512
const LIVE_TOOL_DETAIL_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const LIVE_TOOL_DETAIL_KEYS = [
  'title', 'description', 'objective', 'task', 'task_name', 'name', 'question', 'questions', 'prompt', 'message',
  'command', 'cmd', 'queries', 'query', 'pattern', 'url', 'uri', 'file_path', 'path', 'target', 'action', 'status',
] as const

interface NormalizedDetail {
  readonly text: string
  readonly truncated: boolean
}

function normalizeLiveToolText(text: string): NormalizedDetail {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= LIVE_TOOL_DETAIL_MAX_CHARS) return { text: normalized, truncated: false }
  const chars: string[] = []
  for (const { segment } of LIVE_TOOL_DETAIL_SEGMENTER.segment(normalized)) {
    if (chars.length === LIVE_TOOL_DETAIL_MAX_CHARS) {
      return {
        text: `${chars.slice(0, LIVE_TOOL_DETAIL_MAX_CHARS - 1).join('').trimEnd()}…`,
        truncated: true,
      }
    }
    chars.push(segment)
  }
  return { text: normalized, truncated: false }
}

function normalizeLiveToolDetail(value: unknown): string {
  const text = typeof value === 'string'
    ? value
    : Array.isArray(value) && value.every(item => typeof item === 'string')
      ? value.join(', ')
      : ''
  return normalizeLiveToolText(text).text
}

function argumentTextDetail(args: ToolArgs, key: string): string | undefined {
  let limit = LIVE_TOOL_DETAIL_PREFIX_CHARS
  while (true) {
    let prefix = args.textPrefix(key, limit)
    if (prefix === undefined) return undefined
    const last = prefix.charCodeAt(prefix.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) {
      // The extra prefix read also observes a low surrogate arriving in a later delta.
      const extended = args.textPrefix(key, limit + 1) as string
      const next = extended.charCodeAt(prefix.length)
      if (next >= 0xdc00 && next <= 0xdfff) {
        prefix = extended
        limit++
      } else if (extended.length === prefix.length && !args.isSealed && !args.complete(key)) {
        prefix = prefix.slice(0, -1)
      }
    }
    const detail = normalizeLiveToolText(prefix)
    if (detail.truncated || !args.stringExceeds(key, limit)) return detail.text
    limit *= 2
  }
}

function questionDetail(value: unknown): string {
  if (!Array.isArray(value)) return ''
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const detail = normalizeLiveToolDetail(Reflect.get(item, 'question'))
    if (detail !== '') return detail
  }
  return ''
}

function liveReasoningDetail(nodes: readonly ChatNode[]): string {
  for (let nodeIndex = nodes.length - 1; nodeIndex >= 0; nodeIndex--) {
    const node = nodes[nodeIndex]
    if (node?.kind !== 'assistant-step' || node.data.status !== 'running') continue
    for (let blockIndex = node.data.blocks.length - 1; blockIndex >= 0; blockIndex--) {
      const block = node.data.blocks[blockIndex]
      if (block?.kind !== 'reasoning') continue
      const paragraphs = reasoningText(block.text).split(/\r?\n[\t ]*\r?\n/)
      for (let paragraphIndex = paragraphs.length - 1; paragraphIndex >= 0; paragraphIndex--) {
        const detail = normalizeLiveToolDetail(paragraphs[paragraphIndex]?.replaceAll('**', ''))
        if (detail !== '') return detail
      }
    }
  }
  return ''
}

/**
 * One-line task detail from the argument view, read the same way while the
 * arguments stream and after dispatch: the first detail key present with text
 * so far or a closed value. Without one, an unknown tool's name stands in once no
 * further field can arrive; a field still to come is not named early. A known tool
 * shows only its localized category, never its wire name.
 */
function liveToolDetail(name: string, args: ToolArgs): string {
  for (const key of LIVE_TOOL_DETAIL_KEYS) {
    if (!args.has(key)) continue
    const detail = key === 'questions'
      ? questionDetail(args.value(key))
      : argumentTextDetail(args, key) ?? normalizeLiveToolDetail(args.value(key))
    if (detail !== '') return detail
  }
  return args.closed() && !KNOWN_TOOL_ACTIVITIES.has(name) ? normalizeLiveToolDetail(name) : ''
}

/**
 * Rank categories by distinct call count, breaking ties by first appearance.
 * A group whose members are all Context reports one `context` category counting those members; Context beside other members adds no count.
 * @param nodes - process members, including recursive tools.
 * @returns all ranked categories and the latest running tool category and bounded task detail.
 */
export function processActivity(nodes: readonly ChatNode[]): ProcessActivitySummary {
  const counts = new Map<ProcessActivity, number>()
  const seen = new Set<string>()
  let running: RunningProcessActivity | undefined
  let runningDetail = ''
  let runningTime = -Infinity
  let preparing: boolean | undefined
  const visit = (tool: ToolCallBlock): void => {
    if (seen.has(tool.callId)) return
    seen.add(tool.callId)
    const call = isRunningTool(tool) ? tool : tool.call
    if (call !== null) {
      const kind = activity(call.name)
      if (isRunningTool(tool) && tool.time >= runningTime) {
        running = kind
        preparing = tool.phase === 'preparing'
        runningDetail = liveToolDetail(tool.name, tool.args)
        runningTime = tool.time
      }
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
    }
    for (const child of tool.subCalls) visit(child)
  }
  for (const node of nodes) {
    if (node.kind === 'tool-call') visit(node.data.root)
  }
  if (running === undefined) runningDetail = liveReasoningDetail(nodes)
  if (nodes.length > 0 && nodes.every(node => node.kind === 'context')) counts.set('context', nodes.length)
  return {
    counts: [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count),
    running,
    runningDetail,
    ...preparing ? { preparing: true } : {},
  }
}
