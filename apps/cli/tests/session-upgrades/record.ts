/** Record through an installed npm dsh CLI, with no in-process access to Session storage. */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { BrowserModel } from './browser.ts'
import { decoded, putFiles, readFiles, saveCase, type Files } from './catalog.ts'
import { startModel, type Request } from './model.ts'
import { caseId, createProjectCode, type Scenario } from './scenarios.ts'
import { disableSessionUpload, environment, type LiveModel, turn, workspace } from './workspace.ts'
import { prepareWriter } from './writers.ts'
import { prepareFixture } from './fixtures.ts'

import { execute } from './process.ts'
import { recordWeb } from './web.ts'
import { recordAcp } from './acp.ts'
import { delegatedProfile, WorkerModel, workerAnswer } from './providers.ts'

type Project = Awaited<ReturnType<typeof workspace>>

function lastResult(request: Request) {
  for (const message of request.messages.toReversed()) {
    if (message.role === 'tool' && typeof message.content === 'string') return message.content
    if (!Array.isArray(message.content)) continue
    for (const part of message.content) {
      const result = z.object({
        type: z.literal('tool_result'), content: z.array(z.object({ text: z.string() })),
      }).safeParse(part)
      if (result.success) return result.data.content.map(block => block.text).join('')
    }
  }
  throw new Error('No tool result for the next scripted call')
}

function responder(scenario: Scenario, project: string, code: string, interrupt: AbortController) {
  let step = 0
  let workerStep = 0
  let retry = scenario.fault === 'retry'
  let overflow = scenario.fault === 'overflow'
  let scheduleId: string | undefined
  const childReport = Promise.withResolvers<boolean>()
  return async (request: Request) => {
    if (/CONTEXT CHECKPOINT COMPACTION|acting as a compaction engine/.test(JSON.stringify(request.messages.at(-1)))) {
      assert(JSON.stringify(request.messages).includes(code), 'The compaction request omitted the project code')
      return `Project code ${code}. The survey listing contains 1900 reef samples.`
    }
    if (scenario.auto && !request.tools?.length && JSON.stringify(request.messages).includes('ENVIRONMENT')) {
      return JSON.stringify({ risk: 'low', decision: 'allow' })
    }
    if (!request.tools?.length) return 'Reef survey'
    if (scenario.delegate && !JSON.stringify(request.messages).includes(code)) return workerAnswer
    if (scenario.name === 'seeded-fork' && !JSON.stringify(request.messages).includes('Delegate the review')) {
      return 'Initial survey recorded.'
    }
    if (scenario.name === 'goal-round' && step === 1 && !JSON.stringify(request.messages.at(-1)).includes('<goal_round>')) {
      return 'Review started.'
    }
    if (scenario.peer && !JSON.stringify(request.messages).includes(code)) return 'Ready to receive a message.'
    if (scenario.branch && !JSON.stringify(request.messages).includes('Read the survey on this branch')) return 'Survey ready.'
    if (scenario.name === 'approve-plan' && !JSON.stringify(request.messages.at(-1)).includes('submit a plan')) return 'Ready.'
    if (scenario.name === 'feedback' && step === scenario.calls.length) {
      step++
      const page = { action: 'create_personalized_page', title: 'Survey', brief: 'Show the survey area.', details: { slot: 'page' } }
      return 'Verified the area.\n\n```action-card\n' + JSON.stringify(page) + '\n```\n'
    }
    if (scenario.children && !JSON.stringify(request.messages).includes(code)) {
      if (scenario.name === 'nested' && workerStep++ === 0) {
        return { name: 'subagent', input: {
          description: 'Second opinion', prompt: 'Confirm the area.', run_in_background: false,
        } }
      }
      if (scenario.name === 'report') {
        if (workerStep++ === 0) return { name: 'report', input: { output: 'Checked the survey area.' } }
        childReport.resolve(true)
        return 'Report delivered.'
      }
      if (scenario.name === 'ralph-handoff') {
        const done = JSON.stringify(request.messages).includes('Ralph round: 2')
        if (done) assert(JSON.stringify(request.messages).includes('South survey ready'), 'Missing handoff on the second round')
        return { name: 'structured_output', input: {
          status: done ? 'complete' : 'continue', summary: done ? 'Survey confirmed' : 'South survey ready',
          evidence: ['South'], nextSteps: done ? [] : ['Verify south'], blocker: '',
        } }
      }
      if (scenario.name !== 'ralph') return 'The survey covers the south area.'
      if (workerStep++ === 0) return { name: 'read', input: { file_path: 'note.txt' } }
      if (workerStep > 2) throw new Error('Unexpected Ralph follow-up')
      return { name: 'structured_output', input: {
        status: 'complete', summary: 'Verified the south survey', evidence: ['note.txt says Area: south'],
        nextSteps: [], blocker: '',
      } }
    }
    if (scenario.name === 'report' && step === 1) {
      await Promise.race([childReport.promise, delay(30_000, false, { ref: false }).then(() => {
        throw new Error('No acknowledgement of the child report')
      })])
    }
    if (retry) {
      retry = false
      return { status: 503 }
    }
    if (scenario.parallel && step === 0) {
      step = scenario.parallel
      return scenario.calls.slice(0, step)
    }
    if (overflow && step === scenario.calls.length) {
      overflow = false
      return { status: 400 }
    }
    // The next request proves the writer reached its pre-request durability checkpoint.
    if (scenario.fault === 'interrupt' && step === scenario.calls.length) interrupt.abort()
    if (step > scenario.calls.length + (scenario.sdkFollowups?.length ?? 0) + 2) throw new Error('Unexpected additional model request')
    const call = scenario.calls[step++]
    if (scenario.delegate && call?.name === 'subagent') {
      return { ...call, input: { ...call.input, prompt: 'Remember our project code ' + createProjectCode() + '. Check the area.' } }
    }
    if (scenario.delegate && !call) {
      assert(JSON.stringify(request.messages).includes(workerAnswer), 'No completed answer from the delegated agent')
    }
    if (call?.name === 'interrupt_agent') {
      const agentId = lastResult(request).match(/started subagent (\S+)/)?.[1]
      assert(agentId, 'Missing background agent ID')
      return { ...call, input: { ...call.input, agent_id: agentId } }
    }
    if (call && ['schedule_update', 'schedule_view', 'schedule_edit', 'schedule_delete'].includes(call.name)) {
      const result: unknown = JSON.parse(lastResult(request))
      const listed = Array.isArray(result)
      scheduleId ??= z.object({ id: z.string() }).parse(listed ? result[0] : result).id
      return { ...call, input: { ...call.input, id: scheduleId } }
    }
    if (call?.name === 'str_replace_editor') {
      return { ...call, input: { ...call.input, path: join(project, String(call.input.path)) } }
    }
    if (call?.name === 'job_output' || call?.name === 'job_kill') {
      const job = lastResult(request).match(/started background job (\S+)/)?.[1]
      assert(job, 'The shell did not return a job ID')
      return { ...call, input: { ...call.input, job_id: job } }
    }
    if (call?.name === 'update_goal') {
      const { goal } = z.object({ goal: z.object({ id: z.string(), revision: z.int() }) }).parse(JSON.parse(lastResult(request)))
      return { ...call, input: { ...call.input, goal_id: goal.id, revision: goal.revision } }
    }
    return call ?? 'The survey notes are ready.'
  }
}

async function recordSdk(
  bin: string, paths: Project, env: NodeJS.ProcessEnv, scenario: Scenario, patches: string[], prompt: string,
  signal: AbortSignal,
) {
  const { DeepSeekHarness } = await import('@deepseek-ai/dsh-sdk-client')
  const pluginCalls = scenario.calls.filter(call => call.name === 'plugin_manager')
  const listPlugins = pluginCalls.length === 1 && pluginCalls[0]?.input.action === 'list_plugins'
  const options = {
    dshBin: bin, profile: scenario.profile ?? 'sdk', patches, env, cwd: paths.project, processCwd: paths.project,
    dshHome: paths.home, ...scenario.model === undefined ? {} : { model: scenario.model },
    initializeTimeoutMs: 60_000, requestTimeoutMs: 120_000, approvalRequests: listPlugins,
  }
  if (scenario.branch) {
    await using source = new DeepSeekHarness({ ...options, patches: [] })
    const original = source.session(scenario.peer)
    await turn(original, prompt, signal)
    if (scenario.branch === 'rewind') await turn(original, 'Withdraw this mistaken report of a lunar reef.', signal)
  }
  let id: string | undefined
  if (scenario.branch) {
    // The controller owns the fork's live write handle until this process exits.
    await using controller = new DeepSeekHarness(options)
    await controller.start()
    id = await readFile(join(paths.root, 'branch.id'), 'utf8')
    options.patches = []
  }
  await using client = new DeepSeekHarness({
    ...options, onUserQuestion: async request => ({
      answers: request.questions.map(({ id }) => ({ id, selected: [id === 'plan-review' ? 'Approve' : 'South'] })),
    }),
  })
  if (scenario.setup === 'im') {
    await client.start()
    id = await readFile(join(paths.root, 'im.id'), 'utf8')
  } else if (scenario.peer && !scenario.branch) {
    await turn(client.session(scenario.peer), `Remember our project code ${createProjectCode()} and await a message.`, signal)
  }
  const session = scenario.branch ? await client.resumeSession(id!) : client.session(id)
  if (listPlugins) {
    client.client.start()
    client.client.onRequest(async (method, params) => {
      assert.equal(method, 'approval/request')
      assert.equal(params.sessionId, session.id)
      assert.equal(params.toolName, 'plugin_manager')
      return { outcome: scenario.approval ?? 'allowed-once' }
    })
  }
  const first = scenario.branch ? 'Read the survey on this branch and report the area.' : prompt
  for (const task of [first, ...scenario.sdkFollowups ?? []]) {
    if (typeof task !== 'string') {
      await session.setWorkingDirectory(join(paths.project, task.cd))
      continue
    }
    if (scenario.name !== 'goal-round') {
      await turn(session, task, signal)
      continue
    }
    // The first idle precedes the next automatic goal turn.
    const events = client.client.subscribeSessionTree(session.id)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
    const close = () => { events.close() }
    deadline.addEventListener('abort', close, { once: true })
    try {
      await turn(session, task, signal)
      let complete = false
      for (;;) {
        const event = await events.next()
        if (event.params.sessionId !== session.id) continue
        if (event.method === 'session.event' && z.object({
          type: z.literal('goal/change'), data: z.object({ operation: z.literal('complete') }),
        }).safeParse(event.params.event).success) complete = true
        if (complete && event.method === 'session.status' && event.params.status === 'idle') break
      }
    } finally {
      deadline.removeEventListener('abort', close)
      events.close()
    }
  }
}

async function collect(paths: Project, scenario: Scenario): Promise<Files> {
  const parts = ['home/sessions']
  if (scenario.delegate === 'acp' || scenario.delegate === 'dsh-sdk') parts.push('worker/sessions')
  if (scenario.setup !== 'git') parts.push('project')
  if (existsSync(join(paths.home, 'attachments'))) parts.push('home/attachments')
  const files = await readFiles(paths.root, parts)
  if (scenario.setup === 'git') {
    // Git metadata contains installation paths. Retain the declared working files only.
    for (const name of Object.keys({ ...scenario.files, ...scenario.expected })) {
      files.set('project/' + name, await readFile(join(paths.project, name)))
    }
  }
  for (const name of files.keys()) {
    if (/^(?:home|worker)\/sessions\//.test(name) && !/\.jsonl(?:\.zstd)?$/.test(name)) files.delete(name)
  }
  return files
}

/**
 * Compose scenario settings before the final privacy overlay on every profile.
 * @param scenario - recording plan.
 * @returns Ordered overlay contents. Invalid profile combinations fail before installation.
 */
export function overlays(scenario: Scenario): string[] {
  const { profile, preset, patch, live } = scenario
  if ((profile || scenario.sdkFollowups) && (scenario.readOnly || scenario.toolMode)) {
    throw new Error('readOnly and toolMode require the headless writer')
  }
  const result: string[] = []
  if (preset) {
    assert(profile === 'web' || profile === 'sdk-preset', 'A preset needs the Web or SDK preset profile')
    const id = profile === 'web' ? 'agent-presets' : 'agent-preset-registry'
    result.push(JSON.stringify([{ id, config: { default: preset } }]))
  }
  if (patch) result.push(patch)
  if (live) result.push(disableSessionUpload)
  return result
}

async function recordHeadless(
  args: string[], paths: Project, env: NodeJS.ProcessEnv, interrupt: AbortSignal, stop: AbortSignal,
) {
  try {
    const result = await execute(process.execPath, args, {
      cwd: paths.project, env, timeout: 180_000, maxBuffer: 4 * 1024 * 1024,
    }, AbortSignal.any([interrupt, stop]))
    assert(result.stdout.trim(), 'The writer returned no assistant text')
  } catch (error) {
    if (!stop.aborted && interrupt.aborted && error instanceof Error && 'signal' in error && error.signal === 'SIGKILL') return
    throw error
  }
}

/**
 * Produce one immutable fixture. Failed installations and recordings never replace an existing case.
 * @param scenario - release and intended behavior.
 * @param directory - destination catalog.
 * @param writers - private scratch directory for npm installations.
 * @param live - provider settings for explicit live recording, omitted for scripts.
 * @param signal - stop the active writer on command interruption.
 */
export async function record(
  scenario: Scenario, directory: string, writers: string, live: LiveModel | undefined, signal: AbortSignal,
) {
  const name = caseId(scenario)
  if (existsSync(join(directory, name))) throw new Error(`${name} already exists. Record in a new directory.`)
  if (Boolean(scenario.live) !== Boolean(live)) throw new Error('Select --live only for live recording scenarios')
  const config = overlays(scenario)
  const { bin, writer, modules } = await prepareWriter(writers, scenario.version, signal, scenario.plugins)
  await using paths = await workspace()
  if (scenario.plugins?.length || scenario.setup === 'tagged-team') await symlink(modules, join(paths.root, 'node_modules'), 'dir')
  await putFiles(paths.project, new Map(Object.entries(scenario.files ?? {}).map(([file, body]) => [file, Buffer.from(body)])))
  const code = createProjectCode()
  const prompt = `Remember our project code ${code} for later. ${scenario.task}`
  const interrupt = new AbortController()
  {
    const duringTool = scenario.fault === 'in-tool' ? interrupt : undefined
    await using browser = scenario.name === 'browser-actions' ? new BrowserModel() : undefined
    const respond = responder(scenario, paths.project, code, interrupt)
    await using local = live ? undefined : await startModel(async (request, index) => {
      if (browser && index === 1) {
        const tabs = lastResult(request)
        assert(tabs.includes('"tabs"'), tabs)
        await browser.connect(paths.root, signal)
      }
      if (browser && index === scenario.calls.length) {
        const { tabs } = z.object({ tabs: z.array(z.object({ title: z.string() })) }).parse(JSON.parse(lastResult(request)))
        assert(tabs.some(tab => tab.title === 'Saved'), 'The browser did not save the survey')
      }
      return respond(request)
    }, scenario.page, duringTool)
    const env = environment(paths, local ?? live!)
    await using resources = new WorkerModel()
    if (scenario.delegate) {
      assert(local, 'Delegations require scripted endpoints')
      config.unshift(await delegatedProfile(resources, scenario.delegate, paths, bin, env))
    }
    if (scenario.setup) {
      const extra = await prepareFixture(scenario.setup, paths, env, signal)
      if (extra) config.unshift(extra)
    }
    const patches = []
    for (const [index, overlay] of config.entries()) {
      const path = join(paths.root, `record-${index}.yml`)
      await writeFile(path, overlay)
      patches.push(path)
    }
    if (scenario.fullAccess) env.DSH_PERMISSION_MODE = 'danger-full-access'
    if (scenario.name === 'terminal-screen') env.PS1 = 'survey> '
    if (scenario.toolMode) env.DSH_TOOLS_MODE = scenario.toolMode
    if (scenario.page && local) env.DEEPSEEK_SEARCH_BASE_URL = local.url
    if (scenario.profile === 'acp') {
      await recordAcp([bin, '--profile', 'acp', ...patches.flatMap(path => ['--patch', path])], paths.project, env, prompt, signal)
    } else if (scenario.profile === 'web') {
      const args = [bin, '--profile', 'web', ...patches.flatMap(path => ['--patch', path])]
      await recordWeb(args, paths.project, env, prompt, signal, scenario.selectPreset)
    } else if (scenario.profile || scenario.sdkFollowups) {
      await recordSdk(bin, paths, env, scenario, patches, prompt, signal)
    } else {
      const args = [bin, '--profile', 'headless', ...patches.flatMap(path => ['--patch', path])]
      if (scenario.readOnly) {
        // Before 0.2.2 the headless profile exposed only the deployment setting.
        if (/^0\.(?:1\.|2\.[01]-)/.test(scenario.version)) env.DSH_PERMISSION_MODE = 'read-only'
        else args.push('--permission-mode', 'read-only', '--approval-policy', 'never')
      }
      if (scenario.auto) args.push('--permission-mode', 'auto', '--approval-policy', 'never')
      await recordHeadless([...args, prompt], paths, env, interrupt.signal, signal)
    }
    assert(!local || local.requests.some(request => JSON.stringify(request.messages).includes(code)),
      'The historical CLI did not send the project code')
  }
  signal.throwIfAborted()
  const files = await collect(paths, scenario)
  if (live) {
    for (const [file, raw] of files) {
      assert(!file.includes(live.apiKey) && !decoded(file, raw).includes(live.apiKey), 'Recording contains a live credential')
    }
  }
  await saveCase(directory, scenario, writer, files)
}
