/** Record through an installed npm dsh CLI, with no in-process access to Session storage. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { putFiles, readFiles, saveCase, type Files } from './catalog.ts'
import { startModel, type Request } from './model.ts'
import { caseId, type Scenario } from './scenarios.ts'
import { disableSessionUpload, environment, type LiveModel, turn, workspace } from './workspace.ts'
import { prepareWriter } from './writers.ts'

const run = promisify(execFile)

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

function responder(scenario: Scenario, project: string, interrupt: AbortController) {
  let step = 0
  let workerStep = 0
  let retry = scenario.fault === 'retry'
  let overflow = scenario.fault === 'overflow'
  return (request: Request) => {
    if (/CONTEXT CHECKPOINT COMPACTION|acting as a compaction engine/.test(JSON.stringify(request.messages.at(-1)))) {
      const code = JSON.stringify(request.messages).match(/REEF-[A-F0-9]{10}/)?.[0]
      assert(code, 'The compaction request omitted the project code')
      return `Project code ${code}. The survey listing contains 1900 reef samples.`
    }
    if (!request.tools?.length) return 'Reef survey'
    if (scenario.children && !JSON.stringify(request.messages).includes('REEF-')) {
      if (scenario.name !== 'ralph') return 'The survey covers the south area.'
      if (workerStep++ === 0) return { name: 'read', input: { file_path: 'note.txt' } }
      if (workerStep > 2) throw new Error('Unexpected Ralph follow-up')
      return { name: 'structured_output', input: {
        status: 'complete', summary: 'Verified the south survey', evidence: ['note.txt says Area: south'],
        nextSteps: [], blocker: '',
      } }
    }
    if (retry) {
      retry = false
      return { status: 503 }
    }
    if (overflow && step === scenario.calls.length) {
      overflow = false
      return { status: 400 }
    }
    // The next request proves the writer reached its pre-request durability checkpoint.
    if (scenario.fault === 'interrupt' && step === scenario.calls.length) interrupt.abort()
    if (step > scenario.calls.length + (scenario.sdkFollowups?.length ?? 0) + 2) throw new Error('Unexpected additional model request')
    const call = scenario.calls[step++]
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
  bin: string, paths: Awaited<ReturnType<typeof workspace>>, env: NodeJS.ProcessEnv,
  tasks: NonNullable<Scenario['sdkFollowups']>, calls: Scenario['calls'],
) {
  const { DeepSeekHarness } = await import('@deepseek-ai/dsh-sdk-client')
  const pluginCalls = calls.filter(call => call.name === 'plugin_manager')
  const listPlugins = pluginCalls.length === 1 && pluginCalls[0]?.input.action === 'list_plugins'
  const client = new DeepSeekHarness({
    dshBin: bin, profile: 'sdk', env, cwd: paths.project, processCwd: paths.project, dshHome: paths.home,
    initializeTimeoutMs: 60_000, requestTimeoutMs: 120_000, approvalRequests: listPlugins,
    onUserQuestion: async () => ({ answers: [{ id: 'area', selected: ['South'] }] }),
  })
  try {
    const session = client.session()
    if (listPlugins) {
      client.client.start()
      client.client.onRequest(async (method, params) => {
        assert.equal(method, 'approval/request')
        assert.equal(params.sessionId, session.id)
        assert.equal(params.toolName, 'plugin_manager')
        return { outcome: 'allowed-once' }
      })
    }
    for (const task of tasks) {
      if (typeof task !== 'string') {
        await session.setWorkingDirectory(join(paths.project, task.cd))
        continue
      }
      await turn(session, task)
    }
  } finally {
    await client.close()
  }
}

async function collect(root: string): Promise<Files> {
  const parts = ['home/sessions', 'project']
  if (existsSync(join(root, 'home/attachments'))) parts.push('home/attachments')
  const files = await readFiles(root, parts)
  for (const name of files.keys()) {
    if (name.startsWith('home/sessions/') && !/\.jsonl(?:\.zstd)?$/.test(name)) files.delete(name)
  }
  return files
}

/**
 * Produce one immutable fixture. A failed installation, task or evidence check
 * leaves the existing catalog unchanged.
 * @param scenario - release and intended behavior.
 * @param directory - destination catalog.
 * @param writers - private scratch directory for npm installations.
 * @param live - provider settings for explicit live recording, omitted for scripts.
 */
export async function record(scenario: Scenario, directory: string, writers: string, live?: LiveModel) {
  const name = caseId(scenario)
  if (existsSync(join(directory, name))) throw new Error(`${name} already exists. Record in a new directory.`)
  if (scenario.live && !live) throw new Error('Live recording requires DEEPSEEK_API_KEY and --live')
  const { bin, writer } = await prepareWriter(writers, scenario.version)
  const paths = await workspace()
  try {
    await putFiles(paths.project, new Map(Object.entries(scenario.files ?? {}).map(([file, body]) => [file, Buffer.from(body)])))
    const code = 'REEF-' + randomBytes(5).toString('hex').toUpperCase()
    const prompt = `Remember our project code ${code} for later. ${scenario.task}`
    const args = [bin, '--profile', 'headless']
    if (scenario.readOnly) args.push('--permission-mode', 'read-only', '--approval-policy', 'never')
    const overlay = scenario.live ? disableSessionUpload : scenario.patch
    if (overlay) {
      const patch = join(paths.root, 'record.yml')
      await writeFile(patch, overlay)
      args.push('--patch', patch)
    }
    const interrupt = new AbortController()
    const local = scenario.live ? undefined : await startModel(responder(scenario, paths.project, interrupt))
    try {
      const env = environment(paths, local ?? live!)
      if (scenario.code) env.DSH_TOOLS_MODE = scenario.code
      if (scenario.sdkFollowups) {
        await recordSdk(bin, paths, env, [prompt, ...scenario.sdkFollowups], scenario.calls)
      } else {
        const task = run(process.execPath, [...args, prompt], {
          cwd: paths.project, env, timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
        })
        interrupt.signal.addEventListener('abort', () => task.child.kill('SIGKILL'), { once: true })
        if (scenario.fault === 'interrupt') {
          await assert.rejects(task, { signal: 'SIGKILL' })
          assert(interrupt.signal.aborted, 'The historical writer timed out before the checkpoint')
        } else {
          assert((await task).stdout.trim(), 'The writer returned no assistant text')
        }
      }
      assert(!local || local.requests.some(request => JSON.stringify(request.messages).includes(code)),
        'The historical CLI did not send the project code')
    } finally {
      await local?.close()
    }
    const files = await collect(paths.root)
    await saveCase(directory, scenario, writer, files)
  } finally {
    await paths.dispose()
  }
}
