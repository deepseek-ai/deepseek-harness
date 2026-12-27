/** Each scenario is recorded through the listed npm CLI. The reader consumes the original files. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { Call, WebPage } from './model.ts'
import { mechanisms } from './mechanisms.ts'
import type { Setup } from './fixtures.ts'
import { integrations } from './integrations.ts'
import { mixedCases } from './fuzz.ts'
import type { Delegate } from './providers.ts'

/** Intentions checked against the writer's persisted calls, events and workspace. */
export interface Scenario {
  version: string
  format: 0 | 2 | 3 | 4
  name: string
  task: string
  calls: Call[]
  /** Simultaneous tool requests in the opening model response. */
  parallel?: number
  errors?: string[]
  events?: string[]
  files?: Record<string, string | Buffer>
  expected?: Record<string, string>
  live?: boolean
  /** Earlier headless profiles selected code execution through DSH_TOOLS_MODE. */
  toolMode?: 'code' | 'ptc' | 'both'
  preset?: 'standard' | 'minimal' | 'cordis' | 'chat' | 'code' | 'ptc'
  selectPreset?: Scenario['preset']
  profile?: 'web' | 'sdk-preset' | 'sdk-minimal' | 'sdk' | 'acp'
  plugins?: string[]
  setup?: Setup
  page?: WebPage
  fullAccess?: boolean
  model?: string
  peer?: string
  branch?: 'fork' | 'side' | 'rewind'
  retracted?: string
  delegate?: Delegate
  auto?: boolean
  approval?: 'rejected' | 'cancelled'
  fault?: 'retry' | 'overflow' | 'interrupt' | 'in-tool'
  patch?: string
  readOnly?: boolean
  children?: number
  sdkFollowups?: (string | { cd: string })[]
}

/**
 * Resolve the selected writer profile before launching any process.
 * @param scenario - one recording plan.
 * @returns Explicit application name, including the default of the SDK follow-up driver.
 */
export function profileOf(scenario: Scenario) {
  return scenario.profile ?? (scenario.sdkFollowups ? 'sdk' : 'headless')
}

/**
 * Reject unsupported combinations before installation, verification or replay.
 * @param scenario - selected recording plan.
 */
export function validateScenario(scenario: Scenario) {
  const { approval, auto, branch, calls, delegate, fault, page, parallel, peer, preset, retracted, sdkFollowups } = scenario
  const profile = profileOf(scenario)
  const headless = profile === 'headless'
  const sdk = profile.startsWith('sdk')
  if (auto || scenario.readOnly || scenario.toolMode) assert(headless, 'Permission and tool mode flags require the headless writer')
  if (fault === 'interrupt' || fault === 'in-tool') {
    assert(headless && calls.length, 'Interruption requires a headless writer with a tool call')
  }
  if (fault === 'in-tool') {
    const web = calls.filter(c => c.name === 'web_search' || c.name === 'web_fetch')
    assert(page && web.length === 1 && web[0] === calls.at(-1), 'In-tool interruption needs a page and one final web call')
  }
  if (parallel !== undefined) {
    assert(Number.isInteger(parallel) && parallel >= 2 && parallel <= calls.length, 'Invalid parallel call count')
  }
  if (sdkFollowups || approval || peer || delegate || branch) assert(sdk, 'This operation requires an SDK profile')
  if (branch) assert(peer, 'Branch recording needs a source Session')
  if (branch === 'rewind') assert(retracted, 'Rewind needs a prompt to withdraw')
  if (preset) assert(profile === 'web' || profile === 'sdk-preset', 'A preset needs the Web or SDK preset profile')
  if (scenario.selectPreset) assert(profile === 'web', 'Preset selection requires the Web driver')
  if (scenario.live) assert(!delegate && !fault && !page && !calls.length, 'A live recording cannot use scripted calls or faults')
  if (scenario.name === 'feedback' || scenario.name === 'browser-actions') {
    assert(!fault && !parallel && !scenario.live, 'Feedback and browser steps require sequential scripted replies')
  }
  if (auto || scenario.fullAccess) assert(!scenario.readOnly && !(auto && scenario.fullAccess), 'Conflicting permission modes')
}

/**
 * Resolve the files expected after the writer ran.
 * @param scenario - initial workspace and expected replacements.
 * @returns Contents keyed by paths relative to the workspace.
 */
export function projectFiles(scenario: Scenario) {
  return { ...scenario.files, ...scenario.expected }
}

/** Identifies the original project code in history and compaction inputs. */
export const projectCodePattern = /REEF-[A-F0-9]{10}/

/**
 * Create an independent marker for the original user message.
 * @returns Project code to recover after a cold start.
 */
export function createProjectCode(): string {
  return 'REEF-' + randomBytes(5).toString('hex').toUpperCase()
}

/**
 * Select an exact writer and task, including task names repeated across releases.
 * @param scenario - exact release and task.
 * @returns Stable directory and command-line selector.
 */
export function caseId(scenario: Scenario): string {
  return `${scenario.version}-${scenario.name}`
}

function live(version: string, format: Scenario['format']): Scenario {
  return {
    version, format, name: 'live', live: true, calls: [],
    task: 'Acknowledge with just the word Noted. Do not use tools or repeat the code.',
  }
}

const read: Call = { name: 'read', input: { file_path: 'note.txt' } }
const files = { 'note.txt': 'Reef survey\nArea: south\n' }
const red = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
const glob: Call = { name: 'glob', input: { pattern: '**/*.txt' } }
const grep: Call = { name: 'grep', input: { pattern: 'south', include: '*.txt' } }
const missing: Call = { name: 'read', input: { file_path: 'missing.txt' } }
const todo: Call = { name: 'todo_write', input: { todos: [
  { content: 'Find the report', status: 'completed' }, { content: 'Check the area', status: 'in_progress' },
] } }
const child = { description: 'Review the survey area', prompt: 'Check the southern reef survey.', run_in_background: false }
const script = {
  description: 'Read the survey and find text files',
  code: "return await Promise.all([tools.read({file_path:'note.txt'}), tools.glob({pattern:'*.txt'})])",
}
const listing = {
  command: "awk 'BEGIN { for (i = 1; i <= 1900; ++i) print i, \"reef sample\" }'",
  description: 'Print numbered survey samples',
}

function interrupted(version: string, format: Scenario['format']): Scenario {
  return {
    version, format, name: 'interrupted', files, fault: 'interrupt',
    task: 'Read the note and summarize the survey.', calls: [read],
  }
}

function overflow(version: string, format: Scenario['format']): Scenario {
  return {
    version, format, name: 'overflow', fault: 'overflow',
    task: 'Generate a numbered survey listing and verify its contents.',
    calls: [{ name: 'bash', input: listing }], events: ['compaction/prune', 'compaction/summary'],
  }
}

function mcpServer(serverName: string, script: string) {
  const file = fileURLToPath(new URL(`../../../../packages/mcp/mcp-client/tests/${script}`, import.meta.url))
  return {
    id: 'mcp-' + serverName, name: '@deepseek-ai/dsh-mcp-client',
    config: {
      serverName, transport: 'stdio', command: process.execPath, args: [file],
      failOnStartupError: true, reconnect: { enabled: false },
    },
  }
}

/** Published releases and expected on-disk behavior. No 0.0.x or synthetic V1 input. */
export const scenarios: Scenario[] = [
  {
    version: '0.1.0-rc.2', format: 0, name: 'files', files,
    task: 'Read note.txt, change the survey area from south to north and verify the edit.',
    calls: [read, { name: 'edit', input: { file_path: 'note.txt', old_string: 'south', new_string: 'north' } }, read],
    expected: { 'note.txt': 'Reef survey\nArea: north\n' },
  },
  interrupted('0.1.0-rc.2', 0),
  overflow('0.1.0-rc.2', 0),
  {
    version: '0.1.0-rc.3', format: 0, name: 'search', files,
    task: 'List the text files, locate the south survey and count the lines in note.txt.',
    calls: [glob, grep, { name: 'bash', input: { command: 'wc -l < note.txt', description: 'Count survey lines' } }],
  },
  {
    version: '0.1.0-rc.6', format: 0, name: 'missing', files,
    task: 'Check missing.txt, use note.txt if necessary, and write the area to result.txt.',
    calls: [missing, read, todo, { name: 'write', input: { file_path: 'result.txt', content: 'south\n' } }],
    errors: ['read'], events: ['todo/write'], expected: { 'result.txt': 'south\n' },
  },
  {
    version: '0.1.0-rc.7', format: 0, name: 'code', files, toolMode: 'code',
    task: 'Read the survey and find text files in parallel using code.',
    calls: [{ name: 'run_code', input: script }], events: ['tool/code-dispatch-start', 'tool/code-dispatch'],
  },
  {
    version: '0.1.0-rc.8', format: 0, name: 'child', files,
    task: 'Have a subagent review the survey and then list the agents.',
    calls: [{ name: 'subagent', input: child }, { name: 'list_agents', input: {} }], children: 1,
  },
  {
    version: '0.1.1-rc.1', format: 0, name: 'denied', files,
    task: 'Request permission to run a survey check. If unavailable, read the note instead.',
    calls: [{ name: 'bash', input: {
      command: 'printf survey', description: 'Check survey', sandbox_permissions: 'danger-full-access',
      justification: 'Check the permission response without touching any files.',
    } }, read], errors: ['bash'], events: ['approval/asked', 'approval/decided'],
  },
  {
    version: '0.1.1-rc.2', format: 0, name: 'editor', files,
    task: 'Use the string editor to view the note and change its heading.',
    calls: [
      { name: 'str_replace_editor', input: { command: 'view', path: 'note.txt' } },
      { name: 'str_replace_editor', input: { command: 'str_replace', path: 'note.txt', old_str: 'Reef survey', new_str: 'Reef map' } },
    ], expected: { 'note.txt': 'Reef map\nArea: south\n' },
  },
  live('0.1.2-rc.1', 0),
  live('0.1.3-alpha.2', 2),
  interrupted('0.1.3-alpha.2', 2),
  overflow('0.1.3-alpha.2', 2),
  {
    version: '0.1.3-alpha.2', format: 2, name: 'fork', files,
    task: 'Read note.txt and ask a forked agent to review the survey.',
    calls: [read, { name: 'subagent_fork', input: child }], children: 1,
  },
  {
    version: '0.1.5-rc.1', format: 3, name: 'skill',
    task: 'Load the reef-survey skill and apply it to note.txt.',
    files: { ...files, '.agents/skills/reef-survey/SKILL.md': '---\nname: reef-survey\ndescription: Check the survey area in a field report.\n---\n\nRead note.txt and identify the area.\n' },
    calls: [{ name: 'skill', input: { name: 'reef-survey' } }, read],
  },
  {
    version: '0.1.5-rc.2', format: 3, name: 'workflow',
    task: 'Use a workflow to compute the number of survey locations.',
    events: ['tool-workflow/run-start', 'tool-workflow/run-end'],
    calls: [{ name: 'workflow', input: {
      meta: { name: 'survey-count', description: 'Count survey locations' },
      script: 'return { locations: args.areas.length }', args: { areas: ['north', 'south'] },
    } }],
  },
  live('0.1.5-rc.3', 3),
  interrupted('0.1.5-rc.3', 3),
  overflow('0.1.5-rc.3', 3),
  {
    version: '0.1.7-rc.1', format: 4, name: 'ralph', files, children: 1,
    task: 'Run one Ralph round to verify the survey area in note.txt.',
    patch: '- id: tool-ralph\n  disabled: false\n',
    calls: [{ name: 'ralph', input: { objective: 'Verify the survey area in note.txt.', maxRounds: 1 } }],
  },
  {
    version: '0.1.7-rc.2', format: 4, name: 'jobs', files,
    task: 'Read the note from a background job and list jobs.',
    calls: [{ name: 'bash', input: { command: 'cat note.txt', description: 'Print the survey', run_in_background: true } },
      { name: 'job_list', input: {} }],
  },
  {
    version: '0.2.0-rc.1', format: 4, name: 'goal', files,
    task: 'Set a goal to verify the south area. Check note.txt and complete the goal.',
    calls: [{ name: 'create_goal', input: { objective: 'Verify the south area', max_goal_rounds: 1 } },
      read, { name: 'get_goal', input: {} }, { name: 'update_goal', input: { action: 'complete' } }],
    events: ['goal/change'],
  },
  {
    version: '0.2.0-rc.2', format: 4, name: 'code-recovery', files, toolMode: 'ptc',
    task: 'Use code to open missing.txt and fall back to note.txt.',
    calls: [{ name: 'run_code', input: {
      description: 'Try the missing file and recover',
      code: "try { return await tools.read({file_path:'missing.txt'}) } catch (error) { return await tools.read({file_path:'note.txt'}) }",
    } }], events: ['tool/ptc-dispatch'],
  },
  {
    version: '0.2.1-rc.1', format: 4, name: 'directory',
    task: 'Move to the archive directory and read its survey note.',
    files: { 'archive/note.txt': 'Previous survey\nArea: east\n' },
    calls: [{ name: 'working_directory', input: { cd: 'archive' } }, read], events: ['working-directory/change'],
  },
  {
    version: '0.2.1-rc.2', format: 4, name: 'background',
    task: 'Count survey lines in the background, retrieve the output and list the jobs.', files,
    calls: [{ name: 'bash', input: { command: 'wc -l < note.txt', description: 'Count lines', run_in_background: true } },
      { name: 'job_output', input: { wait: true } }, { name: 'job_list', input: {} }],
  },
  {
    version: '0.2.1-rc.3', format: 4, name: 'cancel',
    task: 'Start and cancel a background timer and inspect its final status.',
    calls: [{ name: 'bash', input: { command: 'sleep 60', description: 'Set a timer', run_in_background: true } },
      { name: 'job_kill', input: { reason: 'Survey cancelled' } }, { name: 'job_list', input: {} }],
  },
  {
    version: '0.2.1-rc.4', format: 4, name: 'arguments', files,
    task: 'Correct a malformed file request, then find the survey area.',
    calls: [{ name: 'read', input: { path: 'note.txt' } }, read, grep], errors: ['read'],
  },
  {
    version: '0.2.1-rc.5', format: 4, name: 'unicode',
    task: 'Read the Chinese field note, change the area and check the new text.',
    files: { '调查.txt': '位置：南侧 🌊\n' },
    calls: [{ name: 'read', input: { file_path: '调查.txt' } },
      { name: 'edit', input: { file_path: '调查.txt', old_string: '南侧', new_string: '北侧' } },
      { name: 'grep', input: { pattern: '北侧' } }],
    expected: { '调查.txt': '位置：北侧 🌊\n' },
  },
  {
    version: '0.2.2-rc.1', format: 4, name: 'todo', files,
    task: 'Track the survey in a checklist. Finish the area check and mark it complete.',
    calls: [todo, read, { name: 'todo_write', input: { todos: [
      { content: 'Find the report', status: 'completed' }, { content: 'Check the area', status: 'completed' },
    ] } }], events: ['todo/write'],
  },
  {
    version: '0.2.2-rc.2', format: 4, name: 'team',
    task: 'Create and list a shared task for the survey review.',
    patch: '- id: agent-team\n  config:\n    defaultEnabled: true\n    maxTasks: 256\n',
    calls: [{ name: 'team_task_create', input: { subject: 'Survey', description: 'Review the south survey.' } },
      { name: 'team_task_list', input: {} }, { name: 'wait_agent', input: {} }],
    events: ['team/mode', 'team/task'],
  },
  {
    version: '0.2.2-rc.3', format: 4, name: 'origin', files,
    task: 'Show the survey directory and list the notes it contains.',
    calls: [{ name: 'working_directory', input: {} }, glob],
  },
  {
    version: '0.2.2-rc.4', format: 4, name: 'read-only', readOnly: true, files,
    task: 'Check that the survey cannot be overwritten in read-only mode.',
    calls: [{ name: 'write', input: { file_path: 'note.txt', content: 'Overwritten' } }, read], errors: ['write'],
  },
  {
    version: '0.2.2-rc.5', format: 4, name: 'large-output',
    task: 'Count the numbered entries in a long shell listing.',
    calls: [{ name: 'bash', input: listing }],
  },
  {
    version: '0.3.0-rc.1', format: 4, name: 'web',
    page: { url: 'https://example.com/south', title: 'Reef survey', snippet: 'South area', content: 'South area' },
    task: 'Search the survey archive for reefs and fetch the page for the south area.',
    patch: '- id: web\n  config:\n    searchProvider: deepseek-search-api\n    fetchProvider: deepseek-fetch-api\n',
    calls: [
      { name: 'web_search', input: { queries: ['reef survey'] } },
      { name: 'web_fetch', input: { url: 'https://example.com/south' } },
    ],
  },
  {
    version: '0.3.0-rc.2', format: 4, name: 'retry', files, fault: 'retry',
    task: 'Check the area in note.txt.', calls: [read], events: ['llm/retry'],
  },
  {
    version: '0.3.0-rc.3', format: 4, name: 'image',
    task: 'Check the color of the survey marker in red.png.',
    files: { 'red.png': red },
    calls: [{ name: 'read_image', input: { file_path: 'red.png' } }],
  },
  {
    version: '0.4.0-rc.1', format: 4, name: 'offload', profile: 'sdk', model: 'deepseek-flash',
    task: 'Compare the two survey markers with a one-image budget.', files: { 'a.png': red, 'b.png': red },
    patch: '- id: llm-deepseek\n  config:\n    maxImagesPerRequest: 1\n    imageOffloadCountQuantum: 1\n',
    calls: ['a.png', 'b.png'].map(path => ({ name: 'read_image', input: { file_path: path } })),
    events: ['image/offload'],
  },
  {
    version: '0.3.0-rc.4', format: 4, name: 'patch', files,
    task: 'Apply a patch to mark the south survey complete. Verify the note.',
    calls: [read, { name: 'apply_patch', input: {
      input: '*** Begin Patch\n*** Update File: note.txt\n@@\n Area: south\n+Status: complete\n*** End Patch',
    } }, read], expected: { 'note.txt': 'Reef survey\nArea: south\nStatus: complete\n' },
  },
  {
    version: '0.3.0-rc.4', format: 4, name: 'removed-tool', files,
    task: 'Check whether the old directory tool is available. Find the note from here if it is gone.',
    calls: [{ name: 'working_directory', input: {} }, glob], errors: ['working_directory'],
  },
  interrupted('0.3.0-rc.5', 4),
  {
    version: '0.3.0-rc.5', format: 4, name: 'mcp',
    task: 'Add the two sample counts, 17 and 25, then inspect the resource catalog and read its memo.',
    patch: JSON.stringify([{ insert: [
      mcpServer('fixture', 'fixture-server.ts'), mcpServer('catalog', 'fixtures/resources-server.ts'),
    ] }]),
    calls: [
      { name: 'mcp__fixture__add', input: { a: 17, b: 25 } },
      { name: 'list_mcp_resources', input: { server: 'catalog' } },
      { name: 'list_mcp_resource_templates', input: { server: 'catalog' } },
      { name: 'read_mcp_resource', input: { server: 'catalog', uri: 'memo://text' } },
    ],
  },
  live('0.4.0-rc.1', 4),
  {
    version: '0.4.0-rc.1', format: 4, name: 'messages', files, children: 1,
    task: 'Delegate the survey check to scout, send a reminder and list the agents.',
    calls: [
      { name: 'subagent', input: { name: 'scout', description: child.description, prompt: child.prompt } },
      { name: 'send_message', input: { agent: 'scout', message: 'Confirm the area in your reply.' } },
      { name: 'list_agents', input: {} },
    ],
  },
  {
    version: '0.4.0-rc.1', format: 4, name: 'move', files: { ...files, 'archive/note.txt': 'Archived survey\n' },
    task: 'Read the current note before we change folders.', calls: [read], events: ['workspace-root/change'],
    sdkFollowups: [{ cd: 'archive' }, 'Confirm that the workspace moved.'],
  },
  {
    version: '0.4.0-rc.1', format: 4, name: 'plan',
    task: 'Ask which area to survey, write that answer to survey.txt and present it.',
    calls: [
      { name: 'ask_user_question', input: { questions: [{
        id: 'area', question: 'Which area?', options: [{ label: 'North' }, { label: 'South' }],
      }] } },
      { name: 'write', input: { file_path: 'survey.txt', content: 'South area.\n' } },
      { name: 'present', input: { files: [{ path: 'survey.txt', description: 'Survey' }] } },
    ],
    sdkFollowups: ['/plan', 'Plan the next survey.', '/plan off', 'Confirm that the report is ready.'],
    events: ['command/run', 'command/done', 'plan/mode', 'deliverables/presented'],
    expected: { 'survey.txt': 'South area.\n' },
  },
  {
    version: '0.4.0-rc.1', format: 4, name: 'discovery', sdkFollowups: [],
    task: 'Inspect the available Cordis services, list the installed plugins and check for scheduled jobs.',
    events: ['approval/asked', 'approval/decided'],
    calls: [{ name: 'cordis_inspect', input: {} }, { name: 'plugin_manager', input: { action: 'list_plugins', limit: 2 } },
      { name: 'schedule_list', input: {} }],
  },
  {
    version: '0.4.0-rc.1', format: 4, name: 'compact',
    task: 'Generate the sample listing, then confirm the survey is ready.',
    calls: [{ name: 'bash', input: listing }], events: ['compaction/start', 'compaction/summary', 'compaction/end'],
    sdkFollowups: ['/compact', 'Confirm our survey after compaction.'],
  },
  overflow('0.4.0-rc.1', 4),
  ...mechanisms,
  ...integrations,
  ...mixedCases,
]
