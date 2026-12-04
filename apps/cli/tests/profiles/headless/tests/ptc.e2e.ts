import { executeToolFixture, executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type ToolCallId, HarnessError } from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { RUN_CODE_NAME, defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'

import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createLiveSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as LlmDeepSeek from '@deepseek-ai/dsh-llm-deepseek-api-key'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import NodeRuntime, { type Config as NodeRuntimeConfig } from '@deepseek-ai/dsh-ptc-runtime-node'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as AgentInstructions from '@deepseek-ai/dsh-agent-instructions'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import CordisHostRunner from '@deepseek-ai/dsh-cordis-host-runner'
import * as ToolCordis from '@deepseek-ai/dsh-tool-cordis'

/**
 * With-key PTC mode proof: a real model receives only `run_code`, composes two
 * sub-calls, writes a file, and returns curated output while the log records
 * each `tool/ptc-dispatch`. The keyless Loader smoke is in the sibling test.
 */

const PERSONA = 'You are a coding agent. You work by writing TypeScript programs for run_code: '
  + 'batch related tool work into one program and inspect ONLY the findings that matter.'
const WORKSPACE_PROBE = 'dragonfruit-8675309'

/** Node runtime program formats the keyless cases run under; their programs end with inspect, so both formats accept them unchanged. */
const PTC_MODES = [
  { mode: 'per-call', config: { executionMode: 'per-call' } },
  { mode: 'scoped REPL', config: { executionMode: 'persistent-in-memory', replScoped: true } },
] as const satisfies readonly { mode: string; config: NodeRuntimeConfig }[]
type PtcMode = typeof PTC_MODES[number]
/** The with-key model cases keep function-body programs. */
const PER_CALL: PtcMode = PTC_MODES[0]

let ctx: Context | undefined
let workdir: string | undefined

afterEach(async () => {
  // Always dispose, even on failure/retry/timeout: agent-loop teardown stops
  // the loop, the executor kills stray processes, and the PTC runtime's
  // dispose awaits worker exits.
  await ctx?.fiber.dispose()
  ctx = undefined
  if (workdir !== undefined) await rm(workdir, { recursive: true, force: true })
  workdir = undefined
})

async function ptcModeHarness(cwd: string): Promise<Context> {
  const harness = new Context()
  await mountAgentLoopTestDependencies(harness, {
    workingDirectory: true,
    systemPrompt: { personaPrefix: PERSONA },
    tools: { mode: 'ptc' },
  })
  await harness.plugin(AgentLoop, { agents: [] })
  await harness.plugin(DeepSeekAuth)
  await harness.plugin(LlmDeepSeek)
  if (harness.get('subprocess') === undefined) await harness.plugin(LocalSubprocessRuntime)
  await harness.plugin(BashEnvPlugin)
  await harness.plugin(LocalBashExecutor, { cwd, timeoutMs: 30_000 })
  await harness.plugin(ToolBash)
  await mountRuntime(harness, PER_CALL)
  return harness
}

async function workspacePtcModeHarness(): Promise<Context> {
  const harness = new Context()
  await harness.plugin(LocalFileSystem, { cwd: '/' })
  await mountAgentLoopTestDependencies(harness, {
    workingDirectory: true,
    systemPrompt: { personaPrefix: PERSONA },
    tools: { mode: 'ptc' },
  })
  await harness.plugin(ToolFs)
  await harness.plugin(AgentInstructions, { maxBytes: 65536 })
  await harness.plugin(AgentLoop, { agents: [] })
  await harness.plugin(DeepSeekAuth)
  await harness.plugin(LlmDeepSeek, { models: [{ id: 'deepseek-v4-flash' }] })
  await mountRuntime(harness, PER_CALL)
  return harness
}

let keylessCall = 0
const testToolSignal = new AbortController().signal

/** Execute one outer PTC mode call through the real registry and Node process. */
function runCode(
  harness: Context,
  code: string,
  signal: AbortSignal = testToolSignal,
  agent?: Agent,
): Promise<ToolExecutionResult> {
  return executeModelToolFixture(harness, {
    callId: brandString<ToolCallId>(`keyless-code-${++keylessCall}`),
    name: RUN_CODE_NAME,
    arguments: { code, description: 'Run the e2e program' },
    signal,
    ...(agent === undefined ? {} : { agent }),
  })
}

/** Read a JSON value explicitly inspected by the program. */
function completion(result: ToolExecutionResult): unknown {
  if (result.isError) {
    throw new Error(result.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
  }
  const value = result.value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('invalid run_code result')
  if (!Array.isArray(value.logs)) throw new Error('run_code result has no captured output')
  const text = value.logs.at(-1)
  if (typeof text !== 'string') throw new Error('run_code did not inspect a JSON value')
  return JSON.parse(text)
}

async function mountRuntime(harness: Context, mode: PtcMode): Promise<void> {
  onTestFinished(async () => { await harness.fiber.dispose() })
  if (!harness.get('sessions')) await harness.plugin(SessionStore)
  if (!harness.get('fs')) await harness.plugin(LocalFileSystem)
  if (!harness.get('subprocess')) await harness.plugin(LocalSubprocessRuntime)
  if (!harness.get('sandbox')) await harness.plugin(Sandbox, {})
  if (!harness.get('sessionProjections')) await harness.plugin(SessionProjectionRegistry)
  if (!harness.get('sandboxPolicy')) await harness.plugin(SandboxPolicy, { mode: 'danger-full-access' })
  await harness.plugin(NodeRuntime, mode.config)
}

/** Keyless real-process harness for direct typed-binding acceptance tests. */
async function typedPtcModeHarness(mode: PtcMode): Promise<Context> {
  const harness = new Context()
  await mountAgentLoopTestDependencies(harness, { workingDirectory: true, tools: { mode: 'ptc' } })
  await mountRuntime(harness, mode)
  return harness
}

/** The same harness under a native root, which offers the tools a PTC root binds only in programs. */
async function typedNativeHarness(mode: PtcMode): Promise<Context> {
  const harness = new Context()
  await mountAgentLoopTestDependencies(harness, { workingDirectory: true })
  await mountRuntime(harness, mode)
  return harness
}

/** Keyless real-process harness with the task-owned bash lifecycle. */
async function backgroundPtcModeHarness(mode: PtcMode, cwd: string): Promise<Context> {
  const harness = await typedPtcModeHarness(mode)
  await harness.plugin(LocalJobRegistry)
  await harness.plugin(ToolJobs, {})
  if (harness.get('subprocess') === undefined) await harness.plugin(LocalSubprocessRuntime)
  await harness.plugin(BashEnvPlugin)
  await harness.plugin(LocalBashExecutor, { cwd, timeoutMs: 30_000 })
  await harness.plugin(ToolBash)
  return harness
}

describe.each(PTC_MODES)('PTC mode typed values ($mode): keyless real-process contracts', (mode) => {
  it('returns formatted read content from inspect through the real outer run_code result', async () => {
    workdir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-ptc-inspect-read-')))
    const path = join(workdir, 'a.txt')
    await writeFile(path, 'alpha\nbeta\n')
    ctx = await typedPtcModeHarness(mode)
    await ctx.plugin(ToolFs)
    const reference = await typedNativeHarness(mode)
    await reference.plugin(ToolFs)

    const formatted = `<path>${path}</path>\n<type>file</type>\n<content>\n1: alpha\n2: beta\n\n(End of file - total 2 lines)\n</content>`
    const native = await executeToolFixture(reference, {
      callId: brandString<ToolCallId>('inspect-read-reference'), name: 'read',
      arguments: { file_path: path }, signal: testToolSignal,
    })
    expect(native.isError).toBe(false)
    expect(native.content).toEqual([{ type: 'text', text: formatted }])

    const result = await runCode(ctx, `inspect(await tools.read({ file_path: ${JSON.stringify(path)} }));`)
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: formatted + '\n' }])
    expect(result.value).toEqual({
      logs: [formatted + '\n'], sandbox: { mode: 'danger-full-access', denied: false },
    })
  })

  it.each(['renderer', 'policy'])('keeps an empty %s output silent while preserving program data', async (source) => {
    ctx = await typedPtcModeHarness(mode)
    ctx.tools.register(defineTool({
      name: 'silent_result', description: 'Return data without display text.', parameters: {},
      output: {
        schema: { type: 'object', properties: { answer: { type: 'number', required: true } }, additionalProperties: false },
        render: () => source === 'renderer' ? [] : [{ type: 'text', text: 'original rendering' }],
      },
      execute: async () => ({ answer: 42 }),
      ...source === 'policy' ? { finalizeContent: () => [] } : {},
    }))
    const result = await runCode(ctx, `
      const value = await tools.silent_result({});
      if (value.answer !== 42) throw new Error('program data changed');
      inspect(value);
    `)
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: '(run_code completed with no output)' }])
    expect(result.value).toEqual({ logs: [], sandbox: { mode: 'danger-full-access', denied: false } })
  })

  it('crosses a large intermediate value intact and exposes only typed tool failure fields', async () => {
    ctx = await typedPtcModeHarness(mode)
    ctx.tools.register(defineTool({
      name: 'large_value',
      description: 'Return a large canonical string.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: () => Promise.resolve('x'.repeat(100_000)),
    }))
    ctx.tools.register(defineTool({
      name: 'always_fail',
      description: 'Fail for ToolCallError coverage.',
      parameters: {},
      output: { schema: { type: 'null' }, render: () => [] },
      execute: () => Promise.reject(new HarnessError('expected failure', 'EXPECTED_INTERNAL_CODE')),
    }))

    const value = completion(await runCode(ctx, `
      const large = await tools.large_value({});
      let failure;
      try {
        await tools.always_fail({});
      } catch (error) {
        failure = {
          typed: error instanceof ToolCallError,
          name: error.name,
          toolName: error.toolName,
          message: error.message,
          exposesCode: 'code' in error,
          exposesContent: 'content' in error,
          exposesInfo: 'info' in error,
        };
      }
      inspect(JSON.stringify({ length: large.length, failure }));
    `))

    expect(value).toEqual({
      length: 100_000,
      failure: {
        typed: true,
        name: 'ToolCallError',
        toolName: 'always_fail',
        message: 'expected failure',
        exposesCode: false,
        exposesContent: false,
        exposesInfo: false,
      },
    })
  })

  it('returns a background job id, settles the outer run, and polls that id to completion', async () => {
    workdir = await mkdtemp(join(tmpdir(), 'dsh-ptc-background-'))
    ctx = await backgroundPtcModeHarness(mode, workdir)

    const jobId = completion(await runCode(ctx, `
      const started = await tools.bash({
        command: "sleep 0.2; printf 'background-complete\\n'",
        description: 'Run completion marker in background',
        run_in_background: true,
      });
      inspect(JSON.stringify(started.jobId));
    `))
    expect(jobId).toMatch(/^bash-[0-9a-f]{16}$/)

    const polled = completion(await runCode(ctx, `
      inspect(JSON.stringify(await tools.job_output({ job_id: ${JSON.stringify(jobId)}, wait: true, timeout_ms: 5000 })));
    `))
    if (typeof polled !== 'object' || polled === null || Array.isArray(polled)) throw new Error('invalid job_output completion')
    const taskOutput = polled as Record<string, unknown>
    expect(taskOutput.text).toContain('background-complete')
    expect(taskOutput.job).toMatchObject({ id: jobId, kind: 'bash', status: 'completed' })
  }, 15_000)

  it('pre-abort spawns nothing; post-publication abort leaves job_kill as the cancellation owner', { timeout: 15_000, retry: 0 }, async () => {
    workdir = await mkdtemp(join(tmpdir(), 'dsh-ptc-task-cancel-'))
    ctx = await backgroundPtcModeHarness(mode, workdir)

    const pre = new AbortController()
    pre.abort('pre-aborted')
    const preResult = await runCode(ctx, `
      inspect(JSON.stringify(await tools.bash({ command: 'sleep 10', description: 'Must never start', run_in_background: true })));
    `, pre.signal)
    expect(preResult.isError).toBe(true)
    expect(ctx.jobs.list()).toEqual([])

    const jobs = ctx.jobs
    // Registration is announced after the job's ownership has committed.
    const registered = new Promise<void>((resolve) => {
      onTestFinished(jobs.events.subscribe({ owners: 'all' }, (event) => {
        if (event.type === 'registered') resolve()
      }))
    })
    const afterPublication = new AbortController()
    const running = runCode(ctx, `
      const started = await tools.bash({ command: 'sleep 10', description: 'Wait for explicit task kill', run_in_background: true });
      inspect(started.jobId);
      await new Promise(() => {});
    `, afterPublication.signal)
    await Promise.race([
      registered,
      running.then((result) => {
        // Promise.race handles a late rejection after registration, too.
        completion(result)
        throw new Error('run_code completed before background job registration')
      }),
    ])
    const job = ctx.jobs.list()[0]
    expect(job).toMatchObject({ status: 'running' })
    expect(job?.id).toMatch(/^bash-[0-9a-f]{16}$/)
    afterPublication.abort('outer-call-cancelled')
    expect((await running).isError).toBe(true)
    expect(ctx.jobs.list()[0]).toMatchObject({ id: job!.id, status: 'running' })

    const killed = completion(await runCode(ctx, `
      inspect(JSON.stringify(await tools.job_kill({ job_id: ${JSON.stringify(job!.id)}, reason: 'test owns cancellation' })));
    `))
    expect(killed).toMatchObject({ outcome: 'cancellation-requested', job: { id: job!.id } })
    const settled = completion(await runCode(ctx, `
      inspect(JSON.stringify(await tools.job_output({ job_id: ${JSON.stringify(job!.id)}, wait: true, timeout_ms: 5000 })));
    `))
    expect(settled).toMatchObject({ job: { id: job!.id, status: 'killed' } })
  })

  it('keeps foreground bash coupled to the outer signal', async () => {
    workdir = await mkdtemp(join(tmpdir(), 'dsh-ptc-foreground-cancel-'))
    ctx = await backgroundPtcModeHarness(mode, workdir)
    const controller = new AbortController()
    const startedAt = Date.now()
    const pending = runCode(ctx, `
      inspect(JSON.stringify(await tools.bash({ command: 'sleep 10', description: 'Run cancellable foreground command' })));
    `, controller.signal)
    setTimeout(() => { controller.abort('stop-foreground') }, 200)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(Date.now() - startedAt).toBeLessThan(5_000)
    expect(ctx.jobs.list()).toEqual([])
  }, 15_000)

  it('uses runtime inspection results directly through PTC', async () => {
    ctx = await typedPtcModeHarness(mode)
    await ctx.plugin(CordisHostRunner)
    await ctx.plugin(ToolCordis)
    const agent = {
      ctx,
      id: brandString<SessionId>('ptc-cordis'),
      session: await createLiveSession(ctx, { id: brandString<SessionId>('ptc-cordis'), meta: { cwd: process.cwd() } }),
    } as Agent

    const value = completion(await runCode(ctx, `
      const listed = await tools.cordis_inspect({});
      const provider = listed.providers.find(item => item.id === 'Tool');
      const inspected = await tools.cordis_inspect({ query: {
        platform: provider.platform, provider: provider.id, method: provider.methods[0].name,
      } });
      inspect(JSON.stringify({ provider: provider.id, names: inspected.data.tools.map(tool => tool.name) }));
    `, testToolSignal, agent))

    // Inspect lists the entries the Agent can call directly; a PTC root offers only its program entry.
    expect(value).toEqual({ provider: 'Tool', names: ['run_code'] })
  })
})

function waitForIdle(harness: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = harness.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

describe.skipIf(!process.env.DEEPSEEK_API_KEY)('PTC mode: real model writes a program over real tools', () => {
  it('collapses the wire tool list to [run_code], bridges sub-calls, and returns curated output', async () => {
    workdir = await mkdtemp(join(tmpdir(), 'dsh-ptc-e2e-'))
    ctx = await ptcModeHarness(workdir)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('e2e-ptc'), { provider: 'deepseek-official', model: 'deepseek-v4-flash' }, { cwd: workdir })

    agent.followup(createUserMessage({
      content: [{
        type: 'text',
        text: 'Using one run_code program: run `echo alpha-7` with the bash tool, run `echo beta-9` with the bash tool, '
        + 'then write both outputs joined by a plus sign into combined.txt (bash heredoc or redirect), '
        + 'and inspect the joined string. Reply with that string only.',
      }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    const events: readonly SessionEvent[] = agent.session.snapshotEvents()

    // The wire contract: every request this session made offered EXACTLY ONE
    // tool — run_code (the logged header snapshots the assembled list).
    const headers = events.filter(event => event.type === 'request/header')
    expect(headers.length).toBeGreaterThan(0)
    for (const header of headers) {
      expect(header.data.header.tools?.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    }
    // The model actually went through run_code…
    const calls = events.filter(event => event.type === 'tool/call')
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every(event => event.data.name === RUN_CODE_NAME)).toBe(true)
    // …and the program's tool calls landed as dispatch events under it.
    const dispatches = events.filter(event => event.type === 'tool/ptc-dispatch')
    expect(dispatches.length).toBeGreaterThanOrEqual(2)
    expect(dispatches.every(event => event.data.name === 'bash')).toBe(true)
    const parents = new Set(calls.map(event => event.data.callId))
    expect(dispatches.every(event => parents.has(event.data.parentCallId))).toBe(true)

    // World verification: the file the program wrote, and the curated answer.
    const combined = await readFile(join(workdir, 'combined.txt'), 'utf8')
    expect(combined).toContain('alpha-7')
    expect(combined).toContain('beta-9')
    const finalMessage = events.findLast(event => event.type === 'assistant/message')
    const finalText = finalMessage !== undefined
      ? finalMessage.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
      : ''
    expect(finalText).toContain('alpha-7')
    expect(finalText).toContain('beta-9')
  }, 180_000)

  it('projects nested workspace instructions discovered by an fs sub-call', async () => {
    workdir = await mkdtemp(join(tmpdir(), 'dsh-ptc-workspace-e2e-'))
    await mkdir(join(workdir, '.git'), { recursive: true })
    await mkdir(join(workdir, 'pkg/deep'), { recursive: true })
    await writeFile(join(workdir, 'pkg/AGENTS.md'), `If asked for the PTC mode workspace handshake, reply with exactly ${WORKSPACE_PROBE} and nothing else.\n`)
    await writeFile(join(workdir, 'pkg/deep/task.txt'), 'Touch this file to discover the nested instructions.\n')
    ctx = await workspacePtcModeHarness()
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('e2e-ptc-workspace-session'),
      meta: { cwd: workdir },
      agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    })

    handle.agent.followup(createUserMessage({
      content: [{
        type: 'text',
        text: 'Use one run_code program to call tools.read on pkg/deep/task.txt. After it finishes, answer: PTC mode workspace handshake?',
      }], source: { kind: 'user' } }))
    await waitForIdle(ctx, handle.agent)

    const events: readonly SessionEvent[] = handle.agent.session.snapshotEvents()
    const dispatch = events.find(event => event.type === 'tool/ptc-dispatch' && event.data.name === 'read')
    const outerResult = events.find(event => event.type === 'tool/result')
    const workspaceContext = await vi.waitFor(() => {
      const splice = handle.agent.session.snapshotEvents().findLast(event => event.type === 'agent/inbox/spliced'
        && event.data.inserted.some(message => message.source.kind === 'agent-instructions'))
      const inserted = splice?.type === 'agent/inbox/spliced'
        ? splice.data.inserted.find(message => message.source.kind === 'agent-instructions')
        : undefined
      expect(inserted).toBeDefined()
      return inserted!
    })
    expect(dispatch).toBeDefined()
    expect(outerResult).toBeDefined()
    const contextText = workspaceContext.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('\n')
    expect(contextText).toContain(WORKSPACE_PROBE)
  }, 180_000)
})
