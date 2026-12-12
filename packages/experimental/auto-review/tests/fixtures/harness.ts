/**
 * Real composition for Auto mode tests: the production agent loop, tool
 * pipeline, approval, permission presets, filesystem, sandbox policy, and the
 * Auto mode plugin. Only the model provider is scripted.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  createUserMessage,
  LlmAdapter,
  ReasoningEffortId,
  resolveRetryPolicy,
  ToolCallId,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type MessageSource,
  type ResolvedRetryPolicy,
  type RetryPolicyConfig,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import PermissionPresetService, { AUTO_PRESET } from '@deepseek-ai/dsh-permission-presets'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ApprovalService, { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import * as AutoReview from '@deepseek-ai/dsh-experimental-auto-review'
import type { AutoReviewRecord } from '@deepseek-ai/dsh-experimental-auto-review'

/** Provider route of the scripted adapter. */
export const PROVIDER = 'test'
/** Main model of created agents. */
export const MAIN_MODEL = 'main'

/** One scripted model answer: fixed chunks, or a generator that sees the request. */
export type Script = readonly StreamChunk[] | ((options: GenerateOptions) => AsyncIterable<StreamChunk>)

/** Scripted provider: main-agent and review requests have separate queues. */
export class ScriptedAdapter extends LlmAdapter {
  readonly main: Script[] = []
  readonly reviews: Script[] = []
  readonly mainRequests: GenerateOptions[] = []
  readonly reviewRequests: GenerateOptions[] = []
  /** Context window by model id; absent models declare none. */
  readonly windows = new Map<string, number>()
  /** Output-token cap by model id; absent models declare none. */
  readonly outputCaps = new Map<string, number>()
  /** Values model resolution rejects with, by model id. */
  readonly broken = new Map<string, unknown>()
  /** Retry policy for the scripted provider; defaults to no provider retries so error tests fail fast. */
  readonly retryPolicy: ResolvedRetryPolicy

  constructor(retryPolicy: RetryPolicyConfig = { mode: 'normal', maxRetries: 0 }) {
    super()
    this.retryPolicy = resolveRetryPolicy(retryPolicy, 'test retryPolicy')
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return this.retryPolicy
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    // Reject with the configured value, which need not be an Error.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    if (this.broken.has(model)) return Promise.reject(this.broken.get(model))
    const window = this.windows.get(model)
    const cap = this.outputCaps.get(model)
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...window === undefined ? {} : { context: { contextWindow: window } },
      ...cap === undefined ? {} : { defaultMaxTokens: cap },
      reasoning: { efforts: [{ id: ReasoningEffortId('low'), name: 'Low' }, { id: ReasoningEffortId('high'), name: 'High' }] },
    })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const review = options.purpose === 'auto-review'
    ;(review ? this.reviewRequests : this.mainRequests).push(options)
    const script = (review ? this.reviews : this.main).shift()
    if (script === undefined) throw new Error(`${review ? 'review' : 'main'} script exhausted`)
    if (typeof script === 'function') {
      yield* script(options)
      return
    }
    yield* script
  }
}

/** A text answer that stops normally. */
export function textChunks(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/** One review answer: a `verdict` tool call listing one entry per argument. */
export function verdictChunks(...entries: readonly Record<string, unknown>[]): StreamChunk[] {
  return callChunks([{ id: 'verdict-1', name: 'verdict', args: { verdicts: entries } }])
}

/** A response with tool calls. */
export function callChunks(calls: readonly { readonly id: string; readonly name: string; readonly args: unknown }[]): StreamChunk[] {
  const chunks: StreamChunk[] = []
  calls.forEach((call, index) => {
    const id = ToolCallId(call.id)
    const args = typeof call.args === 'string' ? call.args : JSON.stringify(call.args)
    chunks.push(
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: args },
      { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: args } },
    )
  })
  chunks.push({ type: 'finish', reason: { kind: 'tool-calls' } })
  return chunks
}

/** A request failure. */
export function failureChunks(code: string, message: string, providerRetryAfterMs?: number): StreamChunk[] {
  return [{
    type: 'finish',
    reason: {
      kind: 'error',
      failure: { code, message, ...providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs } },
    },
  }]
}

/** Auto mode plugin config as cordis.yml would supply it. */
export interface AutoReviewTestConfig {
  readonly model?: { provider: string; model: string; reasoningEffort?: string } | null
  readonly safeCalls?: boolean
}

/** A mounted composition and its owned resources. */
export interface Harness {
  readonly ctx: Context
  readonly adapter: ScriptedAdapter
  readonly workspace: string
  /** Bodies run per fixture tool name. */
  readonly runs: Map<string, number>
  /** The Auto mode plugin fiber. */
  readonly auto: { dispose(): Promise<void> }
  /** Create a production agent in a fresh Session under the workspace. */
  agent(id: string, options?: { readonly auto?: boolean; readonly never?: boolean; readonly model?: string }): Promise<Agent>
  /** Queue one user message, run the turn, and wait until the agent is idle. */
  turn(agent: Agent, text: string, source?: MessageSource): Promise<void>
  dispose(): Promise<void>
}

/** Fixture tools: names the safe-call list treats as reviewed or read-only. */
export const FIXTURE_TOOLS = ['probe', 'other', 'read', 'write'] as const

/**
 * Mount the composition. The caller disposes it.
 * @param config - Auto mode plugin config.
 * @param options - whether to load Auto mode at all.
 * @returns the mounted harness.
 */
export async function mountHarness(
  config: AutoReviewTestConfig = {},
  options: {
    readonly loadAuto?: boolean
    readonly omitPreset?: 'workspace-write' | 'danger-full-access'
    readonly retryPolicy?: RetryPolicyConfig
  } = {},
): Promise<Harness> {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'dsh-auto-review-')))
  const ctx = new Context()
  const adapter = new ScriptedAdapter(options.retryPolicy)
  const runs = new Map<string, number>()
  let auto: { dispose(): Promise<void> } = { dispose: () => Promise.resolve() }
  const agents: { dispose(): Promise<void> }[] = []
  const dispose = async (): Promise<void> => {
    try {
      for (const handle of agents.splice(0).toReversed()) await handle.dispose()
      await ctx.fiber.dispose()
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  }
  try {
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
    ctx.provide('shell', {
      sandboxMode: 'workspace-write',
      resolve() { throw new Error('Auto mode tests run no shell commands') },
      run() { throw new Error('Auto mode tests run no shell commands') },
      start() { throw new Error('Auto mode tests run no shell commands') },
    })
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    await ctx.plugin(PermissionPresetService, {
      presets: {
        'read-only': { sandbox: 'read-only', approval: 'ask' },
        ...options.omitPreset === 'workspace-write' ? {} : { 'workspace-write': { sandbox: 'workspace-write' as const, approval: 'ask' as const } },
        ...options.omitPreset === 'danger-full-access' ? {} : { 'danger-full-access': { sandbox: 'danger-full-access' as const, approval: 'never' as const } },
      },
      defaultPreset: 'read-only',
    })
    ctx.llm.registerAdapter([PROVIDER], adapter)
    for (const name of FIXTURE_TOOLS) {
      ctx.tools.register(defineContentToolFixture({
        name,
        description: `The ${name} tool.`,
        parameters: { path: { type: 'string' }, file_path: { type: 'string' } },
        async execute() {
          runs.set(name, (runs.get(name) ?? 0) + 1)
          return [{ type: 'text', text: `${name} ran` }]
        },
      }))
    }
    if (options.loadAuto !== false) auto = await ctx.plugin(AutoReview, config)
    await mountAgentLoopTestHarness(ctx)
  } catch (error) {
    await dispose()
    throw error
  }
  return {
    ctx,
    adapter,
    workspace,
    runs,
    auto,
    async agent(id, agentOptions = {}) {
      const handle = await ctx.agents.create({
        sessionId: SessionId(id),
        meta: { cwd: workspace },
        agentOptions: { provider: PROVIDER, model: agentOptions.model ?? MAIN_MODEL },
      })
      agents.push(handle)
      const agent = handle.agent
      if (agentOptions.auto !== false) ctx.permissionPresets.set(agent.session, AUTO_PRESET)
      if (agentOptions.never === true) setApprovalPolicy(agent.session, 'never')
      return agent
    },
    async turn(agent, text, source = { kind: 'user' }) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source }))
      await agent.whenIdle()
    },
    dispose,
  }
}

/** Every Auto mode record of a Session, in log order. */
export function reviewRecords(events: readonly SessionEvent[]): AutoReviewRecord[] {
  return events.flatMap((event) => {
    const record = pluginRecordOf(event)
    return record?.type === 'plugin:auto-review/review' ? [record.data as AutoReviewRecord] : []
  })
}

/** Tool results of a Session, in log order: call id, error code, and text. */
export function toolResults(events: readonly SessionEvent[]): { callId: string; code: string | undefined; text: string }[] {
  return events.flatMap(event => event.type === 'tool/result'
    ? [{
      callId: event.data.message.toolCallId,
      code: event.data.error?.code,
      text: event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''),
    }]
    : [])
}
