/** Version-specific profile, tool and multi-agent exercises for the npm catalog. */
import { fileURLToPath } from 'node:url'
import type { Call } from './model.ts'
import type { Scenario } from './scenarios.ts'

const early = '0.1.0-rc.2'
const recent = '0.4.0-rc.1'
const files = { 'note.txt': 'Reef survey\nArea: south\n' }
const read: Call = { name: 'read', input: { file_path: 'note.txt' } }
const shell: Call = { name: 'bash', input: { command: 'cat note.txt', description: 'Display survey data' } }
const code: Call = { name: 'run_code', input: {
  description: 'Load the survey note', code: "return await tools.read({file_path:'note.txt'})",
} }

function preset(version: string, id: NonNullable<Scenario['preset']>, calls: Call[]): Scenario {
  const legacy = version === early
  return {
    version, name: 'preset-' + id, format: legacy ? 0 : 4, profile: legacy ? 'web' : 'sdk-preset',
    preset: id, calls, files, task: id === 'chat' ? 'Suggest a short survey title.' : 'Review the survey note.',
  }
}

const plugin = { pluginId: 'reef-1' }
const definition = { ...plugin, packageId: 'pkg-1' }
const team = ['experimental-agent-team', 'experimental-tool-agent-team']
const route = { provider: 'deepseek-official', model: 'deepseek-flash' }
const allow = [{ hooks: [{ type: 'command', command: 'cat >/dev/null' }] }]

function branchCase(branch: NonNullable<Scenario['branch']>): Scenario {
  const sessionId = 'session-' + branch + '-source'
  const side = branch === 'side'
  return {
    version: recent, format: 4, name: 'branch-' + branch, branch, profile: 'sdk', files, peer: sessionId,
    ...branch === 'rewind' ? { retracted: 'Withdraw this mistaken report of a lunar reef.' } : {},
    task: 'Remember the survey area before the next question.', calls: [read], events: ['session/end-seed'],
    plugins: side ? ['client-ui-sidechat'] : [],
    patch: JSON.stringify([{ insert: [
      { id: 'controller', name: '@deepseek-ai/dsh-api-session-controller' },
      ...side ? [{ id: 'side', name: '@deepseek-ai/dsh-client-ui-sidechat' }] : [],
      { id: 'branch', name: fileURLToPath(new URL('./branch-fixture.mjs', import.meta.url)),
        inject: ['sessionController', 'sessionQuery', ...side ? ['sidechat'] : []], config: { branch, sessionId } },
    ] }, { id: 'sdk-jsonrpc-server', inject: ['sdkAppStartup', 'loader', 'surveyBranch'] }]),
  }
}

/** Additional cases run only through released application profiles. */
export const mechanisms: Scenario[] = [
  {
    version: '0.1.1-rc.1', format: 0, name: 'permission-pick', files,
    task: 'Read the reef note with the selected permissions.', calls: [read],
    patch: JSON.stringify([{ insert: [{ id: 'pick', name: fileURLToPath(new URL('./permission-fixture.mjs', import.meta.url)) }] }]),
    events: ['permission/preset', 'sandbox/mode'],
  },
  {
    version: '0.1.2-rc.1', format: 0, name: 'mixed-ptc', files, toolMode: 'both',
    task: 'Check the note with native tools and a PTC program.', calls: [read, code], events: ['tool/code-dispatch'],
  },
  {
    version: '0.1.3-alpha.2', format: 2, name: 'nested', children: 2,
    task: 'Ask a scout to obtain a second opinion on the south survey.',
    calls: [{ name: 'subagent', input: { description: 'Survey scout', prompt: 'Request a second opinion.', run_in_background: false } }],
  },
  ...(['rejected', 'cancelled'] as const).map((approval): Scenario => ({
    version: recent, name: 'approval-' + approval, format: 4, profile: 'sdk', approval, files,
    task: 'Request the installed plugin list and continue with the local note if unavailable.',
    calls: [{ name: 'plugin_manager', input: { action: 'list_plugins', limit: 1 } }, read],
    errors: ['plugin_manager'], events: ['approval/asked', 'approval/decided'],
  })),
  {
    version: recent, name: 'goal-paused', format: 4, profile: 'sdk',
    task: 'Track the survey as a goal, narrow it to the south area and pause it. Check whether it can resume without me.',
    calls: [
      { name: 'create_goal', input: { objective: 'Verify the survey' } },
      { name: 'update_goal', input: { action: 'edit', objective: 'Verify the south area' } },
      { name: 'update_goal', input: { action: 'pause' } },
      { name: 'update_goal', input: { action: 'resume' } },
      { name: 'get_goal', input: {} },
    ], errors: ['update_goal'], events: ['goal/change'],
  },
  {
    version: recent, name: 'mode-changes', format: 4, profile: 'sdk', files,
    task: 'Check the current note before switching permissions.', calls: [read],
    sdkFollowups: ['/permission read-only', 'Confirm that the survey can be reviewed.',
      '/permission workspace-write', 'Confirm the chosen review area.'],
    events: ['command/run', 'command/done', 'sandbox/mode'],
  },
  ...(['acp', 'dsh-sdk', 'codex', 'claude-code'] as const).map((delegate): Scenario => ({
    version: recent, name: 'delegate-' + delegate, format: 4, profile: 'sdk', delegate,
    plugins: ['subagent-' + delegate], task: 'Delegate a survey review and wait for the worker to report the area.',
    calls: [
      { name: 'subagent', input: { name: 'scout', description: 'Survey review', prompt: 'Check the area.' } },
      { name: 'wait_agent', input: { timeout_ms: 30_000 } },
    ], events: ['subagent/catalog'],
  })),
  { version: recent, name: 'acp', format: 4, profile: 'acp', files, calls: [read],
    task: 'Identify the area on the survey note from this ACP client.' },
  branchCase('fork'), branchCase('rewind'), branchCase('side'),
  {
    version: '0.2.2-rc.1', format: 4, name: 'model-policy', children: 1,
    task: 'List authorized routes. Ask the chosen model to confirm the reef area.',
    patch: JSON.stringify([{ insert: [
      { id: 'survey-models', name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings',
        config: { enabled: true, allowedModels: [route] } },
    ] }, { id: 'tool-subagent', config: {
      provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true,
    } }]),
    calls: [{ name: 'list_subagent_models', input: {} },
      { name: 'subagent', input: { ...route, description: 'Check area', prompt: 'Identify the south area.' } },
      { name: 'list_agents', input: {} }],
    events: ['subagent/model-selection-policy'],
  },
  {
    version: '0.1.0-rc.8', format: 0, name: 'select-preset', profile: 'web', preset: 'minimal', selectPreset: 'standard',
    task: 'Review the note with the selected tools.', files, calls: [read], events: ['agent-preset/selected'],
  },
  {
    version: '0.1.5-rc.3', format: 3, name: 'hooks',
    task: 'Read the field report after submitting the task to the local hooks.',
    files: { ...files, 'hooks.json': JSON.stringify({ hooks: {
      SessionStart: allow, UserPromptSubmit: allow, PreToolUse: allow, PostToolUse: allow, Stop: allow,
    } }) + '\n' },
    patch: JSON.stringify([{ insert: ['codex', 'claude-code'].map(dialect => ({
      id: 'review-' + dialect, name: '@deepseek-ai/dsh-hooks-' + dialect, config: { configPath: './hooks.json' },
    })) }]),
    calls: [read], events: ['hook/invoked', 'hook/result'],
  },
  {
    version: recent, format: 4, name: 'feedback', profile: 'sdk', files,
    task: 'Record the verified area and propose a page for viewing the report.', sdkFollowups: ['Confirm the revised title.'],
    calls: [read, { name: 'edit', input: { file_path: 'note.txt', old_string: 'Reef survey', new_string: 'Verified reef survey' } }],
    patch: JSON.stringify([{ insert: [
      { id: 'workspace-changes', name: '@deepseek-ai/dsh-workspace-changes' },
      { id: 'message-feedback', name: '@deepseek-ai/dsh-message-feedback', config: { maxNoteBytes: 8192 } },
      { id: 'review', name: fileURLToPath(new URL('./feedback-fixture.mjs', import.meta.url)) },
    ] }, { id: 'session-log-deepseek', config: { enabled: false } }]),
    expected: { 'note.txt': 'Verified reef survey\nArea: south\n' },
    events: ['workspace/changes', 'environment/change', 'feedback/record', 'feedback/message-put',
      'feedback/message-delete', 'action-cards/decision'],
  },
  {
    version: recent, format: 4, name: 'native-search',
    page: { url: 'https://example.com/reef', title: 'Survey', snippet: 'Reef', content: 'South reef' },
    task: 'Look up the survey using the built-in model search.',
    patch: '- id: web\n  config:\n    searchProvider: deepseek-official\n',
    calls: [{ name: 'web_search', input: { queries: ['survey'] } }], events: ['web/deepseek-search-llm-request'],
  },
  preset(early, 'standard', [read]),
  preset(early, 'minimal', [shell]),
  preset(early, 'code', [code]),
  {
    ...preset(early, 'cordis', [
      { name: 'cordis_inspect_list', input: {} },
      { name: 'cordis_inspect_query', input: { platform: 'host', provider: 'Service', method: 'listService', input: { service: 'timer' } } },
      { name: 'cordis_define', input: {
        plugin: { kind: 'new', idPrefix: 'reef' }, name: 'Survey notes', purpose: 'Check the survey plugin lifecycle.',
        code: { host: 'return function survey() { return () => {} }' },
      } },
      { name: 'cordis_inspect_self', input: {} },
      { name: 'cordis_run', input: { ...definition, mode: 'run' } },
      { name: 'cordis_stop', input: plugin },
      { name: 'cordis_undefine', input: plugin },
    ]),
    task: 'Inspect the timer service. Define, run, stop and remove a temporary survey plugin.',
    fullAccess: true,
  },
  {
    version: early, format: 0, name: 'both', toolMode: 'both', files,
    task: 'Read the note with native tools and with code.', calls: [read, code],
  },
  {
    version: early, format: 0, name: 'report', children: 1,
    task: 'Ask a background scout to report on the area, then list agents.',
    calls: [
      { name: 'subagent', input: { description: 'Review the survey', prompt: 'Report the south survey area.' } },
      { name: 'list_agents', input: {} },
    ],
  },
  {
    version: '0.1.5-rc.3', format: 3, name: 'teammate', children: 1, plugins: team,
    task: 'Set up a survey team and assign a review to a fresh teammate.',
    patch: JSON.stringify([
      { id: 'tool-subagent-control', disabled: true }, { id: 'tool-subagent-list-agents', disabled: true },
      { insert: team.map(name => ({ id: name, name: '@deepseek-ai/dsh-' + name })) },
    ]),
    calls: [
      { name: 'team_task_create', input: { subject: 'Survey notes', description: 'Verify the south area.' } },
      { name: 'team_task_get', input: { task_id: 'task-1' } },
      { name: 'team_task_update', input: { task_id: 'task-1', expected_revision: 1, action: 'claim' } },
      { name: 'team_task_list', input: {} },
      { name: 'spawn_teammate', input: { name: 'scout', description: 'Check field notes', prompt: 'Check the south area.' } },
      { name: 'list_agents', input: {} },
    ],
    events: ['team/task', 'team/member'],
  },
  {
    version: '0.3.0-rc.5', format: 4, name: 'ralph-handoff', children: 2,
    task: 'Use two Ralph rounds. Pass the survey finding to a fresh worker and have it confirm the area.',
    patch: JSON.stringify([{ insert: [{
      id: 'survey-ralph', name: '@deepseek-ai/dsh-tool-ralph', config: { subagentProvider: 'spawn', maxRounds: 2 },
    }] }]),
    calls: [{ name: 'ralph', input: { objective: 'Review the south area', maxRounds: 2 } }], events: ['subagent/catalog'],
  },
  {
    version: '0.3.0-rc.5', format: 4, name: 'parallel-workflow', children: 2,
    task: 'Use a workflow to review two areas independently. Return both results.',
    calls: [{ name: 'workflow', input: {
      meta: { name: 'compare', description: 'Compare two areas.' },
      script: 'return await Promise.all([agent("Review South"), agent("Review East")])',
    } }], events: ['tool-workflow/run-start', 'tool-workflow/agent-start', 'tool-workflow/agent-end', 'tool-workflow/run-end'],
  },
  {
    version: recent, format: 4, name: 'seeded-fork', profile: 'sdk', children: 1,
    task: 'Keep the initial survey note for follow-up work.', sdkFollowups: ['Delegate the review of the previous exchange.'],
    calls: [{ name: 'subagent_fork', input: { name: 'scout', description: 'Review prior notes', prompt: 'Check the previous note.' } }],
    events: ['subagent/catalog'],
  },
  {
    version: recent, format: 4, name: 'goal-round', profile: 'sdk', files,
    task: 'Create a goal. Continue verification on the next autonomous round, then mark the goal complete.',
    calls: [{ name: 'create_goal', input: { objective: 'Complete the survey review', max_goal_rounds: 2 } },
      read, { name: 'get_goal', input: {} }, { name: 'update_goal', input: { action: 'complete' } }],
    events: ['goal/change'],
  },
  preset(recent, 'standard', [{ name: 'list_subagent_models', input: {} }, read]),
  preset(recent, 'minimal', [shell]),
  preset(recent, 'cordis', [{ name: 'cordis_inspect', input: {} }, read]),
  preset(recent, 'ptc', [{ name: 'run_code', input: {
    description: 'Read and inspect the survey note', code: "inspect(await tools.read({file_path:'note.txt'}))",
  } }]),
  preset(recent, 'chat', []),
  {
    version: recent, format: 4, name: 'minimal-sdk', profile: 'sdk-minimal', files,
    task: 'Use the shell to read the note.', calls: [shell],
  },
  {
    version: recent, format: 4, name: 'approve-plan', profile: 'sdk', files,
    task: 'Acknowledge the survey task before planning.', sdkFollowups: ['/plan', 'Write and submit a plan.'],
    calls: [{ name: 'exit_plan_mode', input: { plan: '# Survey\n\nCheck the number of areas.' } }],
    events: ['plan/mode', 'command/run', 'command/done'],
  },
]
