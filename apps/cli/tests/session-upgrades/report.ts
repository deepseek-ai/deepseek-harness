/** Match physical recording evidence to the inventories published at the release tags. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import type { loadCase } from './catalog.ts'

const delta = z.array(z.string().regex(/^[+-].+/)).optional()
const declarations = z.array(z.strictObject({
  version: z.string(), tools: delta, profiles: delta, presets: delta, events: delta,
}))

function change(previous: string[], changes: string[] = []): string[] {
  const items = new Set(previous)
  for (const item of changes) {
    const name = item.slice(1)
    assert.equal(items.has(name), item.startsWith('-'), 'Invalid release inventory change ' + item)
    if (item.startsWith('+')) items.add(name)
    else items.delete(name)
  }
  return [...items].sort()
}

function releases() {
  const rows = declarations.parse(JSON.parse(readFileSync(new URL('./releases.json', import.meta.url), 'utf8')))
  let tools: string[] = []
  let events: string[] = []
  let presets: string[] = []
  let profiles: string[] = []
  return rows.map((row) => {
    tools = change(tools, row.tools)
    events = change(events, row.events)
    presets = change(presets, row.presets)
    profiles = change(profiles, row.profiles)
    return { version: row.version, tools, events, presets, profiles }
  })
}

/** The reference remains available to shallow checkouts without contacting GitHub or npm. */
export const inventory = releases()

type Fixture = Awaited<ReturnType<typeof loadCase>>

/** Group related evidence so the report can distinguish a tool name from the behavior it exercised. */
function mechanisms({ scenario, files, logs, root }: Fixture) {
  const rows = logs.flatMap(log => log.events)
  const tools = new Set(logs.flatMap(log => log.tools.filter(t => t.failed === false).map(t => t.name)))
  const signals = new Set<string>()
  const add = (label: string, seen: boolean) => { if (seen) signals.add(label) }
  for (const { type, data } of rows) {
    const value = z.record(z.string(), z.unknown()).parse(data)
    switch (type) {
      case 'subagent/descriptor': signals.add(`Agents / ${String(value.provider)} · ${String(value.mode)}`); break
      case 'subagent/model-selection-policy': signals.add('Agents / Saved model policy'); break
      case 'team/member': signals.add('Agents / Teammates'); break
      case 'team/task': signals.add('Agents / Shared tasks'); break
      case 'team/message/delivered': signals.add('Agents / Team message delivery'); break
      case 'goal/change': signals.add('Goals / ' + String(value.operation)); break
      case 'plan/mode': signals.add(value.active ? 'Planning / Enter' : 'Planning / Exit'); break
      case 'todo/write': signals.add('Planning / Checklist'); break
      case 'hook/invoked': signals.add('Hooks / ' + String(value.dialect)); break
      case 'approval/decided': signals.add('Approval / ' + String(value.outcome)); break
      case 'approval/policy': signals.add('Policy / ' + String(value.policy)); break
      case 'permission/preset':
        signals.add('Permission / ' + String(value.preset))
        if (typeof value.origin === 'string') signals.add('Legacy origin / ' + value.origin)
        break
      case 'sandbox/mode': signals.add('Sandbox / ' + String(value.mode)); break
      case 'command/run': signals.add('Commands / ' + String(value.name)); break
      case 'image/offload': signals.add('Context / Image offload'); break
      case 'compaction/summary': signals.add('Context / Summary'); break
      case 'compaction/prune': signals.add('Context / Pruning'); break
      case 'tool/ptc-dispatch': signals.add('Tools / PTC dispatch'); break
      case 'tool/code-dispatch': signals.add('Tools / Legacy code dispatch'); break
      case 'job/settled': signals.add('Execution / Job settlement'); break
      case 'environment/change': signals.add('Execution / Saved environment'); break
      case 'workspace-root/change': signals.add('Execution / Workspace relocation'); break
      case 'working-directory/change': signals.add('Execution / Legacy directory change'); break
      case 'session/end-seed': signals.add('History / Inherited turns'); break
      case 'agent-preset/selected': signals.add('History / Preset switch'); break
      case 'feedback/message-delete': signals.add('Interaction / Rating and undo'); break
      case 'feedback/record': signals.add('Interaction / Session feedback'); break
      case 'action-cards/decision': signals.add('Interaction / Action card decision'); break
      case 'deliverables/presented': signals.add('Interaction / Presented file'); break
      case 'llm/retry': signals.add('Recovery / Model retry'); break
      case 'user/message': {
        const source = z.object({ kind: z.string() }).safeParse(value.source)
        if (source.success && source.data.kind === 'goal') signals.add('Goals / Automatic round')
        break
      }
      default: break // Other plugin events remain individually visible on the Events tab.
    }
  }
  add('Agents / Ralph', tools.has('ralph'))
  add('Agents / Ralph handoff', tools.has('ralph') && logs.length > 2)
  add('Agents / Workflow', tools.has('workflow'))
  add('Agents / Parallel workflow', rows.filter(row => row.type === 'tool-workflow/agent-start').length > 1)
  add('Agents / Nested delegation', logs.some(log => log.header.delegationDepth > 1))
  add('Agents / Interrupt child', tools.has('interrupt_agent'))
  add('Agents / Follow-up task', tools.has('followup_task'))
  add('Agents / Child report', tools.has('report'))
  add('Agents / Agent messaging', tools.has('send_message'))
  add('Agents / Session messaging', tools.has('session_send_message'))
  add('Agents / OAR', tools.has('subagent_oar'))
  if (scenario.delegate) signals.add('Workers / ' + scenario.delegate)
  if (scenario.branch) signals.add('History / ' + scenario.branch)
  add('Interaction / User question', tools.has('ask_user_question'))
  add('Interaction / IM adapter', tools.has('im_send'))
  add('Execution / Background jobs', tools.has('job_list'))
  add('Execution / Worktree', tools.has('enter_worktree') || tools.has('create_worktree'))
  add('Execution / MCP', tools.has('mcp__fixture__add'))
  add('Execution / Schedule', tools.has('schedule_create'))
  add('Execution / Skill loading', tools.has('skill'))
  add('Execution / Switch host', tools.has('change_host'))
  add('Context / Attachments', [...files.keys()].some(key => key.startsWith('home/attachments/')))
  add('Recovery / Tool error', logs.some(log => log.tools.some(tool => tool.failed)))
  add('Recovery / Pending tool call', root.tools.some(tool => tool.failed === undefined))
  add('Recovery / Interrupted after result', scenario.fault === 'interrupt')
  add('Recovery / Context overflow', scenario.fault === 'overflow')
  add('Fuzz / Seeded sequence', scenario.name.startsWith('mix-'))
  add('Fuzz / Parallel tool calls', Boolean(scenario.parallel))
  const mode = scenario.toolMode ?? (root.preset === 'ptc' || root.preset === 'code' ? root.preset : 'native')
  if (root.preset !== 'chat') signals.add('Tool mode / ' + mode)
  const compressed = root.path.endsWith('.zstd')
  signals.add('Storage / ' + (compressed ? 'Zstandard' : 'Plain JSONL'))
  signals.add('Recording / ' + (scenario.live ? 'DeepSeek' : 'Scripted'))
  return [...signals].sort()
}

/**
 * Report completed, failed and interrupted calls separately. A failed call can be deliberate.
 * @param fixture - checksum-verified case.
 * @returns Metadata only. Prompts, model replies and attachment contents stay in the catalog.
 */
export function observed(fixture: Fixture) {
  const { root, logs, scenario, peer } = fixture
  return {
    sessionId: root.header.id, format: root.header.version, sessions: logs.length,
    peers: Number(Boolean(peer)), children: logs.filter(log => log.header.delegationDepth > 0).length,
    profile: scenario.profile ?? (scenario.sdkFollowups ? 'sdk' : 'headless'), preset: root.preset,
    supplemental: scenario.setup === 'tagged-team',
    tools: logs.flatMap(log => log.tools.map((call) => {
      if (call.failed === undefined) return call.name + '?'
      return call.failed ? call.name + '!' : call.name
    })),
    events: [...new Set(logs.flatMap(log => log.events.map(event => event.type)))].sort(),
    mechanisms: mechanisms(fixture),
  }
}

/** Attempt information survives even when the reader fails before a turn starts. */
export type UpgradeResult = {
  name: string
  writerVersion: string
  passed: boolean
  retry: string
  reason?: string
  stage?: string
} & Partial<ReturnType<typeof observed>>

/** One command's complete outcome, including missing or unexpected inputs. */
export interface RunReport {
  command: string
  live: boolean
  candidate: string | undefined
  passed: number
  total: number
  issues: string[]
  results: UpgradeResult[]
}

/**
 * Embed JSON outside executable script. The standalone viewer creates text nodes for all data.
 * @param report - entire selected matrix.
 * @returns One offline HTML document.
 */
export function renderReport(report: RunReport): string {
  const template = readFileSync(new URL('./report.html', import.meta.url), 'utf8')
  const revision = process.env.DSH_UPGRADE_REVISION
  const data = JSON.stringify({ ...report, inventory, revision, platform: process.platform, node: process.version })
  return template.replace('<!-- REPORT_DATA -->', () => data.replaceAll('<', '\\u003c'))
}

/**
 * Create the requested artifact without overwriting any file in the catalog.
 * @param file - new file under a caller-owned directory.
 * @param report - final run, including failures.
 */
export function saveReport(file: string, report: RunReport) {
  return writeFile(file, renderReport(report), { flag: 'wx' })
}
