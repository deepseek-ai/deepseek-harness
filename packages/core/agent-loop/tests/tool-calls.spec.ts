/**
 * Exercises scheduler ordering and cancellation with deterministic gated tools.
 * ACP expected outputs own transcript-facing coverage.
 */
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as PtcToolRegistry from '@deepseek-ai/dsh-tool-registry-ptc'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type ToolCallId, StreamChunk  } from '@deepseek-ai/dsh-llm'
import { SessionEvent, type SessionId, TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import ToolRuntime, { TOOL_ABORTED_BEFORE_DISPATCH, type PostToolDecision, type PreToolDecision } from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse } from './mock-adapter.ts'
import { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { PtcRunRequest, PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'p': { kind: 'p' } & ContextFormed
  }
}

async function harness(adapter: MockAdapter, maxParallelToolCalls?: number) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {
    agents: [],
    ...maxParallelToolCalls === undefined ? {} : { maxParallelToolCalls },
  })
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

/** The stages of every pipeline `ctx.tools.execute()` creates while a spy replaces them. */
const pipelineStages = ToolExecutionPipeline.prototype
// oxlint-disable-next-line typescript/unbound-method -- each replacement calls the original stage with its pipeline as `this`
const { executionMode, prepare, dispatch, complete } = pipelineStages

/** Restore every replaced pipeline stage when the test ends. */
function restoreStagesAfterTest(): void {
  onTestFinished(() => { vi.restoreAllMocks() })
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') { dispose(); resolve() }
    })
  })
}

function events(agent: Agent): readonly SessionEvent[] {
  return agent.session.snapshotEvents()
}

/** Build one assistant response containing the supplied tool calls. */
function multiCall(calls: { id: string; name: string; args: object }[]): StreamChunk[] {
  const chunks: StreamChunk[] = []
  calls.forEach((call, index) => {
    chunks.push(
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'block-end', index, block: { type: 'tool-call', id: brandString<ToolCallId>(call.id), name: call.name, arguments: JSON.stringify(call.args) } },
    )
  })
  chunks.push(
    { type: 'usage', usage: { inputTokens: 5, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  )
  return chunks
}

/** A tool whose calls block until the test releases them by callId. */
function gatedTool(name: string, parallel: boolean) {
  const gates = new Map<string, () => void>()
  const started: string[] = []
  const tool = defineContentToolFixture({
    name,
    description: `gated ${name}`,
    parameters: { id: { type: 'string', required: true } },
    ...parallel ? { isConcurrencySafe: () => true } : {},
    async execute(args) {
      started.push(args.id)
      await new Promise<void>((resolve) => { gates.set(args.id, resolve) })
      return [{ type: 'text', text: `done-${args.id}` }]
    },
  })
  return {
    tool,
    started,
    release(id: string) { gates.get(id)?.(); gates.delete(id) },
    pending() { return [...gates.keys()] },
  }
}

function gatedParallelTool(name: string) {
  return gatedTool(name, true)
}

function gatedExclusiveTool(name: string) {
  return gatedTool(name, false)
}

/** Poll until `predicate` holds, letting microtasks/timers drain between checks. */
async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !predicate(); i++) await new Promise(r => setTimeout(r, 0))
  if (!predicate()) throw new Error('until: condition never held')
}

describe('tool-call scheduler: grouping and barriers', () => {
  it('runs parallel-safe siblings concurrently (all start before any completes)', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }, { id: 'c3', name: 'p', args: { id: '3' } }]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 3)
    expect(gated.started).toEqual(['1', '2', '3'])
    gated.release('1'); gated.release('2'); gated.release('3')
    await waitForIdle(ctx, agent)
  })

  it('an exclusive call between two parallel-safe calls forms a barrier (3 groups)', async () => {
    const order: string[] = []
    const adapter = new MockAdapter([
      multiCall([
        { id: 'c1', name: 'r', args: { id: 'A1' } },
        { id: 'c2', name: 'w', args: { id: 'A2' } },
        { id: 'c3', name: 'r', args: { id: 'A3' } },
      ]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter)
    ctx.tools.register(defineContentToolFixture({
      name: 'r', description: 'read', parameters: { id: { type: 'string', required: true } },
      isConcurrencySafe: () => true,
      async execute(args) { order.push(`r-start-${args.id}`); order.push(`r-end-${args.id}`); return [{ type: 'text', text: 'r' }] },
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'w', description: 'write', parameters: { id: { type: 'string', required: true } },
      async execute(args) { order.push(`w-${args.id}`); return [{ type: 'text', text: 'w' }] },
    }))
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    expect(order).toEqual(['r-start-A1', 'r-end-A1', 'w-A2', 'r-start-A3', 'r-end-A3'])
  })

  it('rejects pending calls whose original registration was replaced', async () => {
    const adapter = new MockAdapter([
      multiCall([
        { id: 'c1', name: 'replace', args: { id: '0' } },
        { id: 'c2', name: 'x', args: { id: '1' } },
        { id: 'c3', name: 'x', args: { id: '2' } },
      ]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter)
    const replacement = gatedExclusiveTool('x')
    const disposeSafe = ctx.tools.register(defineContentToolFixture({
      name: 'x',
      description: 'initially safe',
      parameters: { id: { type: 'string', required: true } },
      isConcurrencySafe: () => true,
      async execute(args) { return [{ type: 'text', text: `old-${args.id}` }] },
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'replace',
      description: 'replace x',
      parameters: { id: { type: 'string', required: true } },
      async execute() {
        disposeSafe()
        ctx.tools.register(replacement.tool)
        return [{ type: 'text', text: 'replaced' }]
      },
    }))
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(replacement.started).toEqual([])
    expect(events(agent).filter(event => event.type === 'tool/result').slice(1).map(event => event.data.error?.code))
      .toEqual(['UNKNOWN_TOOL', 'UNKNOWN_TOOL'])
  })

  it('drains started calls and rejects unstarted calls after replacement', async () => {
    const adapter = new MockAdapter([
      multiCall([
        { id: 'c1', name: 'x', args: { id: '1' } },
        { id: 'c2', name: 'x', args: { id: '2' } },
        { id: 'c3', name: 'x', args: { id: '3' } },
      ]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter, 2)
    const initial = gatedParallelTool('x')
    const replacement = gatedExclusiveTool('x')
    const disposeInitial = ctx.tools.register(initial.tool)
    ctx.on('tools/result', (exec) => {
      if (exec.callId !== brandString<ToolCallId>('c1')) return
      disposeInitial()
      ctx.tools.register(replacement.tool)
    })
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => initial.started.length === 2)
    initial.release('1')
    await until(() => events(agent).some(event =>
      event.type === 'tool/result' && event.data.message.source.callId === brandString<ToolCallId>('c1')))
    await new Promise(r => setTimeout(r, 5))
    expect(replacement.started).toEqual([])
    initial.release('2')
    await waitForIdle(ctx, agent)
    expect(replacement.started).toEqual([])
    expect(events(agent).filter(event => event.type === 'tool/result').at(-1)?.data.error?.code).toBe('UNKNOWN_TOOL')
  })
})

describe('tool-call scheduler: model-order results despite out-of-order settlement', () => {
  it('commits tool/result in model order even when a later call settles first', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 2)
    gated.release('2')
    await new Promise(r => setTimeout(r, 5))
    const beforeFirst = events(agent).filter(e => e.type === 'tool/result')
    expect(beforeFirst).toEqual([])
    gated.release('1')
    await waitForIdle(ctx, agent)

    const results = events(agent).filter(e => e.type === 'tool/result')
    expect(results.map(e => e.data.message.source.callId)).toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2')])
  })

  it('derived history pairs calls in model order regardless of tool/call log interleaving', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 2)
    gated.release('2'); gated.release('1')
    await waitForIdle(ctx, agent)

    const messages = agent.session.deriveMessages()
    const toolResults = messages.filter(m => m.role === 'tool')
    expect(toolResults.map(b => b.toolCallId)).toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2')])
  })
})

describe('tool-call scheduler: rolling pool honors maxParallelToolCalls', () => {
  it.each([
    { loopLimit: 2, expected: 2 },
    { loopLimit: 1, expected: 1 },
    { loopLimit: undefined, expected: 10 },
  ])('uses $expected parallel calls with loop limit $loopLimit', async ({ loopLimit, expected }) => {
    const adapter = new MockAdapter([
      multiCall(Array.from({ length: 12 }, (_, n) => ({ id: `c${n}`, name: 'overlap', args: {} }))),
      textResponse('done'),
    ])
    const ctx = await harness(adapter, loopLimit)
    onTestFinished(() => ctx.fiber.dispose())
    let active = 0
    let peak = 0
    ctx.tools.register(defineContentToolFixture({
      name: 'overlap', description: 'Observe simultaneous tool bodies.', parameters: {},
      isConcurrencySafe: () => true,
      async execute() {
        peak = Math.max(peak, ++active)
        // Let the scheduler start every available sibling before any body settles.
        await new Promise<void>(resolve => setImmediate(resolve))
        active--
        return [{ type: 'text', text: 'done' }]
      },
    }))
    const agent = await ctx.agentLoop.create(brandString<SessionId>('override'), { provider: 'mock', model: 'mock' })
    const idle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await idle
    expect(peak).toBe(expected)
    expect(active).toBe(0)
    expect(events(agent).filter(event => event.type === 'tool/result')).toHaveLength(12)
  })

  it.each([0, 1.5])('rejects an invalid per-call concurrency override %s', async (maxParallelToolCalls) => {
    const ctx = await harness(new MockAdapter([]))
    onTestFinished(() => ctx.fiber.dispose())
    await expect(ctx.tools.execute({ calls: [], signal: new AbortController().signal, maxParallelToolCalls }))
      .rejects.toThrow('maxParallelToolCalls must be a positive integer')
  })

  it('rejects invalid global maxParallelToolCalls config at plugin load', async () => {
    await expect(harness(new MockAdapter([]), 0)).rejects.toThrow()
    await expect(harness(new MockAdapter([]), 1.5)).rejects.toThrow()
  })

  it('starts at most the cap, replenishing as calls settle', async () => {
    const adapter = new MockAdapter([
      multiCall([1, 2, 3, 4].map(n => ({ id: `c${n}`, name: 'p', args: { id: String(n) } }))),
      textResponse('done'),
    ])
    const ctx = await harness(adapter, 2)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 2)
    await new Promise(r => setTimeout(r, 5))
    expect(gated.started).toEqual(['1', '2'])
    gated.release('1')
    await until(() => gated.started.length === 3)
    expect(gated.started).toEqual(['1', '2', '3'])
    expect(events(agent)
      .filter(e => e.type === 'tool/call' || e.type === 'tool/result')
      .map(e => e.type === 'tool/call'
        ? `${e.type}:${String(e.data.callId)}`
        : `${e.type}:${String(e.data.message.source.callId)}`)
      .slice(0, 4))
      .toEqual(['tool/call:c1', 'tool/call:c2', 'tool/result:c1', 'tool/call:c3'])
    gated.release('2'); gated.release('3')
    await until(() => gated.started.length === 4)
    gated.release('4')
    await waitForIdle(ctx, agent)
    expect(events(agent).filter(e => e.type === 'tool/result').map(e => e.data.message.source.callId))
      .toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2'), brandString<ToolCallId>('c3'), brandString<ToolCallId>('c4')])
  })

  it('maxParallelToolCalls: 1 is fully serial (no second start before the first settles)', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter, 1)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 1)
    await new Promise(r => setTimeout(r, 5))
    expect(gated.started).toEqual(['1'])
    gated.release('1')
    await until(() => gated.started.length === 2)
    gated.release('2')
    await waitForIdle(ctx, agent)
  })

  it('applies the configured cap to every factory-created agent', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }]),
      textResponse('done'),
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [], maxParallelToolCalls: 1 })
    ctx.llm.registerAdapter(['mock'], adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 1)
    await new Promise(r => setTimeout(r, 5))
    expect(gated.started).toEqual(['1'])
    gated.release('1')
    await until(() => gated.started.length === 2)
    gated.release('2')
    await waitForIdle(ctx, agent)
  })

})

describe('tool-call scheduler: ordered middleware and additional contexts', () => {
  it('tools/pre-execute and tools/post-execute observe model call order', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }, { id: 'c3', name: 'p', args: { id: '3' } }]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const pre: string[] = []
    const post: string[] = []
    ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => { pre.push(String(exec.callId)); return next() })
    ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => { post.push(String(exec.callId)); return next() })
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 3)
    gated.release('3'); gated.release('2'); gated.release('1')
    await waitForIdle(ctx, agent)

    expect(pre).toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2'), brandString<ToolCallId>('c3')].map(String))
    expect(post).toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2'), brandString<ToolCallId>('c3')].map(String))
  })

  it('injects additional contexts in model call order, not settlement order', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter, 2)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    ctx.on('tools/post-execute', async (exec, _result): Promise<PostToolDecision> =>
      ({ kind: 'accept', additionalContexts: [createUserMessage({
        content: [{ type: 'text', text: `ctx-${exec.callId}` }], source: { kind: 'p' },
      })] }))
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 2)
    gated.release('2'); gated.release('1')
    await waitForIdle(ctx, agent)

    const log = events(agent)
    const contextTexts = log.filter(e => e.type === 'user/message' && e.data.source.kind !== 'user')
      .map(e => ((e.data as { content: { text: string }[] }).content[0]!).text)
    expect(contextTexts).toEqual(['ctx-c1', 'ctx-c2'])
    const lastResult = log.findLastIndex(e => e.type === 'tool/result')
    const firstContext = log.findIndex(e => e.type === 'user/message' && e.data.source.kind !== 'user')
    expect(lastResult).toBeLessThan(firstContext)
  })

  it('orders pre-execute denials and errors without dispatching them', async () => {
    const adapter = new MockAdapter([
      multiCall([
        { id: 'c1', name: 'p', args: { id: '1' } },
        { id: 'c2', name: 'p', args: { id: '2' } },
        { id: 'c3', name: 'p', args: { id: '3' } },
      ]),
      textResponse('done'),
    ])
    const ctx = await harness(adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const post: string[] = []
    ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      if (exec.callId === brandString<ToolCallId>('c2')) {
        return {
          kind: 'deny',
          reason: 'blocked by policy',
          info: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'exact scope was not authorized' },
        }
      }
      if (exec.callId === brandString<ToolCallId>('c3')) throw new Error('pre exploded')
      return next()
    })
    ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => {
      post.push(String(exec.callId))
      return next()
    })
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 1)
    gated.release('1')
    await waitForIdle(ctx, agent)

    expect(gated.started).toEqual(['1'])
    expect(post).toEqual(['c1', 'c2'])
    const results = events(agent).filter(e => e.type === 'tool/result')
    expect(results.map(e => e.data.message.source.callId)).toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2'), brandString<ToolCallId>('c3')])
    expect((results[1]!.data.message.content[0] as { text: string }).text).toContain('blocked by policy')
    expect(results[1]!.data.error).toEqual({
      name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'exact scope was not authorized',
    })
    expect((results[2]!.data.message.content[0] as { text: string }).text).toContain('pre exploded')
  })
})

describe('tool-call scheduler: abort handling', () => {
  it('starts no calls when the signal is already aborted before a parallel group', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }]),
      textResponse('should never be requested'),
    ])
    const ctx = await harness(adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'assistant/message') {
        agent.cancel({ kind: 'user' })
      }
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    expect(gated.started).toEqual([])
    expect(events(agent).filter(e => e.type === 'tool/call').map(e => e.data.callId))
      .toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2')])
    expect(events(agent).filter(e => e.type === 'tool/result').map(e => ({
      callId: e.data.message.source.callId,
      isError: e.data.message.isError,
      error: e.data.error,
    }))).toEqual([
      { callId: brandString<ToolCallId>('c1'), isError: true, error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH } },
      { callId: brandString<ToolCallId>('c2'), isError: true, error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH } },
    ])
  })

  it('skips dispatch and stops starting siblings when abort fires during ordered pre-execute', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'c1', name: 'p', args: { id: '1' } }, { id: 'c2', name: 'p', args: { id: '2' } }]),
      textResponse('should never be requested'),
    ])
    const ctx = await harness(adapter)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })
    ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      if (exec.callId === brandString<ToolCallId>('c1')) {
        agent.cancel({ kind: 'user' })
      }
      return next()
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    expect(gated.started).toEqual([])
    expect(events(agent).filter(e => e.type === 'tool/call').map(e => e.data.callId))
      .toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2')])
    expect(events(agent).filter(e => e.type === 'tool/result').map(e => ({
      callId: e.data.message.source.callId,
      isError: e.data.message.isError,
      error: e.data.error,
    }))).toEqual([
      { callId: brandString<ToolCallId>('c1'), isError: true, error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH } },
      { callId: brandString<ToolCallId>('c2'), isError: true, error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH } },
    ])
  })

  it('stops replenishing after abort, commits started results, and parks accepted additional contexts', async () => {
    const adapter = new MockAdapter([
      multiCall([1, 2, 3, 4].map(n => ({ id: `c${n}`, name: 'p', args: { id: String(n) } }))),
      textResponse('after wake'),
    ])
    const ctx = await harness(adapter, 2)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => ({
      ...await next(),
      additionalContexts: [createUserMessage({
        content: [{ type: 'text', text: `ctx-${exec.callId}` }], source: { kind: 'p' },
      })],
    }))
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 2)
    agent.cancel({ kind: 'user' })
    gated.release('1')
    gated.release('2')
    await waitForIdle(ctx, agent)

    expect(gated.started).toEqual(['1', '2'])
    expect(events(agent).filter(e => e.type === 'tool/call').map(e => e.data.callId))
      .toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2'), brandString<ToolCallId>('c3'), brandString<ToolCallId>('c4')])
    expect(events(agent).filter(e => e.type === 'tool/result').map(e => e.data.message.source.callId))
      .toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2'), brandString<ToolCallId>('c3'), brandString<ToolCallId>('c4')])
    expect(events(agent).filter(e => e.type === 'tool/result').slice(-2).map(e => ({
      callId: e.data.message.source.callId,
      isError: e.data.message.isError,
      error: e.data.error,
    })))
      .toEqual([
        {
          callId: brandString<ToolCallId>('c3'),
          isError: true,
          error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
        },
        {
          callId: brandString<ToolCallId>('c4'),
          isError: true,
          error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
        },
      ])
    const settled = events(agent).filter(e => e.type === 'tool/result'
      || (e.type === 'user/message' && e.data.source.kind !== 'user'))
    expect(settled.map(e => e.type))
      .toEqual(['tool/result', 'tool/result', 'tool/result', 'tool/result'])
    expect(agent.inbox.nextStep.map(message => message.content[0]))
      .toEqual([
        { type: 'text', text: 'ctx-c1' },
        { type: 'text', text: 'ctx-c2' },
      ])

    const idle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'wake' }], source: { kind: 'user' } }))
    await idle

    expect(events(agent).flatMap(e =>
      e.type === 'user/message'
        && e.data.source.kind !== 'user'
        && e.data.content[0]?.type === 'text'
        ? [e.data.content[0].text]
        : []))
      .toEqual(['ctx-c1', 'ctx-c2'])
  })

  it('does not run an exclusive barrier after a parallel group aborts', async () => {
    const adapter = new MockAdapter([
      multiCall([
        { id: 'c1', name: 'p', args: { id: '1' } },
        { id: 'c2', name: 'p', args: { id: '2' } },
        { id: 'c3', name: 'x', args: { id: '3' } },
      ]),
      textResponse('should never be requested'),
    ])
    const ctx = await harness(adapter, 2)
    const gated = gatedParallelTool('p')
    const exclusive: string[] = []
    ctx.tools.register(gated.tool)
    ctx.tools.register(defineContentToolFixture({
      name: 'x',
      description: 'exclusive',
      parameters: { id: { type: 'string', required: true } },
      async execute(args) { exclusive.push(args.id); return [{ type: 'text', text: 'x' }] },
    }))
    const agent = await ctx.agentLoop.create(brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.length === 2)
    agent.cancel({ kind: 'user' })
    gated.release('1')
    gated.release('2')
    await waitForIdle(ctx, agent)

    expect(exclusive).toEqual([])
    expect(events(agent).filter(e => e.type === 'tool/call').map(e => e.data.callId))
      .toEqual([brandString<ToolCallId>('c1'), brandString<ToolCallId>('c2'), brandString<ToolCallId>('c3')])
    expect(events(agent).filter(e => e.type === 'tool/result').at(-1)?.data)
      .toMatchObject({
        message: {
          source: { kind: 'tool', callId: brandString<ToolCallId>('c3') },
          content: [{ type: 'text', text: 'Error: tool call aborted before dispatch' }],
          isError: true,
        },
        error: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
      })
  })
})

describe('tool-call scheduler: failure quiescence', () => {
  it.each(['execution-mode', 'prepare', 'complete'] as const)('pairs outstanding requests after %s fails and preserves committed results', async (phase) => {
    const adapter = new MockAdapter([
      multiCall([
        { id: 'c1', name: 'p', args: { id: '1' } },
        { id: 'c2', name: 'p', args: { id: '2' } },
        { id: 'c3', name: 'p', args: { id: '3' } },
      ]),
      textResponse('continued'),
    ])
    const ctx = await harness(adapter)
    onTestFinished(() => ctx.fiber.dispose())
    const executed: string[] = []
    ctx.tools.register(defineContentToolFixture({
      name: 'p', description: 'exclusive', parameters: { id: { type: 'string', required: true } },
      async execute(args, exec) {
        executed.push(args.id)
        if (args.id === '1') {
          exec.deferContext(createUserMessage({ content: [{ type: 'text', text: 'committed context' }], source: { kind: 'p' } }))
        }
        return [{ type: 'text', text: `done-${args.id}` }]
      },
    }))
    restoreStagesAfterTest()
    const failure = new Error(`${phase} failed`)
    if (phase === 'execution-mode') {
      vi.spyOn(pipelineStages, 'executionMode').mockImplementation(function (this: ToolExecutionPipeline, exec) {
        if (exec.callId === brandString<ToolCallId>('c2')) throw failure
        return executionMode.call(this, exec)
      })
    } else if (phase === 'prepare') {
      vi.spyOn(pipelineStages, 'prepare').mockImplementation(function (this: ToolExecutionPipeline, exec) {
        if (exec.callId === brandString<ToolCallId>('c2')) throw failure
        return prepare.call(this, exec)
      })
    } else {
      vi.spyOn(pipelineStages, 'complete').mockImplementation(function (this: ToolExecutionPipeline, exec, outcome) {
        if (exec.callId === brandString<ToolCallId>('c2')) throw failure
        return complete.call(this, exec, outcome)
      })
    }
    const agent = await ctx.agentLoop.create(brandString<SessionId>(`failure-${phase}`), { provider: 'mock', model: 'mock' })
    const listenerCount = () => ctx.events.dispatch('emit', ['session/event', agent.session, events(agent).at(-1)]).length
    const idleListenerCount = listenerCount()
    const failedTurn = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await failedTurn

    const failedEvents = events(agent)
    const calls = failedEvents.filter(event => event.type === 'tool/call')
    const results = failedEvents.filter(event => event.type === 'tool/result')
    expect(executed).toEqual(phase === 'complete' ? ['1', '2'] : ['1'])
    expect(results.map(event => [event.data.message.toolCallId, event.data.error?.code])).toEqual([
      [brandString<ToolCallId>('c1'), undefined],
      [brandString<ToolCallId>('c2'), phase === 'execution-mode' ? TOOL_NOT_STARTED : TOOL_OUTCOME_UNKNOWN],
      [brandString<ToolCallId>('c3'), TOOL_NOT_STARTED],
    ])
    expect(results[0]?.data.message).toMatchObject({
      role: 'tool', toolCallId: brandString<ToolCallId>('c1'), isError: false, content: [{ type: 'text', text: 'done-1' }],
    })
    expect(results.slice(1).map(event => event.data.message.isError)).toEqual([true, true])
    expect(results.map(event => event.sourceEventSeqs)).toEqual([
      [calls[0]?.seq],
      phase === 'execution-mode' ? undefined : [calls[1]?.seq],
      undefined,
    ])
    expect(failedEvents.slice(-3).map(event => event.type)).toEqual(['tool/result', 'step/end', 'turn/end'])
    expect(failedEvents.at(-1)).toMatchObject({
      data: { reason: { kind: 'error', error: { message: failure.message, code: 'UNKNOWN' } } },
    })
    expect(listenerCount()).toBe(idleListenerCount)

    vi.restoreAllMocks()
    const nextTurn = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } }))
    await nextTurn

    expect(adapter.requests[1]?.messages.flatMap((message): string[] => {
      if (message.role === 'tool') return [`result:${message.toolCallId}`]
      return message.content.flatMap((block): string[] => {
        if (block.type === 'tool-call') return [`call:${block.id}`]
        if (message.role === 'user' && block.type === 'text') return [`user:${block.text}`]
        return []
      })
    })).toEqual([
      'user:go', 'call:c1', 'call:c2', 'call:c3', 'result:c1', 'result:c2', 'result:c3',
      'user:committed context', 'user:continue',
    ])
    expect(events(agent).filter(event => event.type === 'tool/result')).toHaveLength(3)
    expect(events(agent).findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
    expect(listenerCount()).toBe(idleListenerCount)
  })

  it('preserves the scheduler error when recording recovery results also fails', async () => {
    const adapter = new MockAdapter([multiCall([{ id: 'c1', name: 'p', args: {} }])])
    const ctx = await harness(adapter)
    onTestFinished(() => ctx.fiber.dispose())
    const failure = new Error('prepare failed')
    const recoveryFailure = new Error('recovery result rejected')
    restoreStagesAfterTest()
    vi.spyOn(pipelineStages, 'prepare').mockImplementation(() => { throw failure })
    ctx.on('internal/dispatch', (_mode, name, args) => {
      if (name === 'session/event' && (args[1] as SessionEvent).type === 'tool/result') throw recoveryFailure
    })
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) })
    const agent = await ctx.agentLoop.create(brandString<SessionId>('recovery-result-failure'), { provider: 'mock', model: 'mock' })
    const done = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await done

    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(AggregateError)
    const schedulerError = errors[0] as AggregateError
    expect(schedulerError).toMatchObject({ cause: failure })
    expect(schedulerError.errors[0]).toBe(failure)
    expect(schedulerError.errors[1]).toBeInstanceOf(AggregateError)
    expect((schedulerError.errors[1] as AggregateError).errors).toEqual([recoveryFailure])
    expect(events(agent).filter(event => event.type === 'tool/result')).toEqual([])
    expect(events(agent).at(-1)).toMatchObject({ data: { reason: { kind: 'error', error: { code: 'UNKNOWN' } } } })
  })

  it('isolates pending requests from child agents and other sessions in the same scope', async () => {
    const adapter = new MockAdapter([
      multiCall([{ id: 'shared', name: 'p', args: {} }, { id: 'pending', name: 'p', args: {} }]),
      multiCall([{ id: 'shared', name: 'p', args: {} }]),
      textResponse('second agent done'),
    ])
    const ctx = await harness(adapter)
    const enteredDispatch = Promise.withResolvers<undefined>()
    const releaseDispatch = Promise.withResolvers<undefined>()
    onTestFinished(async () => {
      releaseDispatch.resolve(undefined)
      await ctx.fiber.dispose()
    })
    ctx.tools.register(defineContentToolFixture({
      name: 'p', description: 'probe', parameters: {},
      async execute() { return [{ type: 'text', text: 'completed' }] },
    }))
    restoreStagesAfterTest()
    vi.spyOn(pipelineStages, 'dispatch').mockImplementation(async function (this: ToolExecutionPipeline, exec) {
      if (exec.agent?.id === brandString<SessionId>('first-agent')) {
        enteredDispatch.resolve(undefined)
        await releaseDispatch.promise
        throw new Error('first agent dispatch failed')
      }
      return dispatch.call(this, exec)
    })
    const first = await ctx.agentLoop.create(brandString<SessionId>('first-agent'), { provider: 'mock', model: 'mock' })
    const { agent: second } = await first.ctx.agents.create({
      sessionId: brandString<SessionId>('second-agent'),
      agentOptions: { provider: 'mock', model: 'mock' },

    })
    const firstDone = waitForIdle(ctx, first)
    first.followup(createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }))
    await enteredDispatch.promise
    const secondDone = waitForIdle(ctx, second)
    second.followup(createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } }))
    await secondDone
    const side = await createLiveSession(first.ctx, { id: brandString<SessionId>('same-scope-session') })
    side.append('turn/start', { turn: 1 })
    side.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'side session' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    side.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    releaseDispatch.resolve(undefined)
    await firstDone

    const firstResults = events(first).filter(event => event.type === 'tool/result')
    expect(firstResults.map(event => [
      event.data.message.toolCallId, event.data.error?.code,
    ])).toEqual([[brandString<ToolCallId>('shared'), TOOL_OUTCOME_UNKNOWN], [brandString<ToolCallId>('pending'), TOOL_NOT_STARTED]])
    expect(firstResults.map(event => event.sourceEventSeqs)).toEqual([
      [events(first).find(event => event.type === 'tool/call')?.seq], undefined,
    ])
    const secondResults = events(second).filter(event => event.type === 'tool/result')
    expect(secondResults).toHaveLength(1)
    expect(secondResults[0]?.data.message).toMatchObject({ role: 'tool', toolCallId: brandString<ToolCallId>('shared'), isError: false, content: [{ type: 'text', text: 'completed' }] })
    expect(events(second).findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
  })

  it('stops new dispatches and drains started bodies before surfacing the first failure', async () => {
    const adapter = new MockAdapter([
      multiCall([
        { id: 'c1', name: 'p', args: { id: '1' } },
        { id: 'c2', name: 'p', args: { id: '2' } },
        { id: 'c3', name: 'p', args: { id: '3' } },
      ]),
    ])
    const ctx = await harness(adapter, 3)
    const gated = gatedParallelTool('p')
    ctx.tools.register(gated.tool)
    // The pipeline contains expected failures as results; replace its stages
    // only to inject the invariant violation this boundary must contain.
    restoreStagesAfterTest()
    const prepareGate = Promise.withResolvers<undefined>()
    let thirdPrepareEntered = false
    vi.spyOn(pipelineStages, 'prepare').mockImplementation(async function (this: ToolExecutionPipeline, exec) {
      const prepared = await prepare.call(this, exec)
      if (exec.callId === brandString<ToolCallId>('c3')) {
        thirdPrepareEntered = true
        await prepareGate.promise
      }
      return prepared
    })
    const schedulerError = new Error('scheduler exploded')
    const drainedError = new Error('sibling failed while draining')
    let rejectFirst: ((error: Error) => void) | undefined
    onTestFinished(async () => {
      prepareGate.resolve(undefined)
      rejectFirst?.(schedulerError)
      for (const id of gated.pending()) gated.release(id)
      await ctx.fiber.dispose()
    })
    vi.spyOn(pipelineStages, 'dispatch').mockImplementation(function (this: ToolExecutionPipeline, exec) {
      return exec.callId === brandString<ToolCallId>('c1')
        ? new Promise((_resolve, reject) => { rejectFirst = reject })
        : dispatch.call(this, exec).then(() => { throw drainedError })
    })
    const agent = await ctx.agentLoop.create(brandString<SessionId>('scheduler-failure'), { provider: 'mock', model: 'mock' })
    let idle = false
    const idlePromise = waitForIdle(ctx, agent).then(() => { idle = true })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await until(() => gated.started.includes('2') && thirdPrepareEntered && rejectFirst !== undefined)
    rejectFirst?.(schedulerError)
    await new Promise<void>(resolve => setImmediate(resolve))
    prepareGate.resolve(undefined)
    await new Promise<void>(resolve => setImmediate(resolve))

    const startedBeforeDrain = [...gated.started]
    const idleBeforeDrain = idle
    const turnEndBeforeDrain = events(agent).find(event => event.type === 'turn/end')
    const resultsBeforeDrain = events(agent).filter(event => event.type === 'tool/result')
    for (const id of gated.pending()) gated.release(id)
    await idlePromise

    expect(startedBeforeDrain).toEqual(['2'])
    expect(idleBeforeDrain).toBe(false)
    expect(turnEndBeforeDrain).toBeUndefined()
    expect(resultsBeforeDrain).toEqual([])
    expect(gated.pending()).toEqual([])
    expect(events(agent).filter(event => event.type === 'tool/result').map(event => [
      event.data.message.toolCallId, event.data.error?.code,
    ])).toEqual([
      [brandString<ToolCallId>('c1'), TOOL_OUTCOME_UNKNOWN],
      [brandString<ToolCallId>('c2'), TOOL_OUTCOME_UNKNOWN],
      [brandString<ToolCallId>('c3'), TOOL_OUTCOME_UNKNOWN],
    ])
    expect(events(agent).findLast(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { message: schedulerError.message, code: 'UNKNOWN' } } },
    })
  })
})

describe('PTC mode native-tool denial through the agent loop', () => {
  /** A minimal in-process PTC runtime for test purposes — never actually runs. */
  class FakePtcRuntime extends PtcRuntime {
    resolve(request: import('@deepseek-ai/dsh-ptc-runtime').PtcRunRequest): import('@deepseek-ai/dsh-ptc-runtime').PtcRunSpec { return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 } }

    readonly language = 'typescript'
    readonly isolation = 'fake' as const
    async run(_request: PtcRunRequest): Promise<PtcRunResult> {
      return { output: [] }
    }
  }

  async function ptcModeHarness(adapter: MockAdapter) {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(PtcToolRegistry)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- FakePtcRuntime is an internal test helper with an opaque type shape
    await ctx.plugin(FakePtcRuntime as any)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], adapter)
    return ctx
  }

  it('denies a model-direct native-tool call under PTC mode: tool body never runs and session records UNKNOWN_TOOL', async () => {
    let toolInvoked = false
    const tool = defineContentToolFixture({
      name: 'write',
      description: 'Write a file.',
      parameters: {
        file_path: { type: 'string', required: true },
        content: { type: 'string', required: true },
      },
      async execute(_args, _exec) {
        toolInvoked = true
        return [{ type: 'text', text: 'written' }]
      },
    })

    // Scripted model emits a native tool call under PTC mode — the wire
    // never advertised it, but a non-compliant provider may still emit one.
    const adapter = new MockAdapter([
      [
        ...multiCall([{ id: 'call-1', name: 'write', args: { file_path: '/tmp/test', content: 'hello' } }]),
        ...textResponse('ok'),
      ],
    ])

    const ctx = await ptcModeHarness(adapter)
    ctx.tools.register(tool)

    const agent = await ctx.agentLoop.create(brandString<SessionId>('code-native'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'write a file' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    // The tool body must NOT have executed — the collapse denied the call
    // at createExecution, before the body could start.
    expect(toolInvoked).toBe(false)

    // The session must record a tool/result with UNKNOWN_TOOL error so the
    // transcript faithfully captures that the call was denied.
    const sessionEvents = events(agent)
    const toolResult = sessionEvents.find(e => e.type === 'tool/result')
    expect(toolResult).toBeDefined()
    expect(toolResult!.data.error).toMatchObject({
      name: 'ToolNotFoundError',
      code: 'UNKNOWN_TOOL',
    })
  })
})
