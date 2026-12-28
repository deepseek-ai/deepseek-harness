/** Shipped plugin exercises. External data, terminals, schedulers and transports use disposable resources. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Call } from './model.ts'
import type { Scenario } from './scenarios.ts'

const recent = '0.4.0-rc.1'
const files = { 'note.txt': 'Reef survey\nArea: south\n' }
const shell = { sessionId: 'pty-1' }
const book = readFileSync(new URL('../../../../packages/client/ui-sidebar-documentpreview/tests/fixtures/excel-opc/relative.xlsx', import.meta.url))

function insert(...names: string[]): string {
  return JSON.stringify([{ insert: names.map(name => ({
    id: 'survey-' + name.replaceAll('/', '-'), name: '@deepseek-ai/dsh-' + name,
  })) }])
}

function office(version: string, prefix: string): Scenario {
  return {
    version, name: prefix, format: 4, profile: 'sdk', model: 'deepseek-flash',
    task: 'Load Office tools, convert the sample workbook to PDF, render it and recalculate the spreadsheet.',
    files: { 'survey.xlsx': book },
    calls: [
      { name: 'skill', input: { name: 'office' } },
      { name: prefix + '_convert', input: { input: 'survey.xlsx', format: 'pdf' } },
      { name: prefix + '_render', input: { input: 'survey.xlsx' } },
      { name: prefix + '_recalculate', input: { input: 'survey.xlsx', format: 'xlsx' } },
    ],
  }
}

const schedule: Call = { name: 'schedule_create', input: { prompt: 'Check the test note.', after_seconds: 86_400 } }
const remove: Call = { name: 'schedule_delete', input: {} }
const worktree = insert('experimental-worktree', 'experimental-tool-worktree')
const read = { name: 'read', input: { file_path: 'note.txt' } }
const clock = fileURLToPath(new URL('../profiles/sdk/fixtures/schedule-clock.mjs', import.meta.url))
const lsp = fileURLToPath(new URL('../../../../packages/lsp/lsp-stdio/tests/fixture-server.ts', import.meta.url))
const browserPlugins = ['browser-use', 'experimental-browser-use-stagehand-native']
const browserPatch = JSON.stringify([{ insert: [
  { id: 'browse', name: '@deepseek-ai/dsh-browser-use' },
  { id: 'stagehand', name: '@deepseek-ai/dsh-experimental-browser-use-stagehand-native',
    config: { mode: 'launch', headless: true, executablePath: process.env.DSH_TEST_CHROME,
      model: { modelName: 'openai/gpt-5.4-mini', apiKey: 'offline-test-only' } } },
] }])
const staleTab = { pageId: 'closed-survey-tab', instruction: 'Which area is marked?' }

/** Real application calls, including retired tools and isolated external integrations. */
export const integrations: Scenario[] = [
  {
    version: recent, name: 'terminal-screen', format: 4, profile: 'sdk',
    task: 'Inspect the visible test terminal without sending it input.',
    patch: JSON.stringify([{ insert: [
      { id: 'controller', name: '@deepseek-ai/dsh-api-terminal-controller',
        config: { shell: { name: 'Survey shell', path: '/bin/bash', args: ['--noprofile', '--norc'] } } },
      { id: 'terminals', name: '@deepseek-ai/dsh-terminal' },
      { id: 'panel', name: '@deepseek-ai/dsh-terminal-panel' },
      { id: 'terminal-record', name: fileURLToPath(new URL('./terminal-fixture.mjs', import.meta.url)) },
    ] }]),
    calls: [{ name: 'user_terminal_list', input: {} }, { name: 'user_terminal_read', input: { id: 'test-user-shell' } }],
  },
  {
    version: recent, name: 'open-call', format: 4, fault: 'in-tool',
    task: 'Find the summary of the south survey. Wait for the result before replying.',
    patch: '- id: web\n  config:\n    searchProvider: deepseek-search-api\n    fetchProvider: deepseek-fetch-api\n',
    page: { url: 'https://example.com/south', title: 'Survey', snippet: 'Survey', content: 'Survey' },
    calls: [{ name: 'web_search', input: { queries: ['reef survey'] } }],
  },
  {
    version: recent, name: 'im', format: 4, profile: 'sdk', setup: 'im', files,
    plugins: ['im'], model: 'deepseek-flash',
    expected: { '.dsh/im/b543775c/1.2-note.txt': 'south\n' },
    task: 'Use the offline survey chat to inspect the message and its attachments. Reply and share the note with the test adapter.',
    calls: [
      { name: 'im_history', input: {} }, { name: 'im_members', input: {} }, { name: 'im_read', input: { message: '#1' } },
      { name: 'im_read_image', input: { id: '#1.1' } }, { name: 'im_read_file', input: { id: '#1.2' } },
      { name: 'im_reply', input: { message: '#1', text: 'Noted.' } }, { name: 'im_send', input: { text: 'Survey complete.' } },
      { name: 'im_send_file', input: { path: 'note.txt' } },
    ],
  },
  {
    version: recent, name: 'peer', format: 4, profile: 'sdk', peer: 'session-survey-peer',
    patch: insert('api-session-controller', 'tool-session-control'),
    task: 'Ask the other local survey Session to check the southern reef.',
    calls: [{ name: 'session_send_message', input: { session_id: 'session-survey-peer', message: 'Please check the southern reef.' } }],
  },
  {
    version: recent, name: 'auto-review', format: 4, auto: true, files,
    patch: insert('experimental-auto-review'),
    task: 'Use Auto review to authorize a local read of note.txt.', calls: [read],
  },
  {
    version: '0.1.0-rc.2', name: 'interrupt-agent', format: 0, children: 1,
    task: 'Start a background survey check, interrupt that child, then list the agents.',
    calls: [
      { name: 'subagent', input: { description: 'Review the survey', prompt: 'Summarize the survey area.' } },
      { name: 'interrupt_agent', input: {} }, { name: 'list_agents', input: {} },
    ],
  },
  {
    version: '0.1.0-rc.2', name: 'schedule', format: 0, patch: insert('schedule'),
    task: 'Create a test reminder for tomorrow, list it and immediately delete it.',
    calls: [schedule, { name: 'schedule_list', input: {} }, remove], events: ['schedule/change'],
  },
  {
    version: '0.1.0-rc.8', name: 'team-wakeup', format: 0, children: 1, setup: 'tagged-team',
    task: 'Ask scout to check the survey and wake the same teammate to confirm the area.',
    patch: JSON.stringify([
      { id: 'tool-subagent-control', disabled: true }, { id: 'tool-subagent-list-agents', disabled: true },
      ...JSON.parse(insert('experimental-agent-team', 'experimental-tool-agent-team')) as object[],
    ]),
    calls: [
      { name: 'spawn_teammate', input: { name: 'scout', description: 'Check survey', prompt: 'Read the survey area.' } },
      { name: 'list_agents', input: {} },
      { name: 'followup_task', input: { target: 'scout', message: 'Specify the area.' } },
      { name: 'list_agents', input: {} },
    ], events: ['team/member', 'team/message/queued'],
  },
  {
    version: '0.2.1-rc.5', name: 'schedule-update', format: 4,
    patch: JSON.stringify([
      { id: 'credentials', disabled: false },
      ...JSON.parse(insert('client-connection', 'api-session-controller', 'workspace', 'client-file-upload', 'schedule', 'tool-schedule')) as object[],
    ]),
    task: 'Create a sample reminder, rename it and delete it before it can run.',
    calls: [{ ...schedule, input: { ...schedule.input, title: 'Survey' } },
      { name: 'schedule_update', input: { title: 'South survey' } }, remove],
  },
  {
    version: '0.2.1-rc.5', name: 'worktree', format: 4, setup: 'git', patch: worktree, files, fullAccess: true,
    task: 'Create a worktree named south and read its survey note.',
    calls: [{ name: 'create_worktree', input: { name: 'south' } }, read], events: ['working-directory/change'],
  },
  office('0.2.2-rc.5', 'office'),
  {
    version: '0.2.2-rc.5', name: 'action-card', format: 4, profile: 'sdk',
    task: 'Propose a survey page without installing it.', patch: insert('action-cards', 'creation-recommendations'),
    calls: [{ name: 'skill', input: { name: 'personalized-pages' } }, { name: 'propose_action', input: {
      action: 'create_personalized_page', title: 'Survey map', brief: 'Show the south area.', details: { slot: 'page' },
    } }],
  },
  office(recent, 'document'),
  {
    version: recent, name: 'worktree', format: 4, profile: 'sdk', setup: 'git', patch: worktree, files, fullAccess: true,
    task: 'Enter the south worktree, read the survey note and leave the worktree.',
    calls: [{ name: 'enter_worktree', input: { name: 'south' } }, read, { name: 'exit_worktree', input: {} }],
    events: ['workspace-root/change'],
  },
  {
    version: recent, name: 'rrule', format: 4, profile: 'sdk', setup: 'clock',
    task: 'Create, inspect and delete an example reminder in the frozen test clock.',
    patch: JSON.stringify([{ insert: [{ id: 'survey-clock', name: clock }] },
      { id: 'sdk-jsonrpc-server', inject: ['sdkAppStartup', 'loader', 'sdkTestClock'] }]),
    calls: [{ name: 'schedule_create', input: {
      title: 'Offline example', prompt: 'Read the example survey.', rrule: 'DTSTART:20310102T000000Z\nRRULE:FREQ=DAILY;COUNT=1', target: 'this_session',
    } }, { name: 'schedule_view', input: {} }, { name: 'schedule_edit', input: { action: 'delete' } }],
  },
  {
    version: recent, name: 'terminal', format: 4, profile: 'sdk', files, patch: insert('terminal', 'terminal-bash', 'tool-terminal'),
    task: 'Open a terminal, print the note, inspect the output, signal the foreground process and close the terminal.',
    calls: [
      { name: 'terminal_open', input: { type: 'shell', name: 'survey' } }, { name: 'terminal_list', input: {} },
      { name: 'terminal_send', input: { ...shell, text: 'cat note.txt', submit: true } },
      { name: 'terminal_read', input: shell }, { name: 'terminal_signal', input: { ...shell, signal: 'SIGINT' } },
      { name: 'terminal_close', input: shell },
    ],
  },
  {
    version: recent, name: 'user-terminal', format: 4, profile: 'sdk',
    task: 'List user terminals and handle a request for a previously closed terminal.',
    patch: insert('api-terminal-controller', 'terminal', 'terminal-panel', 'tool-terminal'),
    calls: [{ name: 'user_terminal_list', input: {} }, { name: 'user_terminal_read', input: { id: 'missing' } }],
    errors: ['user_terminal_read'],
  },
  {
    version: recent, name: 'powershell', format: 4, setup: 'powershell', files, fullAccess: true,
    task: 'Read the survey with PowerShell.',
    patch: JSON.stringify([
      { id: 'bash-sandbox', disabled: true }, { id: 'tool-bash', disabled: true },
      { insert: [{ id: 'ps', name: '@deepseek-ai/dsh-pwsh-local' }] }, { id: 'tool-pwsh', disabled: false },
    ]),
    calls: [{ name: 'pwsh', input: { command: 'Get-Content ./note.txt', description: 'Read survey note' } }],
  },
  {
    version: recent, name: 'search-sessions', format: 4, profile: 'sdk', plugins: ['tool-session-list'],
    task: 'Trace this survey, inspect the first event, and search earlier conversations and workspaces.',
    patch: JSON.stringify([{ id: 'session-query-sqlite', config: { path: ':memory:', openAt: 'first-search' } },
      ...JSON.parse(insert('tool-session-query', 'tool-session-list', 'api-session-controller', 'tool-session-control')) as object[]]),
    calls: [
      { name: 'session_event_read', input: { seq: 0 } }, { name: 'session_event_search', input: { query: 'survey' } },
      { name: 'session_event_trace', input: { seq: 0 } }, { name: 'session_search', input: { query: 'survey' } },
      { name: 'session_trace', input: {} }, { name: 'list_session', input: {} }, { name: 'list_workspace', input: {} },
    ],
  },
  {
    version: recent, name: 'hosts', format: 4, profile: 'sdk', setup: 'hosts', plugins: ['exec-host-local'],
    task: 'List both test hosts, read the remote survey and return to the local host.',
    files: { ...files, 'dev/note.txt': 'Dev survey.\n' },
    calls: [{ name: 'list_host', input: {} }, { name: 'change_host', input: { host: 'dev' } }, read,
      { name: 'change_host', input: { host: 'local' } }], events: ['plugin:exec-host-policy/allowed-hosts'],
  },
  {
    version: recent, name: 'market', format: 4, profile: 'sdk', task: 'List the local plugin indexes.',
    patch: JSON.stringify([{ insert: [
      { id: 'market', name: '@deepseek-ai/dsh-plugin-market', config: { indexes: [] } },
      { id: 'market-tools', name: '@deepseek-ai/dsh-plugin-market/tools' },
    ] }]), calls: [{ name: 'plugin_market', input: { action: 'list_indexes' } }],
  },
  {
    version: recent, name: 'runtime', format: 4, profile: 'sdk', setup: 'runtime',
    task: 'Locate the example workspace dependencies.', calls: [{ name: 'load_workspace_dependencies', input: {} }],
  },
  {
    version: recent, name: 'lsp', format: 4, profile: 'sdk', files, plugins: ['lsp', 'lsp-stdio', 'tool-lsp'],
    task: 'Request hover information for the start of note.txt.',
    patch: JSON.stringify([{ insert: [
      { id: 'lsp', name: '@deepseek-ai/dsh-lsp' },
      { id: 'lsp-stdio', name: '@deepseek-ai/dsh-lsp-stdio', config: { servers: { survey: {
        command: process.execPath, args: [lsp], extensionToLanguage: { '.txt': 'text' },
      } } } },
      { id: 'tool-lsp', name: '@deepseek-ai/dsh-tool-lsp' },
    ] }]), calls: [{ name: 'lsp', input: { operation: 'hover', file_path: 'note.txt', line: 1, character: 1 } }],
  },
  {
    version: recent, name: 'oar', format: 4, profile: 'sdk', setup: 'native-cli',
    plugins: ['experimental-subagent-oar', 'experimental-tool-subagent-oar'],
    task: 'Delegate the survey via the local native protocol fixture and wait for its answer.',
    calls: [{ name: 'subagent_oar', input: { runtime: 'claude', description: 'Verify the survey', prompt: 'Confirm the area.' } },
      { name: 'wait_agent', input: { timeout_ms: 10_000 } }], events: ['subagent/catalog'],
  },
  {
    version: recent, name: 'browser', format: 4, profile: 'sdk', model: 'deepseek-flash', plugins: browserPlugins,
    task: 'Open the local survey page, take a screenshot and handle a stale browser tab reference.',
    patch: browserPatch,
    calls: [
      { name: 'stagehand_tabs', input: { action: 'list' } },
      { name: 'stagehand_navigate', input: { url: 'data:text/html,%3Cp%3ESurvey%3C/p%3E' } },
      { name: 'stagehand_screenshot', input: { fullPage: false } },
      { name: 'stagehand_act', input: staleTab }, { name: 'stagehand_observe', input: staleTab },
      { name: 'stagehand_extract', input: staleTab },
    ], errors: ['stagehand_act', 'stagehand_observe', 'stagehand_extract'],
  },
  {
    version: recent, name: 'browser-actions', format: 4, profile: 'sdk', model: 'deepseek-flash', plugins: browserPlugins,
    task: 'Find Save on the sample page, extract the survey area and click Save. Confirm the title changed.',
    patch: browserPatch,
    calls: [
      { name: 'stagehand_tabs', input: { action: 'list' } },
      { name: 'stagehand_navigate', input: {
        url: 'data:text/html,' + encodeURIComponent('<title>Survey</title><button onclick="document.title=\'Saved\'">Save</button><p>South</p>'),
      } },
      { name: 'stagehand_observe', input: { instruction: 'Find the Save button.' } },
      { name: 'stagehand_extract', input: { instruction: 'Read the area on the page.', schema: {
        type: 'object', properties: { area: { type: 'string' } }, required: ['area'], additionalProperties: false,
      } } },
      { name: 'stagehand_act', input: { instruction: 'Click Save.' } },
      { name: 'stagehand_tabs', input: { action: 'list' } },
    ],
  },
]
