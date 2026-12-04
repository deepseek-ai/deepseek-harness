/**
 * Hard-coded grouping of the built-in tools into activities, and the activity a program call's
 * sub-calls share. The program call's header row names that activity.
 */
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'

/**
 * What a group of related tools does; each has a `tool.activity.*` title and a header-row icon.
 * Every built-in tool that has no activity here leaves the program call untitled, which shows the
 * generic "Tool call" row instead.
 */
export type SubCallActivity = 'read' | 'search' | 'edit' | 'commands' | 'web' | 'agents' | 'plan' | 'questions'
  | 'tasks' | 'sessions' | 'computer' | 'browser' | 'messages' | 'skills' | 'deliverables' | 'plugins' | 'workflows'

/** Wire tool name -> activity, for the tools with a fixed name. */
const TOOL_ACTIVITIES: Record<string, SubCallActivity> = {
  read: 'read',
  read_image: 'read',
  grep: 'search',
  glob: 'search',
  lsp: 'search',
  write: 'edit',
  edit: 'edit',
  apply_patch: 'edit',
  str_replace_editor: 'edit',
  document_render: 'edit',
  document_convert: 'edit',
  document_recalculate: 'edit',
  // Earlier names of the document tools, in older Sessions.
  office_render: 'edit',
  office_convert: 'edit',
  office_recalculate: 'edit',
  bash: 'commands',
  pwsh: 'commands',
  exec_command: 'commands',
  write_stdin: 'commands',
  terminal_open: 'commands',
  terminal_read: 'commands',
  terminal_send: 'commands',
  terminal_list: 'commands',
  terminal_signal: 'commands',
  terminal_close: 'commands',
  user_terminal_list: 'commands',
  user_terminal_read: 'commands',
  run_code: 'commands',
  cua_run_code: 'commands',
  web_search: 'web',
  web_fetch: 'web',
  subagent: 'agents',
  list_subagent_models: 'agents',
  list_agents: 'agents',
  send_message: 'agents',
  session_send_message: 'agents',
  interrupt_agent: 'agents',
  wait_agent: 'agents',
  spawn_teammate: 'agents',
  todo_write: 'plan',
  create_goal: 'plan',
  get_goal: 'plan',
  update_goal: 'plan',
  exit_plan_mode: 'plan',
  team_task_create: 'plan',
  team_task_get: 'plan',
  team_task_update: 'plan',
  team_task_list: 'plan',
  timeline_pull: 'plan',
  timeline_read: 'plan',
  timeline_reply: 'plan',
  timeline_tasks: 'plan',
  timeline_tree: 'plan',
  ask_user_question: 'questions',
  request_user_input: 'questions',
  schedule_create: 'tasks',
  schedule_list: 'tasks',
  schedule_view: 'tasks',
  schedule_edit: 'tasks',
  schedule_delete: 'tasks',
  schedule_update: 'tasks',
  job_list: 'tasks',
  job_output: 'tasks',
  job_kill: 'tasks',
  session_event_read: 'sessions',
  session_event_search: 'sessions',
  session_event_trace: 'sessions',
  session_search: 'sessions',
  session_trace: 'sessions',
  list_session: 'sessions',
  list_workspace: 'sessions',
  cua: 'computer',
  stagehand_act: 'browser',
  stagehand_extract: 'browser',
  stagehand_navigate: 'browser',
  stagehand_observe: 'browser',
  stagehand_screenshot: 'browser',
  stagehand_tabs: 'browser',
  im_history: 'messages',
  im_members: 'messages',
  im_read: 'messages',
  im_read_file: 'messages',
  im_read_image: 'messages',
  im_reply: 'messages',
  im_send: 'messages',
  im_send_file: 'messages',
  skill: 'skills',
  present: 'deliverables',
  plugin_manager: 'plugins',
  plugin_market: 'plugins',
  cordis_define: 'plugins',
  cordis_run: 'plugins',
  cordis_stop: 'plugins',
  cordis_undefine: 'plugins',
  cordis_inspect: 'plugins',
  cordis_inspect_list: 'plugins',
  cordis_inspect_query: 'plugins',
  cordis_inspect_self: 'plugins',
  cordis_package_inspect: 'plugins',
  cordis_runtime_inspect: 'plugins',
  workflow: 'workflows',
  ralph: 'workflows',
}

function toolActivity(toolName: string): SubCallActivity | undefined {
  if (Object.hasOwn(TOOL_ACTIVITIES, toolName)) return TOOL_ACTIVITIES[toolName]
  // Each subagent preset registers its own `subagent_<preset>` tool.
  if (toolName.startsWith('subagent_')) return 'agents'
  return undefined
}

/**
 * Name the one activity every sub-call of a program call belongs to.
 * @param subCalls - The program call's direct sub-calls, in any stage.
 * @returns That activity; undefined when the sub-calls belong to different activities, when one
 * of them is a tool without an activity, or when there are none.
 */
export function sharedSubCallActivity(subCalls: readonly ToolCallBlock[]): SubCallActivity | undefined {
  let shared: SubCallActivity | undefined
  for (const subCall of subCalls) {
    const activity = toolActivity(subCall.name)
    if (activity === undefined || (shared !== undefined && activity !== shared)) return undefined
    shared = activity
  }
  return shared
}
