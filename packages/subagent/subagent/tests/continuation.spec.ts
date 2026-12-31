/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */

import { listChildren } from '../src/list-children.ts'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, FiberState } from '@deepseek-ai/cordis'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { agentEvents, foldConsumedWork } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { type SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionEventMap } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as SubagentFork from '@deepseek-ai/dsh-subagent-fork-in-process'
import * as SubagentControl from '@deepseek-ai/dsh-tool-subagent-control'
import type { ContentBlock, GenerateOptions, MessageId, StreamChunk } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { type ToolCallId, createAssistantMessage, createUserMessage, LlmAdapter, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { MockAdapter, maxTokensResponse, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime, {
  SubagentError,
  SUBAGENT_DESCRIPTOR_VERSION,
} from '../src/index.ts'
import type { SubagentRunEndInfo, SubagentRunInfo } from '../src/index.ts'
import type { SubagentPromptRequestId } from '../src/control-types.ts'
import * as activationResults from '../src/activation.ts'
import { requireLocalActivation } from '../src/activation.ts'
import { finalAssistantOutput } from '../src/assistant-output.ts'
import { epochStopReason } from '../src/lifecycle.ts'
import { TestSessionQuery } from './test-session-query.ts'
import { loadStoredSession, seedStoredSession } from './persistence-helpers.ts'
import {
  managerState,
  subagentManager,
  dropActivation,
} from './manager-internals.ts'

const subagentConfigs = new WeakMap<Context, Awaited<ReturnType<typeof liveConfig>>>()

type Script = ConstructorParameters<typeof MockAdapter>[0]

/** One scripted response that may wait on a caller-released gate before streaming. */
interface GatedEntry {
  chunks: StreamChunk[]
  gate?: Promise<undefined>
}

/** Adapter whose entries can hold a model call open until the test releases it. */
class GatedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(private script: GatedEntry[]) {
    super()
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const entry = this.script.shift()
    if (!entry) throw new Error('GatedAdapter: script exhausted')
    if (entry.gate) await entry.gate
    for (const chunk of entry.chunks) {
      if (options.signal?.aborted) throw new Error('aborted')
      yield chunk
    }
  }
}

// Each persistence-backed temp root cleans up by closing its handle before
// removing the directory: Windows rmSync over a dir holding a still-open handle
// fails with EPERM.
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const cleanup of cleanups.splice(0)) {
    try { await cleanup() } catch (error) { errors.push(error) }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'temp-root cleanup failed')
})

/** Boot the full continuable stack: loop, persistence, providers, and subagents. */
async function setupWith(
  adapter: LlmAdapter,
  options: { persistence?: boolean; sessionQuery?: boolean; maxActiveSubagents?: number } = {},
) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  let disposePersistence: (() => Promise<void>) | undefined
  let root: string | undefined
  if (options.persistence !== false) {
    root = mkdtempSync(join(tmpdir(), 'dsh-subagent-continuation-'))
    const persistedRoot = root
    const persistenceFiber = ctx.use(JsonlSessionPersistence, { root })
    await persistenceFiber
    disposePersistence = () => persistenceFiber.dispose()
    cleanups.push(async () => {
      await persistenceFiber.dispose()
      rmSync(persistedRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })
  }
  const loop = ctx.use(AgentLoop, {})
  await loop
  if (options.sessionQuery !== false) await ctx.use(TestSessionQuery)
  await mountWorkingDirectoryFixture(ctx)
  if (ctx.get('sessionProjections') === undefined) await ctx.use(SessionProjectionRegistry)
  subagentConfigs.set(ctx, await liveConfig(ctx, SubagentRuntime,
    options.maxActiveSubagents === undefined ? {} : { maxActiveSubagents: options.maxActiveSubagents }))
  await ctx.use(SubagentSpawn, { providerName: 'spawn' })
  await ctx.use(SubagentFork, { providerName: 'fork' })
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await createTestAgent(ctx, brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
  return { ctx, parent, disposePersistence, root, loop }
}

async function setup(script: Script, options: { persistence?: boolean } = {}) {
  const adapter = new MockAdapter(script)
  const booted = await setupWith(adapter, options)
  return { ...booted, adapter }
}

const testSignal = new AbortController().signal

function startSpec(parent: Agent, provider = 'spawn', signal: AbortSignal = testSignal) {
  return {
    provider,
    label: 'child task',
    prompt: [{ type: 'text' as const, text: 'child task' }], parent,
    signal,
  }
}

function message(text: string) {
  return [{ type: 'text' as const, text }]
}

function hasUserText(events: readonly SessionEvent[], text: string): boolean {
  return events.some(event => event.type === 'user/message'
    && event.data.content.some(block => block.type === 'text' && block.text === text))
}

function hasAssistantText(events: readonly SessionEvent[], text: string): boolean {
  return events.some(event => event.type === 'assistant/message'
    && event.data.message.content.some(block => block.type === 'text' && block.text === text))
}

/** Caller-supplied user message texts in log order (runtime-context snapshots excluded). */
function userTexts(events: readonly SessionEvent[]): string[] {
  return events.flatMap(event => event.type === 'user/message' && event.data.source.kind !== 'runtime-context'
    ? event.data.content.flatMap((block, index) => block.type === 'text'
      && !(event.data.source.kind === 'agent-message' && index === 0)
      && !block.text.startsWith('Your final answer is delivered automatically ')
      ? [block.text]
      : [])
    : [])
}

function queuePrompt(
  ctx: Context,
  childId: SessionId,
  content: ContentBlock[],
  signal: AbortSignal = testSignal,
) {
  return subagentManager(ctx).deliverPrompt(childId, content, { delivery: 'queue', source: { kind: 'user' }, signal })
}

function humanPrompt(
  ctx: Context,
  childId: SessionId,
  text: string,
  delivery: 'queue' | 'steer',
) {
  return ctx.subagents.prompt({
    requestId: `request-${text}` as SubagentPromptRequestId,
    childSessionId: childId,
    delivery,
    content: message(text),
  }, testSignal)
}

/**
 * Exercise manager-wide teardown through the package-private owner rather than
 * adding the irreversible operation to the public service contract.
 */
function drainManager(ctx: Context): Promise<void> {
  return subagentManager(ctx).drain()
}

/** Wait until a child's Activation is gone, i.e. its handle finished disposal. */
async function waitNoActivation(ctx: Context, childId: SessionId): Promise<void> {
  await vi.waitFor(() => {
    expect(ctx.agents.get(childId)).toBeUndefined()
  }, { timeout: 5_000 })
}

/** Wait until the settlement watcher has checked the child's current idle state. */
async function passSettlementCheck(ctx: Context, childId: SessionId): Promise<void> {
  const manager = childLocks(ctx)
  const release = Promise.withResolvers<undefined>()
  const entered = Promise.withResolvers<undefined>()
  const barrier = manager.locks.run(childId, async () => {
    entered.resolve(undefined)
    await release.promise
  })
  await entered.promise
  release.resolve(undefined)
  await barrier
  await manager.locks.run(childId, () => Promise.resolve())
}

/** The manager's package-private lock, which orders every child decision. */
function childLocks(ctx: Context) {
  return managerState(ctx)
}

/**
 * Occupy one child's lock so a settlement watcher that already observed
 * quiescence waits behind the caller, which is the window where later Agent
 * activity or Inbox changes race disposal.
 * @returns the release callback and the held lock's completion.
 */
async function holdChildLock(
  ctx: Context,
  childId: SessionId,
): Promise<{ release: () => void; held: Promise<void> }> {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const held = childLocks(ctx).locks.run(childId, async () => {
    entered.resolve(undefined)
    await release.promise
  })
  await entered.promise
  return { release: () => { release.resolve(undefined) }, held }
}

/**
 * Keep the top-level test parent out of a scripted model corpus. Every child
 * settlement wakes its parent, so a suite that scripts only child responses
 * would otherwise spend them on the parent's own turns.
 */
function parkParent(ctx: Context, parent: Agent): void {
  ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
    if (subject !== parent) return next()
    return { kind: 'reject' as const }
  })
}

/** Whether a Session's newest event records the named model choice. */
function endsWithSelection(session: Session, model: string): boolean {
  const last = session.eventAt(SessionSeq(session.seq - 1))
  return last?.type === 'model/selection' && last.data.model === model
}

/** Observe calls at the Agent cancellation boundary without a production event. */
function observeCancel(agent: Agent, callback: () => void): void {
  const cancel = agent.cancel.bind(agent)
  let observed = false
  vi.spyOn(agent, 'cancel').mockImplementation((cause, options) => {
    if (!observed) {
      observed = true
      callback()
    }
    cancel(cause, options)
  })
}

describe('continuable activation capacity', () => {
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid configured capacity %s', async (maxActiveSubagents) => {
    const ctx = new Context()
    try {
      await mountWorkingDirectoryFixture(ctx)
      await ctx.use(PersistedSessionDataService)
      if (ctx.get('sessionProjections') === undefined) await ctx.use(SessionProjectionRegistry)
      await expect(ctx.use(SubagentRuntime, { maxActiveSubagents })).rejects.toThrow()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('layers editable depth over composition and removes the section on disposal', async () => {
    const ctx = new Context()
    try {
      await mountWorkingDirectoryFixture(ctx)
      await ctx.use(PersistedSessionDataService)
      if (ctx.get('sessionProjections') === undefined) await ctx.use(SessionProjectionRegistry)
      const live = await liveConfig(ctx, SubagentRuntime, { maxDepth: 4 })
      subagentConfigs.set(ctx, live)
      const fiber = live.fiber
      expect(ctx.subagents.resolveMaxDepth()).toBe(4)
      await subagentConfigs.get(ctx)!.update({ maxDepth: 0 })
      expect(ctx.subagents.resolveMaxDepth()).toBe(0)
      expect(ctx.subagents.resolveMaxDepth(2)).toBe(2)
      expect(ctx.subagents.resolveMaxDepth('provider-managed')).toBeUndefined()
      await expect(subagentConfigs.get(ctx)!.update({ maxDepth: -1 })).rejects.toThrow()
      await expect(subagentConfigs.get(ctx)!.update({ maxDepth: 1.5 })).rejects.toThrow()
      await expect(subagentConfigs.get(ctx)!.update({ maxActiveSubagents: 0 })).rejects.toThrow()
      expect(ctx.subagents.resolveMaxDepth()).toBe(0)
      await subagentConfigs.get(ctx)!.replace({ maxDepth: 4 })
      expect(ctx.subagents.resolveMaxDepth()).toBe(4)
      await fiber.dispose()
      expect(ctx.get('subagents')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('applies capacity edits to an existing root without stopping resident children', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter(Array.from({ length: 4 }, () => ({ chunks: textResponse('done'), gate: release.promise })))
    const { ctx, parent } = await setupWith(adapter, { maxActiveSubagents: 1 })
    parkParent(ctx, parent)
    try {
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 0, limit: 1 })
      const first = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 1, limit: 1 })
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      await subagentConfigs.get(ctx)!.update({ maxActiveSubagents: 2 })
      const second = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 2, limit: 2 })
      await subagentConfigs.get(ctx)!.update({ maxActiveSubagents: 1 })
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 2, limit: 1 })
      expect(ctx.agents.get(first.childId)).toBeDefined()
      expect(ctx.agents.get(second.childId)).toBeDefined()
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      await subagentConfigs.get(ctx)!.update({ maxActiveSubagents: 3 })
      const third = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 3, limit: 3 })
      release.resolve(undefined)
      await Promise.all([first, second, third].map(child => waitNoActivation(ctx, child.childId)))
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 0, limit: 3 })
    } finally {
      release.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('defaults to eight live children and reuses capacity after settlement', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      ...Array.from({ length: 8 }, () => ({ chunks: textResponse('done'), gate: release.promise })),
      { chunks: textResponse('replacement') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    try {
      const started = await Promise.all(Array.from({ length: 8 }, () => ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })))
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      release.resolve(undefined)
      await Promise.all(started.map(child => waitNoActivation(ctx, child.childId)))
      const replacement = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await waitNoActivation(ctx, replacement.childId)
    } finally {
      release.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('shares slots across siblings, providers and nested children while isolating roots', async () => {
    const release = Promise.withResolvers<undefined>()
    const releaseParent = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('parent done'), gate: releaseParent.promise },
      ...Array.from({ length: 3 }, () => ({ chunks: textResponse('done'), gate: release.promise })),
    ])
    const { ctx, parent } = await setupWith(adapter, { maxActiveSubagents: 3 })
    const other = await createTestAgent(ctx, brandString<SessionId>('other-root'), { provider: 'mock', model: 'mock' })
    parkParent(ctx, parent)
    parkParent(ctx, other)
    try {
      const first = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      const child = ctx.agents.get(first.childId)!
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      const nested = await ctx.subagents.startActivation({ ...startSpec(child, 'fork'), delivery: 'parent' })
      const sibling = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      for (const caller of [parent, child, ctx.agents.get(nested.childId)!]) {
        expect(ctx.subagents.capacityOf(caller)).toEqual({ running: 3, limit: 3 })
      }
      expect(ctx.subagents.capacityOf(other)).toEqual({ running: 0, limit: 3 })
      await expect(ctx.subagents.startActivation({ ...startSpec(ctx.agents.get(nested.childId)!), delivery: 'parent' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      const independent = await ctx.subagents.startActivation({ ...startSpec(other), delivery: 'parent' })
      expect(ctx.subagents.capacityOf(other)).toEqual({ running: 1, limit: 3 })
      parkParent(ctx, child)
      releaseParent.resolve(undefined)
      await child.whenIdle()
      expect(managerState(ctx).resident.get(first.childId)).toBeDefined()
      expect(ctx.subagents.capacityOf(child)).toEqual({ running: 3, limit: 3 })
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      release.resolve(undefined)
      await Promise.all([first, nested, sibling, independent].map(entry => waitNoActivation(ctx, entry.childId)))
    } finally {
      releaseParent.resolve(undefined)
      release.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('reserves the last slot before asynchronous creation and returns it after failure', async () => {
    const { ctx, parent } = await setupWith(new MockAdapter([textResponse('replacement')]), { maxActiveSubagents: 1 })
    parkParent(ctx, parent)
    const agents = managerState(ctx).ownerCtx.agents
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const createSpy = vi.spyOn(agents, 'create').mockImplementationOnce(async () => {
      entered.resolve(undefined)
      await release.promise
      throw new Error('creation failed')
    })
    const starting = ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const rejected = expect(starting).rejects.toThrow('creation failed')
    try {
      await entered.promise
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 1, limit: 1 })
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      expect(createSpy).toHaveBeenCalledTimes(1)
      release.resolve(undefined)
      await rejected
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 0, limit: 1 })
      createSpy.mockRestore()
      const replacement = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await waitNoActivation(ctx, replacement.childId)
    } finally {
      release.resolve(undefined)
      createSpy.mockRestore()
      await rejected
      await ctx.fiber.dispose()
    }
  })

  it('counts caller-awaited and parent-delivered runs against the same capacity', async () => {
    const release = Promise.withResolvers<undefined>()
    const releaseCaller = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('parent-delivered'), gate: release.promise },
      { chunks: textResponse('caller-awaited'), gate: releaseCaller.promise },
    ])
    const { ctx, parent } = await setupWith(adapter, { maxActiveSubagents: 1 })
    parkParent(ctx, parent)
    try {
      const child = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      release.resolve(undefined)
      await waitNoActivation(ctx, child.childId)

      const caller = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      releaseCaller.resolve(undefined)
      expect((await caller.result).output).toEqual(message('caller-awaited'))
      await caller.dispose()
      await waitNoActivation(ctx, caller.childId)
    } finally {
      release.resolve(undefined)
      releaseCaller.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('checks cold resume but accepts messages to an already resident child at capacity', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first') },
      { chunks: textResponse('busy'), gate: release.promise },
      { chunks: textResponse('queued') },
      { chunks: textResponse('resumed') },
    ])
    const { ctx, parent } = await setupWith(adapter, { maxActiveSubagents: 1 })
    parkParent(ctx, parent)
    try {
      const old = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await waitNoActivation(ctx, old.childId)
      const busy = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
      await expect(queuePrompt(ctx, old.childId, message('resume'))).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      await queuePrompt(ctx, busy.childId, message('queue at capacity'))
      release.resolve(undefined)
      await waitNoActivation(ctx, busy.childId)
      await queuePrompt(ctx, old.childId, message('resume'))
      await waitNoActivation(ctx, old.childId)
      const loaded = await loadStoredSession(ctx.sessionPersistence, old.childId)
      expect(userTexts(loaded.events)).toEqual(['child task', 'resume'])
    } finally {
      release.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it.each([false, true])('retains the slot through disposal, including cleanup failure: %s', async (failDisposal) => {
    const releaseRun = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('busy'), gate: releaseRun.promise },
      { chunks: textResponse('replacement') },
    ])
    const { ctx, parent } = await setupWith(adapter, { maxActiveSubagents: 1 })
    parkParent(ctx, parent)
    const entered = Promise.withResolvers<undefined>()
    const releaseDisposal = Promise.withResolvers<undefined>()
    try {
      const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      const activation = managerState(ctx).resident.get(started.childId)!
      const handle = requireLocalActivation(activation).handle
      const dispose = handle.dispose.bind(handle)
      handle.dispose = async () => {
        entered.resolve(undefined)
        await releaseDisposal.promise
        await dispose()
        if (failDisposal) throw new Error('cleanup report failed')
      }
      const drained = started.dispose()
      const outcome = drained.catch((error: unknown) => error)
      releaseRun.resolve(undefined)
      await entered.promise
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      releaseDisposal.resolve(undefined)
      expect(await outcome).toEqual(failDisposal ? expect.objectContaining({ code: 'ACTIVATION_TEARDOWN_FAILED' }) : undefined)
      const replacement = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await waitNoActivation(ctx, replacement.childId)
    } finally {
      releaseRun.resolve(undefined)
      releaseDisposal.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })
})

describe('SubagentRuntime.startActivation', () => {
  it('returns both identities at inbox acceptance, without waiting for the turn or the log', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('first answer')])
    const enqueued: { id: MessageId; loggedYet: boolean; requestedYet: boolean }[] = []
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      // Acceptance is the boundary `startActivation` resolves at, so observe
      // the log state exactly there rather than after later microtasks.
      enqueued.push({ id: message.id, loggedYet: hasUserText(agent.session.snapshotEvents(), 'child task'), requestedYet: adapter.requests.length > 0 })
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })

    expect(started.childId).toMatch(/[0-9a-f-]{36}/)
    // The returned id is exactly the accepted inbox message's id, and nothing
    // was logged or requested to earn it.
    expect(enqueued).toEqual([{ id: started.messageId, loggedYet: false, requestedYet: false }])

    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'child task')).toBe(true)
  })

  it('uses a caller-reserved child identity and rejects a duplicate reservation', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('reserved answer'), gate: release.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const reservedId = brandString<SessionId>('00000000-0000-4000-8000-000000000123')

    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent),
      childId: reservedId,
    })
    expect(started.childId).toBe(reservedId)
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })

    await expect(ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent),
      childId: reservedId,
    })).rejects.toMatchObject({ code: 'DUPLICATE_CHILD' })

    release.resolve(undefined)
    await waitNoActivation(ctx, reservedId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, reservedId)
    expect(loaded.meta.id).toBe(reservedId)

    await expect(ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent),
      childId: reservedId,
    })).rejects.toMatchObject({ code: 'DUPLICATE_CHILD' })
    expect(ctx.agents.get(reservedId)).toBeUndefined()
  })

  it('rejects reserved child ids for an external backend before dispatch', async () => {
    const { ctx, parent } = await setup([])
    const start = vi.fn(async () => { throw new Error('must not dispatch') })
    ctx.subagents.registerProvider({
      name: 'one-shot',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start,
    })

    await expect(ctx.subagents.startActivation({ ...startSpec(parent, 'one-shot'), delivery: 'parent', childId: brandString<SessionId>('reserved-external') }))
      .rejects.toThrow(/reserved child ids require a local backend/)
    expect(start).not.toHaveBeenCalled()
    // No child Agent and no session were created.
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([brandString<SessionId>('parent')])
  })

  it('rejects synchronously when persistence is not configured', async () => {
    const { ctx, parent } = await setup([textResponse('unused')], { persistence: false })
    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toThrow(/require session persistence/)
  })

  it('publishes the reserved child id and appends the pre-turn descriptor', async () => {
    const { ctx, parent } = await setup([textResponse('answer')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const descriptorIndex = loaded.events.findIndex(event => event.type === 'subagent/descriptor')
    const turnStartIndex = loaded.events.findIndex(event => event.type === 'turn/start')
    expect(descriptorIndex).toBeGreaterThanOrEqual(0)
    expect(descriptorIndex).toBeLessThan(turnStartIndex)
    const descriptor = loaded.events[descriptorIndex] as SessionEvent<'subagent/descriptor'>
    expect(descriptor.data).toEqual({
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'continuable',
      provider: 'spawn',
      label: 'child task',
    })
    const selectionIndex = loaded.events.findIndex(event => event.type === 'model/selection')
    expect(selectionIndex).toBeGreaterThan(descriptorIndex)
    expect(selectionIndex).toBeLessThan(turnStartIndex)
    expect(loaded.events[selectionIndex]?.data).toEqual({ provider: 'mock', model: 'mock' })
    // Model-hidden: the descriptor never carries surface metadata.
    expect('surfaceOp' in descriptor).toBe(false)
    expect(loaded.meta.id).toBe(started.childId)
    expect(loaded.meta.parentSession).toBe(brandString<SessionId>('parent'))
    expect(loaded.meta.origin).toBe('subagent')
  })

  it('persists a selected reasoning effort and reapplies it on cold resume', async () => {
    const effort = brandString<ReasoningEffortId>('max')
    const adapter = new MockAdapter([
      textResponse('first answer'),
      textResponse('resumed answer'),
    ], {
      efforts: [{ id: effort, name: 'Max' }],
      defaultEffort: effort,
    })
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const childEfforts: Array<string | undefined> = []
    ctx.on('agent/created', ({ agent }) => {
      if (agent !== parent) childEfforts.push(agent.model.current()?.reasoningEffort)
    })

    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent),
      prompt: message('selected reasoning'),
      parent,
      agentOptions: { reasoningEffort: effort },
    })
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.events.find(event => event.type === 'model/selection')?.data)
      .toEqual({ provider: 'mock', model: 'mock', reasoningEffort: effort })

    await queuePrompt(ctx, started.childId, message('resume selected reasoning'))
    await waitNoActivation(ctx, started.childId)
    expect(childEfforts).toEqual(['max', 'max'])
  })

  it('rolls the child back completely when the caller signal aborts before acceptance', async () => {
    const { ctx, parent } = await setup([textResponse('unused')])
    const controller = new AbortController()
    // Abort inside the child's creation window: setup runs before publication.
    ctx.on('agent/created', ({ agent: child }) => {
      if (child !== parent) controller.abort('caller gave up')
    })

    await expect(ctx.subagents.startActivation({ ...startSpec(parent, 'spawn', controller.signal), delivery: 'parent' }))
      .rejects.toThrow()
    // No Activation, no live child Agent, and no parent ownership remains.
    await vi.waitFor(() => {
      expect(ctx.agents.list().map(agent => agent.id)).toEqual([brandString<SessionId>('parent')])
    })
  })

  it('rolls the child back when the signal aborts between publication and acceptance', async () => {
    const { ctx, parent } = await setup([textResponse('unused')])
    const controller = new AbortController()
    // `subagent/start` fires once the epoch is resident, before the prompt is
    // submitted, so cancelling here lands squarely in the handoff window.
    ctx.on('subagent/start', () => { controller.abort('caller gave up') })

    await expect(ctx.subagents.startActivation({ ...startSpec(parent, 'spawn', controller.signal), delivery: 'parent' }))
      .rejects.toThrow()

    // No resident child and no queued turn survive the abort.
    await vi.waitFor(() => {
      expect(ctx.agents.list().map(agent => agent.id)).toEqual([brandString<SessionId>('parent')])
    })
  })

  it.each(['parent', 'caller'] as const)('releases the %s-delivery activation when its catalog append fails', async (delivery) => {
    const { ctx, parent } = await setup([textResponse('unused')])
    const childId = brandString<SessionId>('00000000-0000-4000-8000-000000000321')
    const catalogFailure = new Error('catalog append failed')
    const cleanupFailure = new Error('activation disposal also failed')
    const appendCatalog = parent.session.append.bind(parent.session) as (
      type: 'subagent/catalog',
      data: SessionEventMap['subagent/catalog'],
    ) => SessionEvent<'subagent/catalog'>
    vi.spyOn(parent.session, 'append').mockImplementation(((type: string, data: unknown) => {
      if (type === 'subagent/catalog') {
        const activation = managerState(ctx).resident.get(childId)
        if (activation === undefined) throw new Error('expected live Activation')
        const handle = requireLocalActivation(activation).handle
        const dispose = handle.dispose.bind(handle)
        vi.spyOn(handle, 'dispose').mockImplementation(async () => {
          await dispose()
          throw cleanupFailure
        })
        throw catalogFailure
      }
      return appendCatalog('subagent/catalog', data as SessionEventMap['subagent/catalog'])
    }) as typeof parent.session.append)

    await expect(ctx.subagents.startActivation({
      delivery,
      ...startSpec(parent),
      childId,
    })).rejects.toBe(catalogFailure)

    await vi.waitFor(() => { expect(ctx.agents.get(childId)).toBeUndefined() })
    expect(parent.session.snapshotEvents().filter(event => event.type === 'subagent/catalog')).toEqual([])
  })

  it('preserves prompt admission failure when Activation disposal also fails', async () => {
    const { ctx, parent } = await setup([textResponse('unused')])
    const childId = brandString<SessionId>('00000000-0000-4000-8000-000000000322')
    const admissionFailure = new Error('prompt admission failed')
    const cleanupFailure = new Error('activation disposal also failed')
    const controller = new AbortController()
    const warnings: string[] = []
    ctx.logger.warn = (message: string) => { warnings.push(message) }
    ctx.on('subagent/start', () => {
      const activation = managerState(ctx).resident.get(childId)
      if (activation === undefined) throw new Error('expected live Activation')
      const handle = requireLocalActivation(activation).handle
      const dispose = handle.dispose.bind(handle)
      vi.spyOn(handle, 'dispose').mockImplementation(async () => {
        await dispose()
        throw cleanupFailure
      })
      controller.abort(admissionFailure)
    })

    await expect(ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent, 'spawn', controller.signal),
      childId,
    })).rejects.toBe(admissionFailure)
    await vi.waitFor(() => { expect(ctx.agents.get(childId)).toBeUndefined() })
    expect(warnings.some(warning => warning.startsWith(
      'subagent continuation: disposal after admission or catalog append failure also failed:',
    ))).toBe(true)
  })

  it('rolls an unpublished Activation back when lifecycle publication fails', async () => {
    const { ctx, parent } = await setup([textResponse('unused')])
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', info => void ends.push(info))
    ctx.on('internal/dispatch', (_mode, eventName) => {
      if (eventName === 'subagent/start') throw new Error('start publication failed')
    }, { global: true })

    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toThrow(expect.objectContaining({
        errors: expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('start publication failed') })]),
      }))

    await vi.waitFor(() => {
      expect(ctx.agents.list().map(agent => agent.id)).toEqual([brandString<SessionId>('parent')])
    })
    expect(ends).toEqual([])
    await expect(drainManager(ctx)).resolves.toBeUndefined()
  })

  it('rejects a continuable child that would exceed the configured depth cap', async () => {
    const { ctx, parent } = await setup([])
    await expect(ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent),
      prompt: message('deep'), parent, maxDepth: 0,
    })).rejects.toMatchObject({ name: 'SubagentDepthError', code: 'DEPTH_EXCEEDED', message: expect.stringMatching(/exceeds maxDepth 0/) as string })
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([brandString<SessionId>('parent')])
  })

  it('rejects an invalid continuable depth cap before creating the child', async () => {
    const { ctx, parent } = await setup([])
    await expect(ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent),
      prompt: message('deep'), parent, maxDepth: Number.NaN,
    })).rejects.toThrow(/non-negative safe integer/)
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([brandString<SessionId>('parent')])
  })

  it('rejects local creation without a complete model before publishing a child', async () => {
    const { ctx } = await setup([])
    const routeless = await createTestAgent(ctx, brandString<SessionId>('routeless'), {})
    const create = vi.spyOn(managerState(ctx).ownerCtx.agents, 'create')
    try {
      await expect(ctx.subagents.startActivation({ ...startSpec(routeless), delivery: 'parent' }))
        .rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' })
      expect(create).not.toHaveBeenCalled()
      expect(routeless.session.snapshotEvents().some(event => event.type === 'subagent/catalog')).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('requires an explicit choice to resume a child with no saved model', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('recovered child')])
    parkParent(ctx, parent)
    const childId = brandString<SessionId>('missing-model')
    const header = { ...parent.session.header, id: childId, origin: 'subagent' as const, parentSession: parent.id }
    await seedStoredSession(ctx.sessionPersistence, header, [{
      type: 'subagent/descriptor', seq: SessionSeq(0), time: Date.now(),
      data: { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'continuable', provider: 'spawn', label: 'missing model' },
    }])
    parent.session.append('subagent/catalog', {
      version: 0, childId, childCreatedAt: header.createdAt, mode: 'continuable', label: 'missing model',
    })
    const before = await loadStoredSession(ctx.sessionPersistence, childId)
    const open = vi.spyOn(ctx.sessionPersistence, 'open')
    try {
      await expect(queuePrompt(ctx, childId, message('resume without a saved model')))
        .rejects.toMatchObject({ code: 'NOT_RESUMABLE' })
      expect(open.mock.calls.some(([, access]) => access === 'write')).toBe(false)
      expect(await loadStoredSession(ctx.sessionPersistence, childId)).toEqual(before)
      const selected = { provider: 'mock', model: 'replacement' }
      await expect(ctx.subagents.selectModel(childId, selected, { kind: 'user' }, testSignal)).resolves.toEqual(selected)
      expect(ctx.agents.get(childId)).toBeUndefined()
      expect(adapter.requests).toHaveLength(0)
      await queuePrompt(ctx, childId, message('resume with an explicit choice'))
      await waitNoActivation(ctx, childId)
      expect(adapter.requests.map(request => request.model)).toEqual(['replacement'])
      const after = await loadStoredSession(ctx.sessionPersistence, childId)
      expect(after.events.slice(0, before.events.length)).toEqual(before.events)
    } finally {
      open.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('continues turn numbering after an inherited fork prefix and pre-turn descriptor', async () => {
    const { ctx, parent } = await setup([
      textResponse('parent turn'),
      textResponse('forked child'),
    ])
    // Complete one parent turn so fork has a prefix to contribute.
    parent.followup(createUserMessage({ content: message('parent work'), source: { kind: 'user' } }))
    await parent.whenIdle()

    const started = await ctx.subagents.startActivation({ ...startSpec(parent, 'fork'), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const descriptorIndex = loaded.events.findIndex(event => event.type === 'subagent/descriptor')
    const childTurn = loaded.events.slice(descriptorIndex + 1)
      .find(event => event.type === 'turn/start')
    // The first child turn after the descriptor continues the inherited prefix
    // rather than restarting at 1, so the replayed child log stays balanced.
    expect(descriptorIndex).toBeGreaterThanOrEqual(0)
    expect(childTurn?.type === 'turn/start' && childTurn.data.turn).toBe(2)
    expect(loaded.meta.isSeeded).toBe(true)
    expect(loaded.inheritedEventCount).toBeGreaterThan(0)
  })

})

describe('continuable model selection', () => {
  it('restores a fork initial model before its first request without inheriting later parent choices', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('parent work'), textResponse('resumed child')])
    parent.model.select({ provider: 'mock', model: 'parent-before-fork' })
    parent.followup(createUserMessage({ content: message('parent work'), source: { kind: 'user' } }))
    await parent.whenIdle()
    parkParent(ctx, parent)
    let rejectChild = true
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (agent !== parent && rejectChild) return { kind: 'reject' as const }
      return next()
    })
    try {
      const started = await ctx.subagents.startActivation({
        ...startSpec(parent, 'fork'), delivery: 'parent',
        agentOptions: { provider: 'mock', model: 'child-initial' },
      })
      await waitNoActivation(ctx, started.childId)
      const before = await loadStoredSession(ctx.sessionPersistence, started.childId)
      expect(adapter.requests.map(request => request.model)).toEqual(['parent-before-fork'])
      expect(before.events.slice(0, before.inheritedEventCount).some(event => event.type === 'model/selection'
        && event.data.model === 'parent-before-fork')).toBe(true)
      expect(before.events.slice(before.inheritedEventCount).flatMap(event => event.type === 'model/selection'
        ? [event.data] : [])).toEqual([{ provider: 'mock', model: 'child-initial' }])
      parent.model.select({ provider: 'mock', model: 'parent-after-fork' })
      rejectChild = false
      await queuePrompt(ctx, started.childId, message('resume first request'))
      await waitNoActivation(ctx, started.childId)
      expect(adapter.requests.map(request => request.model)).toEqual(['parent-before-fork', 'child-initial'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['pending', 'used'] as const)('restores a %s child choice independently of its parent', async (state) => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('initial answer'), gate: release.promise },
      { chunks: textResponse('selected answer') },
      ...state === 'used' ? [{ chunks: textResponse('resumed answer') }] : [],
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    try {
      const started = await ctx.subagents.startActivation({
        ...startSpec(parent), delivery: 'parent', agentOptions: { provider: 'mock', model: 'initial' },
      })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      const selected = { provider: 'mock', model: 'selected' }
      await expect(ctx.subagents.selectModel(started.childId, selected, { kind: 'ancestor', agent: parent }, testSignal))
        .resolves.toEqual(selected)
      expect(adapter.requests[0]?.model).toBe('initial')
      if (state === 'used') await queuePrompt(ctx, started.childId, message('use selected model'))
      release.resolve(undefined)
      await waitNoActivation(ctx, started.childId)
      parent.model.select({ provider: 'mock', model: 'unrelated-parent-choice' })
      await queuePrompt(ctx, started.childId, message('restore selected model'))
      await waitNoActivation(ctx, started.childId)
      expect(adapter.requests.map(request => request.model)).toEqual(
        state === 'used' ? ['initial', 'selected', 'selected'] : ['initial', 'selected'],
      )
      const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
      expect(loaded.events.flatMap(event => event.type === 'model/selection' ? [event.data] : []))
        .toEqual([{ provider: 'mock', model: 'initial' }, selected])
      expect(loaded.events.find(event => event.type === 'subagent/descriptor')?.data).toEqual({
        version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'continuable', provider: 'spawn', label: 'child task',
      })
    } finally {
      release.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('records a cold choice through a maintenance restoration without inference, lifecycle events, or capacity', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('first'), 'hang', textResponse('continued')])
    parkParent(ctx, parent)
    await subagentConfigs.get(ctx)!.update({ maxActiveSubagents: 1 })
    try {
      const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await waitNoActivation(ctx, target.childId)
      const before = await loadStoredSession(ctx.sessionPersistence, target.childId)
      const busy = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
      const lifecycle: string[] = []
      ctx.on('subagent/start', ({ id }) => { lifecycle.push(`start ${id}`) })
      ctx.on('subagent/end', ({ id }) => { lifecycle.push(`end ${id}`) })
      const parentSeq = parent.session.seq
      const selection = { provider: 'mock', model: 'cold-selected' }
      await expect(ctx.subagents.selectModel(target.childId, selection, { kind: 'user' }, testSignal))
        .resolves.toEqual(selection)
      expect(ctx.agents.get(target.childId)).toBeUndefined()
      expect(ctx.sessions.get(target.childId)).toBeUndefined()
      expect(managerState(ctx).resident.size).toBe(1)
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 1, limit: 1 })
      expect(lifecycle).toEqual([])
      expect(parent.session.seq).toBe(parentSeq)
      expect(adapter.requests).toHaveLength(2)
      const after = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(after.events.slice(0, before.events.length)).toEqual(before.events)
      // The restoration records its ordinary resume marker before the choice.
      expect(after.events.slice(before.events.length)).toEqual([
        expect.objectContaining({ type: 'session/end-seed', data: {} }),
        expect.objectContaining({ type: 'model/selection', data: selection }),
      ])
      await busy.dispose()
      await queuePrompt(ctx, target.childId, message('continue on cold choice'))
      await waitNoActivation(ctx, target.childId)
      expect(adapter.requests.map(request => request.model)).toEqual(['mock', 'mock', 'cold-selected'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['live', 'cold'] as const)('requires an exact ancestor or user authority for a %s child', async (residency) => {
    const { ctx, parent } = await setup(residency === 'live' ? ['hang'] : [textResponse('done')])
    parkParent(ctx, parent)
    const stranger = await createTestAgent(ctx, brandString<SessionId>('selection-stranger'), { provider: 'mock', model: 'mock' })
    try {
      const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: residency === 'live' ? 'caller' : 'parent' })
      if (residency === 'cold') await waitNoActivation(ctx, target.childId)
      const selection = { provider: 'mock', model: 'chosen-by-parent' }
      await expect(ctx.subagents.selectModel(target.childId, selection, { kind: 'ancestor', agent: stranger }, testSignal))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      await expect(ctx.subagents.selectModel(parent.id, selection, { kind: 'ancestor', agent: parent }, testSignal))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      await expect(ctx.subagents.selectModel(target.childId, selection, { kind: 'ancestor', agent: parent }, testSignal))
        .resolves.toEqual(selection)
      if (residency === 'live') await target.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['live', 'cold'] as const)('leaves a %s child unchanged when model validation fails', async (residency) => {
    const { ctx, parent } = await setup(residency === 'live' ? ['hang'] : [textResponse('done')])
    parkParent(ctx, parent)
    try {
      const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: residency === 'live' ? 'caller' : 'parent' })
      if (residency === 'cold') await waitNoActivation(ctx, target.childId)
      const before = await loadStoredSession(ctx.sessionPersistence, target.childId)
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'missing-provider', model: 'unavailable' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ name: 'LlmError', code: 'NO_ADAPTER', message: 'no adapter registered for provider "missing-provider"' })
      const after = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(after.events.filter(event => event.type === 'model/selection'))
        .toEqual(before.events.filter(event => event.type === 'model/selection'))
      if (residency === 'live') await target.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['live', 'cold'] as const)('rejects a %s model switch when its root drains during validation', async (residency) => {
    const { ctx, parent } = await setup(residency === 'live' ? ['hang'] : [textResponse('done')])
    parkParent(ctx, parent)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: residency === 'live' ? 'caller' : 'parent' })
    if (residency === 'cold') await waitNoActivation(ctx, target.childId)
    else await vi.waitFor(() => { expect(ctx.agents.get(target.childId)?.status).toBe('running') })
    const resolve = ctx.llm.resolveCallConfig.bind(ctx.llm)
    const validation = vi.spyOn(ctx.llm, 'resolveCallConfig').mockImplementation(async (selection, signal) => {
      entered.resolve(undefined)
      await release.promise
      return resolve(selection, signal)
    })
    const selecting = ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'too-late' }, { kind: 'user' }, testSignal)
    const rejected = expect(selecting).rejects.toThrow()
    try {
      await entered.promise
      const drained = drainManager(ctx)
      release.resolve(undefined)
      await rejected
      await drained
      const stored = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(stored.events.flatMap(event => event.type === 'model/selection' ? [event.data.model] : [])).toEqual(['mock'])
    } finally {
      release.resolve(undefined)
      validation.mockRestore()
      await rejected
      await ctx.fiber.dispose()
    }
  })

  it('reports an unconfirmed live selection when its durability barrier fails', async () => {
    const { ctx, parent } = await setup(['hang'])
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const failure = new Error('model selection flush failed')
    const flush = vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(failure)
    try {
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'possibly-saved' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ code: 'PERSISTENCE_UNCONFIRMED', cause: failure })
      flush.mockRestore()
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'confirmed' }, { kind: 'user' }, testSignal))
        .resolves.toEqual({ provider: 'mock', model: 'confirmed' })
    } finally {
      flush.mockRestore()
      await target.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('confirms repeated live selections without appending another selection event', async () => {
    const { ctx, parent } = await setup(['hang'])
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const selection = { provider: 'mock', model: 'repeated' }
    try {
      await ctx.subagents.selectModel(target.childId, selection, { kind: 'user' }, testSignal)
      const before = await loadStoredSession(ctx.sessionPersistence, target.childId)
      await expect(ctx.subagents.selectModel(target.childId, selection, { kind: 'user' }, testSignal)).resolves.toEqual(selection)
      const stored = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(stored.events.filter(event => event.type === 'model/selection'))
        .toEqual(before.events.filter(event => event.type === 'model/selection'))
    } finally {
      await target.dispose()
      await ctx.fiber.dispose()
    }
  })

  it.each(['header', 'missing-event', 'event-type', 'selection'] as const)('rejects a live durability receipt whose stored %s differs', async (mismatch) => {
    const { ctx, parent } = await setup(['hang'])
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const open = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    const opened = vi.spyOn(ctx.sessionPersistence, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args)
      if (args[0] === target.childId && args[1] === 'read') {
        if (mismatch === 'header') Object.defineProperty(handle, 'header', { value: { ...handle.header, createdAt: handle.header.createdAt + 1 } })
        else {
          const read = handle.read.bind(handle)
          vi.spyOn(handle, 'read').mockImplementationOnce(async (...readArgs) => {
            const result = await read(...readArgs)
            const event = result.events[0]
            if (event?.type !== 'model/selection') throw new Error('expected selection durability read')
            const events: SessionEvent[] = mismatch === 'missing-event' ? []
              : mismatch === 'event-type' ? [{ type: 'turn/start', seq: event.seq, time: event.time, data: { turn: 1 } }]
                : [{ ...event, data: { provider: 'mock', model: 'different' } }]
            return { ...result, events }
          })
        }
      }
      return handle
    })
    try {
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'unverified' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ code: 'PERSISTENCE_UNCONFIRMED' })
      expect(ctx.agents.get(target.childId)?.model.current()).toEqual({ provider: 'mock', model: 'unverified' })
    } finally {
      opened.mockRestore()
      await target.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('rejects a queued selection when an external child id is reused by another root', async () => {
    const { ctx, parent } = await setup([])
    const other = await createTestAgent(ctx, brandString<SessionId>('replacement-model-owner'), { provider: 'mock', model: 'mock' })
    const childId = brandString<SessionId>('reused-external-model-target')
    ctx.subagents.registerProvider({
      name: 'external-selection', inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      start: () => {
        const result = Promise.withResolvers<{ output: ContentBlock[]; stopReason: 'completed' }>()
        return Promise.resolve({ id: childId, result: result.promise, async dispose() { result.resolve({ output: [], stopReason: 'completed' }) } })
      },
    })
    const first = await ctx.subagents.startActivation({ ...startSpec(parent, 'external-selection'), delivery: 'caller' })
    const selection = { provider: 'mock', model: 'unrelated' }
    await expect(ctx.subagents.selectModel(childId, selection, { kind: 'user' }, testSignal))
      .rejects.toMatchObject({ code: 'NOT_CONTINUABLE' })
    const held = await holdChildLock(ctx, childId)
    const selecting = ctx.subagents.selectModel(childId, selection, { kind: 'ancestor', agent: parent }, testSignal)
    const rejected = expect(selecting).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    try {
      await first.dispose()
      const replacement = await ctx.subagents.startActivation({ ...startSpec(other, 'external-selection'), delivery: 'caller' })
      held.release()
      await held.held
      await rejected
      await replacement.dispose()
    } finally {
      held.release()
      await held.held
      await rejected
      await ctx.fiber.dispose()
    }
  })

  it('waits for a closing child and persists the selection after its writer is released', async () => {
    const { ctx, parent } = await setup(['hang'])
    parkParent(ctx, parent)
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const activation = requireLocalActivation(managerState(ctx).resident.get(target.childId)!)
    const release = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const dispose = activation.handle.dispose.bind(activation.handle)
    vi.spyOn(activation.handle, 'dispose').mockImplementation(async () => {
      entered.resolve(undefined)
      await release.promise
      await dispose()
    })
    const closing = target.dispose()
    try {
      await entered.promise
      const selected = ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'after-close' }, { kind: 'user' }, testSignal)
      await passSettlementCheck(ctx, target.childId)
      expect(activation.handle.agent.model.current()).toEqual({ provider: 'mock', model: 'mock' })
      release.resolve(undefined)
      await closing
      await expect(selected).resolves.toEqual({ provider: 'mock', model: 'after-close' })
      expect(ctx.agents.get(target.childId)).toBeUndefined()
      const stored = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(stored.events.at(-1)).toMatchObject({ type: 'model/selection', data: { provider: 'mock', model: 'after-close' } })
    } finally {
      release.resolve(undefined)
      await closing
      await ctx.fiber.dispose()
    }
  })

  it('reports a live choice as unconfirmed when no persistence listener confirms its flush', async () => {
    const { ctx, parent } = await setup(['hang'])
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const flush = vi.spyOn(ctx.sessions, 'flush').mockResolvedValueOnce(false)
    try {
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'not-confirmed' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ code: 'PERSISTENCE_UNCONFIRMED' })
      expect(ctx.agents.get(target.childId)?.model.current()).toEqual({ provider: 'mock', model: 'not-confirmed' })
    } finally {
      flush.mockRestore()
      await target.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('refuses a cold one-shot child before acquiring a writer', async () => {
    const { ctx, parent } = await setup([])
    const childId = brandString<SessionId>('one-shot-model-target')
    const header = { ...parent.session.header, id: childId, origin: 'subagent' as const, parentSession: parent.id }
    await seedStoredSession(ctx.sessionPersistence, header, [{
      type: 'subagent/descriptor', seq: SessionSeq(0), time: Date.now(),
      data: { version: 3, mode: 'one-shot', provider: 'external' },
    }])
    parent.session.append('subagent/catalog', { version: 0, childId, childCreatedAt: header.createdAt, mode: 'one-shot' })
    const open = vi.spyOn(ctx.sessionPersistence, 'open')
    try {
      await expect(ctx.subagents.selectModel(childId, { provider: 'mock', model: 'unused' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ code: 'NOT_RESUMABLE' })
      expect(open.mock.calls.some(([, access]) => access === 'write')).toBe(false)
    } finally {
      open.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('reports an unconfirmed cold choice and releases its maintenance restoration when durability fails', async () => {
    const { ctx, parent } = await setup([textResponse('done')])
    parkParent(ctx, parent)
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, target.childId)
    const failure = new Error('maintenance selection flush failed')
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const flushed = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === target.childId && endsWithSelection(session, 'possibly-saved')) throw failure
      return flush(session)
    })
    try {
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'possibly-saved' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ code: 'PERSISTENCE_UNCONFIRMED', cause: failure })
      expect(ctx.agents.get(target.childId)).toBeUndefined()
      expect(managerState(ctx).resident.has(target.childId)).toBe(false)
      flushed.mockRestore()
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'confirmed' }, { kind: 'user' }, testSignal))
        .resolves.toEqual({ provider: 'mock', model: 'confirmed' })
    } finally {
      flushed.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('never runs input that reaches a maintenance restoration directly', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('done'), textResponse('next handled')])
    parkParent(ctx, parent)
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, target.childId)
    const parked = createUserMessage({ content: message('parked input'), source: { kind: 'user' } })
    const statuses: string[] = []
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const flushed = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === target.childId && endsWithSelection(session, 'maintained')) {
        const restored = ctx.agents.get(target.childId)!
        restored.followup(parked)
        statuses.push(restored.status)
      }
      return flush(session)
    })
    try {
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'maintained' }, { kind: 'user' }, testSignal))
        .resolves.toEqual({ provider: 'mock', model: 'maintained' })
      flushed.mockRestore()
      expect(statuses).toEqual(['idle'])
      expect(adapter.requests).toHaveLength(1)
      expect(ctx.agents.get(target.childId)).toBeUndefined()
      // Agent disposal cancels input it had not claimed, as it does for any released Agent.
      const afterSelection = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(afterSelection.events.slice(-2).map(event => event.type === 'agent/inbox/spliced' ? event.data.outcome ?? 'queued' : event.type))
        .toEqual(['queued', 'canceled'])
      await queuePrompt(ctx, target.childId, message('next input'))
      await waitNoActivation(ctx, target.childId)
      const stored = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(hasUserText(stored.events, 'parked input')).toBe(false)
      expect(userTexts(stored.events).at(-1)).toBe('next input')
      expect(adapter.requests.slice(1).map(request => request.model)).toEqual(['maintained'])
    } finally {
      flushed.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('rejects a cold choice when a creation listener wakes its maintenance restoration', async () => {
    const { ctx, parent } = await setup([textResponse('done'), 'hang'])
    parkParent(ctx, parent)
    await subagentConfigs.get(ctx)!.update({ maxActiveSubagents: 1 })
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, target.childId)
    const before = await loadStoredSession(ctx.sessionPersistence, target.childId)
    const woken = createUserMessage({ content: message('creation listener input'), source: { kind: 'user' } })
    const stopWaking = ctx.on('agent/created', ({ agent }) => {
      if (agent.id === target.childId) agent.followup(woken)
    })
    try {
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'woken' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ name: 'SubagentError', code: 'CONTINUATION_UNAVAILABLE' })
      stopWaking()
      expect(ctx.agents.get(target.childId)).toBeUndefined()
      expect(managerState(ctx).resident.has(target.childId)).toBe(false)
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 0, limit: 1 })
      const after = await loadStoredSession(ctx.sessionPersistence, target.childId)
      expect(after.events.slice(before.events.length).some(event => event.type === 'model/selection')).toBe(false)
      // The release canceled the woken input, so no pending input blocks the next maintenance restoration.
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'after-wake' }, { kind: 'user' }, testSignal))
        .resolves.toEqual({ provider: 'mock', model: 'after-wake' })
    } finally {
      stopWaking()
      await ctx.fiber.dispose()
    }
  })

  it('drops a descendant settlement notice instead of admitting it to a maintenance restoration', async () => {
    const { ctx, parent, adapter } = await setup(['hang', 'hang'])
    parkParent(ctx, parent)
    const warnings: string[] = []
    ctx.logger.warn = (text: string) => { warnings.push(text) }
    const child = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(ctx.agents.get(child.childId)!), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    await child.dispose()
    const splices = (await loadStoredSession(ctx.sessionPersistence, child.childId)).events
      .filter(event => event.type === 'agent/inbox/spliced').length
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const flushed = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === child.childId && endsWithSelection(session, 'maintained')) await grandchild.dispose()
      return flush(session)
    })
    try {
      await expect(ctx.subagents.selectModel(child.childId, { provider: 'mock', model: 'maintained' }, { kind: 'user' }, testSignal))
        .resolves.toEqual({ provider: 'mock', model: 'maintained' })
      flushed.mockRestore()
      expect(ctx.agents.get(grandchild.childId)).toBeUndefined()
      expect(warnings.some(text => text.includes(`subagent "${grandchild.childId}" settlement notice was not delivered`))).toBe(true)
      const stored = await loadStoredSession(ctx.sessionPersistence, child.childId)
      expect(stored.events.filter(event => event.type === 'agent/inbox/spliced')).toHaveLength(splices)
      expect(adapter.requests).toHaveLength(2)
    } finally {
      flushed.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('admits a delivery queued behind a maintenance restoration only through its own capacity', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('first'), 'hang', textResponse('continued')])
    parkParent(ctx, parent)
    await subagentConfigs.get(ctx)!.update({ maxActiveSubagents: 1 })
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, target.childId)
    const busy = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const flushed = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === target.childId && endsWithSelection(session, 'queued-behind')) {
        entered.resolve(undefined)
        await release.promise
      }
      return flush(session)
    })
    const selecting = ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'queued-behind' }, { kind: 'user' }, testSignal)
    try {
      await entered.promise
      const queued = queuePrompt(ctx, target.childId, message('behind maintenance'))
      const refused = expect(queued).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
      release.resolve(undefined)
      await expect(selecting).resolves.toEqual({ provider: 'mock', model: 'queued-behind' })
      await refused
      await busy.dispose()
      await queuePrompt(ctx, target.childId, message('after capacity'))
      await waitNoActivation(ctx, target.childId)
      expect(adapter.requests.map(request => request.model)).toEqual(['mock', 'mock', 'queued-behind'])
    } finally {
      release.resolve(undefined)
      flushed.mockRestore()
      await selecting.catch(() => undefined)
      await ctx.fiber.dispose()
    }
  })

  it('keeps a confirmed cold choice when its maintenance restoration fails to release', async () => {
    const { ctx, parent } = await setup([textResponse('done')])
    parkParent(ctx, parent)
    const warnings: string[] = []
    ctx.logger.warn = (text: string) => { warnings.push(text) }
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, target.childId)
    const failure = new Error('maintenance handle release failed')
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const flushed = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session.id === target.childId && endsWithSelection(session, 'released-late')) {
        const { handle } = requireLocalActivation(managerState(ctx).resident.get(target.childId)!)
        const dispose = handle.dispose.bind(handle)
        vi.spyOn(handle, 'dispose').mockImplementationOnce(async () => {
          await dispose()
          throw failure
        })
      }
      return flush(session)
    })
    try {
      await expect(ctx.subagents.selectModel(target.childId, { provider: 'mock', model: 'released-late' }, { kind: 'user' }, testSignal))
        .resolves.toEqual({ provider: 'mock', model: 'released-late' })
      expect(managerState(ctx).resident.has(target.childId)).toBe(false)
      expect(ctx.agents.get(target.childId)).toBeUndefined()
      expect(warnings.some(text => text.includes('maintenance handle release failed'))).toBe(true)
    } finally {
      flushed.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('leaves pending input to an execution instead of restoring its child for maintenance', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('pending handled')])
    parkParent(ctx, parent)
    const childId = brandString<SessionId>('pending-input-child')
    const header = { ...parent.session.header, id: childId, origin: 'subagent' as const, parentSession: parent.id }
    const pending = createUserMessage({ content: message('pending input'), source: { kind: 'user' } })
    await seedStoredSession(ctx.sessionPersistence, header, [
      {
        type: 'subagent/descriptor', seq: SessionSeq(0), time: Date.now(),
        data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'pending child' },
      },
      { type: 'model/selection', seq: SessionSeq(1), time: Date.now(), data: { provider: 'mock', model: 'mock' } },
      { type: 'agent/inbox/spliced', seq: SessionSeq(2), time: Date.now(), data: { target: 'next-turn', start: 0, inserted: [pending] } },
    ])
    parent.session.append('subagent/catalog', { version: 0, childId, childCreatedAt: header.createdAt, mode: 'continuable', label: 'pending child' })
    try {
      const before = await loadStoredSession(ctx.sessionPersistence, childId)
      await expect(ctx.subagents.selectModel(childId, { provider: 'mock', model: 'unused' }, { kind: 'user' }, testSignal))
        .rejects.toMatchObject({ code: 'CONTINUATION_UNAVAILABLE' })
      expect(ctx.agents.get(childId)).toBeUndefined()
      expect(await loadStoredSession(ctx.sessionPersistence, childId)).toEqual(before)
      expect(adapter.requests).toHaveLength(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('restores a child with no saved model through the choice it records', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('repaired')])
    parkParent(ctx, parent)
    const childId = brandString<SessionId>('model-less-child')
    const header = { ...parent.session.header, id: childId, origin: 'subagent' as const, parentSession: parent.id }
    await seedStoredSession(ctx.sessionPersistence, header, [{
      type: 'subagent/descriptor', seq: SessionSeq(0), time: Date.now(),
      data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'model-less child' },
    }])
    parent.session.append('subagent/catalog', { version: 0, childId, childCreatedAt: header.createdAt, mode: 'continuable', label: 'model-less child' })
    try {
      await expect(queuePrompt(ctx, childId, message('before repair'))).rejects.toMatchObject({ code: 'NOT_RESUMABLE' })
      const selection = { provider: 'mock', model: 'repaired' }
      await expect(ctx.subagents.selectModel(childId, selection, { kind: 'user' }, testSignal)).resolves.toEqual(selection)
      expect(ctx.agents.get(childId)).toBeUndefined()
      await queuePrompt(ctx, childId, message('after repair'))
      await waitNoActivation(ctx, childId)
      expect(adapter.requests.map(request => request.model)).toEqual(['repaired'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['descriptor', 'pending', 'used', 'inherited'] as const)('restores a historical child from its %s selection without rewriting the descriptor', async (source) => {
    const { ctx, parent, adapter } = await setup([textResponse('legacy continued')])
    parkParent(ctx, parent)
    const childId = brandString<SessionId>(`legacy-model-${source}`)
    const header = { ...parent.session.header, id: childId, origin: 'subagent' as const, parentSession: parent.id, isSeeded: source === 'inherited' }
    const selected: ModelSelection = { provider: 'mock', model: 'legacy-selected' }
    const events: SessionEvent[] = source === 'inherited'
      ? [
        { type: 'turn/start', data: { turn: 1 }, seq: SessionSeq(0), time: Date.now() },
        { type: 'request/header', data: { header: { config: selected }, reason: 'initial' }, seq: SessionSeq(1), time: Date.now() },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: SessionSeq(2), time: Date.now() },
      ]
      : []
    const inheritedEventCount = events.length
    if (source === 'inherited') events.push({ type: 'session/end-seed', data: { inherited: true }, seq: SessionSeq(events.length), time: Date.now() })
    events.push({
      type: 'subagent/descriptor', seq: SessionSeq(events.length), time: Date.now(),
      data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'legacy child', agentProvider: 'mock', agentModel: 'legacy-initial' },
    })
    if (source === 'pending' || source === 'used') events.push({ type: 'model/selection', data: selected, seq: SessionSeq(events.length), time: Date.now() })
    if (source === 'used') {
      events.push({ type: 'turn/start', data: { turn: 1 }, seq: SessionSeq(events.length), time: Date.now() })
      events.push({ type: 'request/header', data: { header: { config: selected }, reason: 'initial' }, seq: SessionSeq(events.length), time: Date.now() })
      events.push({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: SessionSeq(events.length), time: Date.now() })
    }
    await seedStoredSession(ctx.sessionPersistence, header, events, SessionLogOffset(inheritedEventCount))
    parent.session.append('subagent/catalog', { version: 0, childId, childCreatedAt: header.createdAt, mode: 'continuable', label: 'legacy child' })
    try {
      await queuePrompt(ctx, childId, message('continue historical child'))
      await waitNoActivation(ctx, childId)
      expect(adapter.requests.map(request => request.model)).toEqual([source === 'descriptor' ? 'legacy-initial' : 'legacy-selected'])
      const loaded = await loadStoredSession(ctx.sessionPersistence, childId)
      expect(loaded.events.slice(0, events.length)).toEqual(events)
      expect(loaded.events.filter(event => event.type === 'subagent/descriptor')).toHaveLength(1)
      expect(loaded.events.filter(event => event.type === 'model/selection')).toHaveLength(source === 'pending' || source === 'used' ? 1 : 0)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('continuable image Queue prompts', () => {
  const imageBlock = {
    type: 'image' as const,
    attachment: {
      attachmentId: 'att-1' as never, mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1,
    },
  }

  it('checks the subagent tree root model before accepting an image from a member', async () => {
    const { ctx, parent } = await setup(['hang'])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const sender = ctx.agents.get(started.childId)!
    const resolve = vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue({ inputModalities: ['text'] } as never)
    try {
      await expect(ctx.subagents.sendMessage(sender, parent.id, [imageBlock], { signal: testSignal }))
        .rejects.toMatchObject({ code: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })
      expect(parent.inbox.nextStep).toHaveLength(0)
    } finally {
      resolve.mockRestore()
      await started.dispose()
    }
  })

  it('admits an image message to a routeless tree root without borrowing the sending child model', async () => {
    const { ctx } = await setup(['hang'])
    const root = await createTestAgent(ctx, brandString<SessionId>('routeless-image-root'), {})
    const started = await ctx.subagents.startActivation({
      ...startSpec(root), delivery: 'caller', agentOptions: { provider: 'mock', model: 'child-model' },
    })
    const child = ctx.agents.get(started.childId)!
    const resolve = vi.spyOn(ctx.llm, 'resolveModelInfo')
    try {
      await expect(ctx.subagents.sendMessage(child, root.id, [imageBlock], { signal: testSignal }))
        .resolves.toBeTypeOf('string')
      expect(resolve).not.toHaveBeenCalled()
      expect(root.model.current()).toBeUndefined()
    } finally {
      await started.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('admits an image when a cold child is restored with an image-capable selection', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('image answer')])
    parkParent(ctx, parent)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    const resolve = vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue({ inputModalities: ['text', 'image'] } as never)
    try {
      await expect(queuePrompt(ctx, started.childId, [imageBlock])).resolves.toBeTypeOf('string')
      await waitNoActivation(ctx, started.childId)
      expect(resolve).toHaveBeenCalledWith('mock', 'mock', testSignal)
      const stored = await loadStoredSession(ctx.sessionPersistence, started.childId)
      expect(stored.events.some(event => event.type === 'user/message'
        && event.data.content.some(block => block.type === 'image'))).toBe(true)
    } finally {
      resolve.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('refuses an image follow-up when the child model declines image input, leaving no partial message', async () => {
    const { ctx, parent } = await setup([textResponse('child work')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    const resolve = vi.spyOn(ctx.llm, 'resolveModelInfo')
      .mockResolvedValue({ inputModalities: ['text'] } as never)

    await expect(queuePrompt(ctx, started.childId, [
      { type: 'text' as const, text: 'see this' },
      imageBlock,
    ]))
      .rejects.toMatchObject({ code: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })

    expect(resolve).toHaveBeenCalledWith('mock', 'mock', testSignal)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'see this')).toBe(false)
    await drainManager(ctx)
  })

  it('delivers an image follow-up to a resident child when its model accepts image input', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child work'), gate: releaseFirst.promise },
      { chunks: textResponse('image reply') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => {
      expect(adapter.requests).toHaveLength(1)
    })
    vi.spyOn(ctx.llm, 'resolveModelInfo')
      .mockResolvedValue({ inputModalities: ['text', 'image'] } as never)

    await queuePrompt(ctx, started.childId, [
      { type: 'text' as const, text: 'compare' },
      imageBlock,
    ])
    releaseFirst.resolve(undefined)
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    const delivered = loaded.events.find(event => event.type === 'user/message'
      && event.data.content.some(block => block.type === 'image'))
    expect(delivered?.type === 'user/message' && delivered.data.content).toEqual([
      { type: 'text', text: 'compare' },
      imageBlock,
    ])
    await drainManager(ctx)
  })

  it('orders model switches after an image capability read and rejects later images on the new model', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first answer'), gate: releaseFirst.promise },
      { chunks: textResponse('queued image answer') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const capability = Promise.withResolvers<{ inputModalities: string[] }>()
    const entered = Promise.withResolvers<undefined>()
    try {
      const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      await ctx.subagents.selectModel(started.childId, { provider: 'mock', model: 'vision' }, { kind: 'user' }, testSignal)
      const child = ctx.agents.get(started.childId)!
      const resolve = vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementationOnce(() => {
        entered.resolve(undefined)
        return capability.promise as never
      }).mockResolvedValue({ inputModalities: ['text'] } as never)
      const admitted = queuePrompt(ctx, started.childId, [imageBlock])
      await entered.promise
      const selected = ctx.subagents.selectModel(started.childId, { provider: 'mock', model: 'text-only' }, { kind: 'user' }, testSignal)
      expect(child.model.current()).toEqual({ provider: 'mock', model: 'vision' })
      capability.resolve({ inputModalities: ['text', 'image'] })
      await expect(admitted).resolves.toBeTypeOf('string')
      await expect(selected).resolves.toEqual({ provider: 'mock', model: 'text-only' })
      expect(resolve.mock.calls[0]?.slice(0, 2)).toEqual(['mock', 'vision'])
      expect(child.inbox.nextTurn.some(item => item.content.some(block => block.type === 'image'))).toBe(true)
      await expect(queuePrompt(ctx, started.childId, [imageBlock]))
        .rejects.toMatchObject({ code: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })
      expect(resolve.mock.calls[1]?.slice(0, 2)).toEqual(['mock', 'text-only'])
      releaseFirst.resolve(undefined)
      await waitNoActivation(ctx, started.childId)
    } finally {
      capability.resolve({ inputModalities: ['text', 'image'] })
      releaseFirst.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('re-checks the disposal cutoff when a drain begins during a live image capability read', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('child work'), gate: releaseFirst.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const capability = Promise.withResolvers<{ inputModalities: string[] }>()
    const readingCapability = Promise.withResolvers<undefined>()
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation(() => {
      readingCapability.resolve(undefined)
      return capability.promise as never
    })

    const delivery = queuePrompt(ctx, started.childId, [imageBlock])
    try {
      await Promise.race([readingCapability.promise, delivery])
      releaseFirst.resolve(undefined)
      const draining = drainManager(ctx)
      capability.resolve({ inputModalities: ['text', 'image'] })

      await expect(delivery).rejects.toMatchObject({ code: 'DRAINING' })
      await draining
    } finally {
      releaseFirst.resolve(undefined)
      capability.resolve({ inputModalities: ['text', 'image'] })
      await Promise.allSettled([delivery, drainManager(ctx)])
    }
  })

  it('rejects a materialized image follow-up whose capability read raced a drain', async () => {
    const { ctx, parent } = await setup([textResponse('child work')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    const capability = Promise.withResolvers<{ inputModalities: string[] }>()
    const readingCapability = Promise.withResolvers<undefined>()
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation(() => {
      readingCapability.resolve(undefined)
      return capability.promise as never
    })

    const delivery = queuePrompt(ctx, started.childId, [imageBlock])
    try {
      await Promise.race([readingCapability.promise, delivery])
      const draining = drainManager(ctx)
      capability.resolve({ inputModalities: ['text', 'image'] })

      await expect(delivery).rejects.toMatchObject({ code: 'ACTIVATION_CLOSING' })
      await draining
    } finally {
      capability.resolve({ inputModalities: ['text', 'image'] })
      await Promise.allSettled([delivery, drainManager(ctx)])
    }
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.events.some(event => event.type === 'user/message'
      && event.data.content.some(block => block.type === 'image'))).toBe(false)
  })


})

describe('target-only Queue residency routing', () => {
  it('fails a cold follow-up when Session query is unavailable', async () => {
    const { ctx } = await setupWith(new MockAdapter([]), {
      persistence: false,
      sessionQuery: false,
    })

    await expect(queuePrompt(ctx, brandString<SessionId>('cold-without-query'), message('continue')))
      .rejects.toMatchObject({ code: 'CONTINUATION_UNAVAILABLE' })
  })

  it('enqueues in the same Activation while it is running, preserving one inbox FIFO', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first'), gate: releaseFirst.promise },
      { chunks: textResponse('second') },
      { chunks: textResponse('third') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)
    expect(child?.status).toBe('running')

    // Both messages queue behind the open turn, in call order.
    const firstMessage = await queuePrompt(ctx, started.childId, message('first follow-up'))
    const secondMessage = await queuePrompt(ctx, started.childId, message('second follow-up'))
    expect(firstMessage).not.toBe(secondMessage)
    // Still the same Activation: no second child Agent was created.
    expect(ctx.agents.get(started.childId)).toBe(child)

    releaseFirst.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(userTexts(loaded.events)).toEqual(['child task', 'first follow-up', 'second follow-up'])
  })

  it('cold-resumes a settled child into a new Activation', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('after resume')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const messageId = await queuePrompt(ctx, started.childId, message('continue please'))
    expect(messageId).toBeTypeOf('string')
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(userTexts(loaded.events)).toEqual(['child task', 'continue please'])
    // One descriptor only: cold resume never re-seeds it.
    expect(loaded.events.filter(event => event.type === 'subagent/descriptor')).toHaveLength(1)
  })

  it('cold-resumes after the initial provider unregisters', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('after resume')])
    const disposeProvider = ctx.subagents.registerProvider({
      name: 'retired',
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      inheritsParentContext: false,
      start: async () => { throw new Error('one-shot start is not used') },
      continuable: true,
    })
    const starts: SubagentRunInfo[] = []
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/start', info => void starts.push(info))
    ctx.on('subagent/end', info => void ends.push(info))

    const started = await ctx.subagents.startActivation({ ...startSpec(parent, 'retired'), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    disposeProvider()
    expect(ctx.subagents.getProvider('retired')).toBeUndefined()

    await expect(queuePrompt(ctx, started.childId, message('continue without provider')))
      .resolves.toBeTypeOf('string')
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(ends).toHaveLength(2) })

    expect(starts.map(info => info.provider)).toEqual(['retired', 'retired'])
    expect(ends.map(info => info.runId)).toEqual(starts.map(info => info.runId))
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(userTexts(loaded.events)).toEqual(['child task', 'continue without provider'])
  })

  it('cold-resumes a finished creator while its child keeps the same instance', async () => {
    const releaseCreator = Promise.withResolvers<undefined>()
    const releaseLeaf = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('creator done'), gate: releaseCreator.promise },
      { chunks: textResponse('leaf'), gate: releaseLeaf.promise },
      { chunks: textResponse('creator resumed') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const creator = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const first = ctx.agents.get(creator.childId)!
    const leaf = await ctx.subagents.startActivation({ ...startSpec(first), delivery: 'parent' })
    const leafAgent = ctx.agents.get(leaf.childId)!
    try {
      releaseCreator.resolve(undefined)
      await waitNoActivation(ctx, creator.childId)
      await queuePrompt(ctx, creator.childId, message('again'))
      expect(ctx.agents.get(creator.childId)).not.toBe(first)
      expect(ctx.agents.get(leaf.childId)).toBe(leafAgent)
      await waitNoActivation(ctx, creator.childId)
      releaseLeaf.resolve(undefined)
      await waitNoActivation(ctx, leaf.childId)
      expect(ctx.agents.get(creator.childId)).toBeUndefined()
      const loaded = await loadStoredSession(ctx.sessionPersistence, creator.childId)
      expect(userTexts(loaded.events)).toEqual(['child task', 'again'])
    } finally {
      releaseCreator.resolve(undefined)
      releaseLeaf.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('delivers to a nested target by id and rejects a root as a subagent target', async () => {
    const { ctx, parent } = await setup(['hang', 'hang', 'hang'])
    const first = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const second = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const creator = ctx.agents.get(second.childId)!
    const leaf = await ctx.subagents.startActivation({ ...startSpec(creator), delivery: 'caller' })
    try {
      await expect(queuePrompt(ctx, leaf.childId, message('direct follow-up')))
        .resolves.toBeTypeOf('string')
      await expect(queuePrompt(ctx, parent.id, message('wrong direction')))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    } finally {
      await Promise.all([first.dispose(), second.dispose(), leaf.dispose()])
    }
  })

  it('rejects a cold target whose persisted identity cannot establish tree membership', async () => {
    const { ctx, parent } = await setup([])
    const childId = brandString<SessionId>('child-without-descriptor')
    const child = await ctx.agents.create({
      sessionId: childId,
      meta: { origin: 'subagent', parentSession: parent.id },
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    await ctx.sessions.flush(child.agent.session)
    await child.dispose()

    const rejection: unknown = await queuePrompt(ctx, childId, message('continue'))
      .catch((error: unknown) => error)
    expect(rejection).toMatchObject({
      code: 'UNAUTHORIZED',
      message: `agent "${childId}" is not a member of this subagent tree`,
    })
    expect(String(rejection)).not.toContain('send_message')
    await expect(ctx.subagents.sendMessage(parent, childId, message('continue'), { signal: testSignal }))
      .rejects.toMatchObject({ code: 'NOT_RESUMABLE' })
  })

  it('rejects a cold target whose persisted descriptor is corrupt as not resumable', async () => {
    const { ctx, parent } = await setup([])
    const childId = brandString<SessionId>('child-with-corrupt-descriptor')
    const child = await ctx.agents.create({
      sessionId: childId,
      meta: { origin: 'subagent', parentSession: parent.id },
      agentOptions: { provider: 'mock', model: 'mock' },
      setup: (_childCtx, agent) => {
        agent.session.append('subagent/descriptor', {
          version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'continuable', provider: 'spawn', label: 7,
        } as never)
      },
    })
    await ctx.sessions.flush(child.agent.session)
    await child.dispose()

    await expect(ctx.subagents.sendMessage(parent, childId, message('continue'), { signal: testSignal }))
      .rejects.toMatchObject({
        name: 'SubagentError',
        code: 'NOT_RESUMABLE',
        message: `subagent "${childId}" has a corrupt continuation descriptor and cannot be resumed; choose a different target`,
        cause: expect.objectContaining({ message: 'persisted subagent descriptor label must be a string' }) as Error,
      })
  })

  it('reports an unknown child id as unavailable', async () => {
    const { ctx } = await setup([])
    await expect(queuePrompt(ctx, brandString<SessionId>('missing'), message('hello')))
      .rejects.toMatchObject({ code: 'NOT_RESUMABLE' })
  })

  it('propagates cancellation while inspecting a cold child', async () => {
    const { ctx, parent } = await setup([textResponse('first')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    const inspectStarted = Promise.withResolvers<undefined>()
    const inspect = vi.spyOn(ctx.sessionPersistence, 'open').mockImplementation((_id, _access, options) => {
      return new Promise<never>((_resolve, reject) => {
        const signal = options?.signal
        if (signal === undefined) {
          reject(new Error('cold inspection must receive the followup signal'))
          return
        }
        inspectStarted.resolve(undefined)
        signal.addEventListener('abort', () => {
          reject(reason)
        }, { once: true })
      })
    })
    const controller = new AbortController()
    const reason = new Error('cold inspection cancelled')

    try {
      const delivery = queuePrompt(ctx, started.childId, message('cancel me'), controller.signal)
      await inspectStarted.promise
      controller.abort(reason)
      await expect(delivery).rejects.toBe(reason)
    } finally {
      inspect.mockRestore()
    }
  })

  it('preserves a SubagentError raised while cold-materializing a child', async () => {
    const { ctx, parent } = await setup([textResponse('first')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    const failure = new SubagentError('materialization denied', 'UNAUTHORIZED')
    ctx.agents.resume = () => Promise.reject(failure)

    await expect(queuePrompt(ctx, started.childId, message('continue')))
      .rejects.toBe(failure)
  })

  it('cold-resumes a delivery that lost the race with final disposal', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('after the race')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    // Deliver in the same tick the settlement watcher opens its transaction:
    // exactly one side wins the cutoff. A delivery that loses awaits release and
    // cold-resumes rather than reaching a handle being torn down.
    const delivery = child.whenIdle().then(() =>
      queuePrompt(ctx, started.childId, message('raced')))

    await expect(delivery).resolves.toBeTypeOf('string')
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'raced')).toBe(true)
  })
})

describe('continuable human steering delivery', () => {
  it.each(['queue', 'steer'] as const)('distinguishes delegated tasks from cold %s input without RPC metadata', async (delivery) => {
    const { ctx, parent, adapter } = await setup([
      textResponse('root answer'), textResponse('child answer'), textResponse('human answer'), textResponse('agent answer'),
    ])
    try {
      parent.followup(createUserMessage({ content: message('root question'), source: { kind: 'user' } }))
      await parent.whenIdle()
      parkParent(ctx, parent)
      const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await expect(started.result).resolves.toMatchObject({ stopReason: 'completed' })
      let ended = Promise.withResolvers<undefined>()
      ctx.on('subagent/end', (info) => { if (info.id === started.childId) ended.resolve(undefined) })
      const id = await subagentManager(ctx).deliverPrompt(started.childId, message('human question'), {
        delivery, source: { kind: 'user' }, signal: testSignal,
      })
      await ended.promise
      ended = Promise.withResolvers<undefined>()
      await ctx.subagents.sendMessage(parent, started.childId, message('agent question'), { signal: testSignal })
      await ended.promise

      expect(adapter.requests).toHaveLength(4)
      expect(adapter.requests[0]!.messages.find(item => item.source?.kind === 'user')?.content)
        .toEqual(message('root question'))
      const task = adapter.requests[1]!.messages.find(item => item.source?.kind === 'agent-message')!
      expect(task.source).toEqual({
        kind: 'agent-message', form: 'relay', senderSessionId: parent.id,
      })
      expect(task.content).toHaveLength(3)
      expect(task.content.slice(0, 2)).toEqual([
        { type: 'text', text: 'Agent lead sent a message: ' },
        { type: 'text', text: 'child task' },
      ])
      const guidance = task.content[2]!
      expect(guidance.type === 'text' && guidance.text).toMatch(/^Your final answer is delivered automatically /)
      const received = adapter.requests[2]!.messages.find(item => item.id === id)
      expect(received).toMatchObject({
        role: 'user', source: { kind: 'user' }, content: message('human question'),
      })
      expect(adapter.requests[3]!.messages.findLast(item => item.source?.kind === 'agent-message')?.content)
        .toEqual([{ type: 'text', text: 'Agent lead sent a message: ' }, ...message('agent question')])
      const stored = await loadStoredSession(ctx.sessionPersistence, started.childId)
      expect(stored.events.find(event => event.type === 'user/message' && event.data.id === id)?.data).toEqual(received)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('places resident steering in nextStep with its durable identity and source', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first'), gate: release.promise },
      { chunks: textResponse('steered') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!

    const receipt = await humanPrompt(ctx, started.childId, 'resident steer', 'steer')
    expect(child.inbox.nextStep).toContainEqual(expect.objectContaining({
      id: receipt.messageId,
      content: message('resident steer'),
      source: { kind: 'user', rpcId: 'request-resident steer' },
    }))

    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })

  it('cold-resumes steering into nextStep instead of inventing another queue', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('steered')])
    parkParent(ctx, parent)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const receipt = await humanPrompt(ctx, started.childId, 'cold steer', 'steer')
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.events.some(event => event.type === 'agent/inbox/spliced'
      && event.data.target === 'next-step'
      && event.data.inserted.some(message => message.id === receipt.messageId))).toBe(true)
    expect(hasUserText(loaded.events, 'cold steer')).toBe(true)
  })
})

describe('continuable child ownership', () => {
  it.each(['queue', 'steer'] as const)('delivers human %s to a resident and cold child after its creator exits', async (delivery) => {
    const releaseCreator = Promise.withResolvers<undefined>()
    const releaseLeaf = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('creator done'), gate: releaseCreator.promise },
      { chunks: textResponse('leaf'), gate: releaseLeaf.promise },
      { chunks: textResponse('resident follow-up') },
      { chunks: textResponse('cold follow-up') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const starts: SubagentRunInfo[] = []
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/start', info => void starts.push(info))
    ctx.on('subagent/end', info => void ends.push(info))
    parkParent(ctx, parent)
    const creator = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const creatorAgent = ctx.agents.get(creator.childId)!
    const leaf = await ctx.subagents.startActivation({ ...startSpec(creatorAgent), delivery: 'parent' })
    try {
      releaseCreator.resolve(undefined)
      await waitNoActivation(ctx, creator.childId)
      await humanPrompt(ctx, leaf.childId, 'resident follow-up', delivery)
      releaseLeaf.resolve(undefined)
      await waitNoActivation(ctx, leaf.childId)
      await humanPrompt(ctx, leaf.childId, 'cold follow-up', delivery)
      await waitNoActivation(ctx, leaf.childId)
      expect(ctx.agents.get(creator.childId)).toBeUndefined()
      const loaded = await loadStoredSession(ctx.sessionPersistence, leaf.childId)
      expect(loaded.meta.parentSession).toBe(creator.childId)
      expect(starts.filter(info => info.id === leaf.childId).map(info => info.parentSessionId)).toEqual([creator.childId, creator.childId])
      expect(ends.filter(info => info.id === leaf.childId).map(info => info.parentSessionId)).toEqual([creator.childId, creator.childId])
      expect(hasUserText(loaded.events, 'resident follow-up')).toBe(true)
      expect(hasUserText(loaded.events, 'cold follow-up')).toBe(true)
      const get = ctx.agents.get.bind(ctx.agents)
      const roots = vi.spyOn(ctx.agents, 'get').mockImplementation(id => id === parent.id ? undefined : get(id))
      try {
        await expect(humanPrompt(ctx, leaf.childId, 'root offline', delivery))
          .rejects.toMatchObject({ code: 'subagent/delivery-unavailable' })
        expect(ctx.agents.get(leaf.childId)).toBeUndefined()
      } finally {
        roots.mockRestore()
      }
    } finally {
      releaseCreator.resolve(undefined)
      releaseLeaf.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('releases a finished creator while its child remains owned by the subagent tree root', async () => {
    const releaseCreator = Promise.withResolvers<undefined>()
    const releaseLeaf = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('creator done'), gate: releaseCreator.promise },
      { chunks: textResponse('leaf'), gate: releaseLeaf.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const creator = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = ctx.agents.get(creator.childId)!
    const leaf = await ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' })
    try {
      releaseCreator.resolve(undefined)
      await waitNoActivation(ctx, creator.childId)
      const leafAgent = ctx.agents.get(leaf.childId)!
      expect(leafAgent.session.header.parentSession).toBe(creator.childId)
      expect(ctx.subagents.rootOf(leafAgent)).toBe(parent)
      await expect(ctx.subagents.waitForTreeWork(leafAgent)).resolves.toBe(false)
      await expect(ctx.subagents.sendMessage(leafAgent, parent.id, message('still here'), { signal: testSignal }))
        .resolves.toBeTypeOf('string')
      releaseLeaf.resolve(undefined)
      await waitNoActivation(ctx, leaf.childId)
      expect(ctx.agents.get(creator.childId)).toBeUndefined()
    } finally {
      releaseCreator.resolve(undefined)
      releaseLeaf.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it.each([false, true])('archives a descendant through an offline creator (cold resume=%s)', async (coldResume) => {
    const releaseCreator = Promise.withResolvers<undefined>()
    const releaseLeaf = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('creator done'), gate: releaseCreator.promise },
      { chunks: textResponse('leaf'), ...coldResume ? {} : { gate: releaseLeaf.promise } },
      ...coldResume ? [{ chunks: textResponse('resumed leaf'), gate: releaseLeaf.promise }] : [],
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const archived: SessionId[] = []
    ctx.provide('workspaceRegistry', { get archivedSessionIds() { return archived } } as never)
    const creator = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const leaf = await ctx.subagents.startActivation({ ...startSpec(ctx.agents.get(creator.childId)!), delivery: 'caller' })
    try {
      releaseCreator.resolve(undefined)
      await waitNoActivation(ctx, creator.childId)
      expect(ctx.sessions.get(creator.childId)).toBeUndefined()
      if (coldResume) {
        await waitNoActivation(ctx, leaf.childId)
        await queuePrompt(ctx, leaf.childId, message('continue'))
      }
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(coldResume ? 3 : 2) })
      const agent = ctx.agents.get(leaf.childId)!
      const activity = await ctx.waterfall('workspace/session-activity', { sessionId: parent.id }, () => Promise.resolve([]))
      expect(activity.find(item => item.kind === 'subagent')).toEqual({
        kind: 'subagent', items: [expect.objectContaining({ id: leaf.childId })],
      })
      const proposed = () => ctx.waterfall('agent/pre-step', {
        agent, modelSelection: { provider: 'mock', model: 'mock' }, messages: [], turn: 2, step: 1, signal: testSignal,
      }, () => Promise.resolve({ kind: 'enter' as const, messages: [] }))
      for (const ancestor of [parent.id, creator.childId]) {
        archived.push(ancestor)
        expect(await proposed()).toEqual({ kind: 'reject' })
        archived.length = 0
        expect(await proposed()).toEqual({ kind: 'enter', messages: [] })
      }
      const cancel = vi.spyOn(agent, 'cancel')
      const stopped = ctx.parallel('workspace/session-stop', { sessionIds: [parent.id] })
      expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'parent' })
      // The gated model response ignores cancellation; the stop resolves once the leaf's turn ends and it is disposed.
      releaseLeaf.resolve(undefined)
      await stopped
      expect(ctx.agents.get(leaf.childId)).toBeUndefined()
    } finally {
      releaseCreator.resolve(undefined)
      releaseLeaf.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('does not add a top-level parent to the waiting graph', async () => {
    const { ctx, parent } = await setup([textResponse('done')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    // The top-level parent remains independently registered after its child settles.
    expect(ctx.agents.get(parent.id)).toBe(parent)
  })
})

describe('continuable durability and teardown', () => {
  it('rechecks direct Agent inbox work accepted during the final flush', async () => {
    const releaseFirstTurn = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first answer'), gate: releaseFirstTurn.promise },
      { chunks: textResponse('late answer') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const flushing = Promise.withResolvers<undefined>()
    const releaseFlush = Promise.withResolvers<undefined>()
    let childFlushes = 0
    ctx.on('session/flush', async (session) => {
      if (session.header.parentSession === undefined) return
      childFlushes++
      if (childFlushes !== 1) return
      flushing.resolve(undefined)
      await releaseFlush.promise
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = ctx.agents.get(started.childId)!
    const cancelSpy = vi.spyOn(child, 'cancel')
    releaseFirstTurn.resolve(undefined)
    await flushing.promise
    expect(cancelSpy).not.toHaveBeenCalled()
    child.followup(createUserMessage({ content: message('accepted during flush'), source: { kind: 'user' } }))
    await vi.waitFor(() => {
      expect(adapter.requests).toHaveLength(2)
      expect(hasAssistantText(child.session.snapshotEvents(), 'late answer')).toBe(true)
    })
    await child.whenIdle()
    expect(cancelSpy).not.toHaveBeenCalled()
    releaseFlush.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    expect(childFlushes).toBe(2)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'accepted during flush')).toBe(true)
    expect(hasAssistantText(loaded.events, 'late answer')).toBe(true)
  })

  it('retries after Session-only work completes during the final flush', async () => {
    const releaseFirstTurn = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('answer'), gate: releaseFirstTurn.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const flushing = Promise.withResolvers<undefined>()
    const releaseFlush = Promise.withResolvers<undefined>()
    let childFlushes = 0
    ctx.on('session/flush', async (session) => {
      if (session.header.parentSession === undefined) return
      childFlushes++
      if (childFlushes !== 1) return
      flushing.resolve(undefined)
      await releaseFlush.promise
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = ctx.agents.get(started.childId)!
    releaseFirstTurn.resolve(undefined)
    await flushing.promise
    child.session.append('user/message', createUserMessage({
      content: message('detached result'),
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    releaseFlush.resolve(undefined)

    await waitNoActivation(ctx, started.childId)
    expect(childFlushes).toBe(2)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'detached result')).toBe(true)
  })

  it('keeps a child acquired during the final flush before settling', async () => {
    const releaseFirstTurn = Promise.withResolvers<undefined>()
    const releaseGrandchild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child answer'), gate: releaseFirstTurn.promise },
      { chunks: textResponse('grandchild answer'), gate: releaseGrandchild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const flushing = Promise.withResolvers<undefined>()
    const releaseFlush = Promise.withResolvers<undefined>()
    let heldFinalFlush = false
    ctx.on('session/flush', async (session) => {
      if (session.header.parentSession !== parent.id || heldFinalFlush) return
      heldFinalFlush = true
      flushing.resolve(undefined)
      await releaseFlush.promise
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = ctx.agents.get(started.childId)!
    releaseFirstTurn.resolve(undefined)
    await flushing.promise
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })

    releaseFlush.resolve(undefined)
    await passSettlementCheck(ctx, started.childId)
    expect(ctx.agents.get(started.childId)).toBe(child)

    releaseGrandchild.resolve(undefined)
    await waitNoActivation(ctx, grandchild.childId)
    await waitNoActivation(ctx, started.childId)
  })

  it('lets explicit disposal win while the natural final flush is pending', async () => {
    const releaseFirstTurn = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('answer'), gate: releaseFirstTurn.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const flushing = Promise.withResolvers<undefined>()
    const releaseFlush = Promise.withResolvers<undefined>()
    let heldFinalFlush = false
    ctx.on('session/flush', async (session) => {
      if (session.header.parentSession !== parent.id || heldFinalFlush) return
      heldFinalFlush = true
      flushing.resolve(undefined)
      await releaseFlush.promise
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    releaseFirstTurn.resolve(undefined)
    await flushing.promise
    const drained = drainManager(ctx)
    await drained

    releaseFlush.resolve(undefined)
    await passSettlementCheck(ctx, started.childId)
    expect(ctx.agents.get(started.childId)).toBeUndefined()
  })

  it('rechecks maintenance that claims the Agent during the final flush', async () => {
    const releaseFirstTurn = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: releaseFirstTurn.promise }])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    const flushing = Promise.withResolvers<undefined>()
    const releaseFlush = Promise.withResolvers<undefined>()
    let heldFinalFlush = false
    ctx.on('session/flush', async (session) => {
      if (session.header.parentSession === undefined || heldFinalFlush) return
      heldFinalFlush = true
      flushing.resolve(undefined)
      await releaseFlush.promise
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = ctx.agents.get(started.childId)!
    const cancelSpy = vi.spyOn(child, 'cancel')
    releaseFirstTurn.resolve(undefined)
    await flushing.promise
    expect(cancelSpy).not.toHaveBeenCalled()
    const releaseMaintenance = Promise.withResolvers<undefined>()
    let maintenanceSignal: AbortSignal | undefined
    const maintenance = child.runMaintenance(async (signal) => {
      maintenanceSignal = signal
      await releaseMaintenance.promise
    })
    const runMaintenance = child.runMaintenance.bind(child)
    const settlementClaimAttempted = Promise.withResolvers<undefined>()
    vi.spyOn(child, 'runMaintenance').mockImplementation((task) => {
      settlementClaimAttempted.resolve(undefined)
      return runMaintenance(task)
    })

    releaseFlush.resolve(undefined)
    await settlementClaimAttempted.promise
    expect(maintenanceSignal?.aborted).toBe(false)
    expect(ctx.agents.get(started.childId)).toBe(child)

    releaseMaintenance.resolve(undefined)
    await maintenance
    await waitNoActivation(ctx, started.childId)
  })

  it('settles despite the persistence backend being disposed mid-run', async () => {
    const releaseResponse = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('unconfirmed answer'), gate: releaseResponse.promise },
    ])
    const { ctx, parent, disposePersistence } = await setupWith(adapter)
    const warnings: string[] = []
    ctx.logger.warn = (message: string) => { warnings.push(message) }

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    // Tear down the whole backend under the child's open write path: its
    // teardown closes the handle (draining what was buffered) and detaches
    // the durability listeners, so the final flush finds no participant and
    // never pins the Activation.
    await disposePersistence!()
    releaseResponse.resolve(undefined)

    await waitNoActivation(ctx, started.childId)
    expect(warnings.join('\n')).not.toContain('final session flush')
  })

  it('logs a failed final flush after every listener settles without failing the Activation', async () => {
    const { ctx, parent } = await setup([textResponse('answer')])
    const warnings: string[] = []
    const ends: SubagentRunEndInfo[] = []
    let peerFlushed = false
    ctx.logger.warn = (message: string) => { warnings.push(message) }
    ctx.on('subagent/end', info => void ends.push(info))
    ctx.on('session/flush', (session) => {
      if (session.header.parentSession !== undefined) throw new Error('disk full')
    })
    ctx.on('session/flush', (session) => {
      if (session.header.parentSession !== undefined) peerFlushed = true
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    expect(peerFlushed).toBe(true)
    expect(warnings.some(warning => warning.includes('best-effort final session flush failed'))).toBe(true)
    expect(ends.at(-1)?.stopReason).toBe('completed')
  })

  it('logs a teardown failure reached through normal settlement', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const warnings: string[] = []
    ctx.logger.warn = (message: string) => { warnings.push(message) }

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const activation = managerState(ctx).resident.get(started.childId)!
    const handle = requireLocalActivation(activation).handle
    const realDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      await realDispose()
      throw new Error('normal settlement cleanup failed')
    }

    hold.resolve(undefined)

    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => {
      expect(warnings.some(warning => warning.includes('normal settlement cleanup failed'))).toBe(true)
    }, { timeout: 5_000 })
  })

  it.each(['another owner disposes the child', 'the manager unloads'] as const)('settles with the outcome of the whole epoch when %s', async (teardown) => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    let epochStart: number | undefined
    ctx.on('subagent/start', (info) => { epochStart = ctx.agents.get(info.id)!.session.seq })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const activation = requireLocalActivation(managerState(ctx).resident.get(started.childId)!)
    const session = activation.handle.agent.session

    // Both teardowns cancel the open turn; its ending commits after the child
    // scope's listeners, or the manager context's, would already be gone.
    const disposed = teardown === 'the manager unloads'
      ? subagentConfigs.get(ctx)!.fiber.dispose()
      : activation.handle.dispose()
    hold.resolve(undefined)
    await disposed

    const epoch = session.snapshotEvents().slice(epochStart)
    expect(epoch.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'aborted' } } })
    await expect(started.result).resolves.toEqual({
      output: finalAssistantOutput(epoch) ?? [],
      stopReason: epochStopReason(foldConsumedWork(epoch)),
    })
    await expect(started.result).resolves.toMatchObject({ stopReason: 'aborted' })
  })

  it('includes an event appended while the child scope is being disposed', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    let epochStart: number | undefined
    ctx.on('subagent/start', (info) => { epochStart = ctx.agents.get(info.id)!.session.seq })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const activation = requireLocalActivation(managerState(ctx).resident.get(started.childId)!)
    const child = activation.handle.agent
    // Scope disposers start in one microtask drain, so a macrotask later the
    // child scope's own listeners are gone.
    child.ctx.effect(() => async () => {
      await new Promise(resolve => setImmediate(resolve))
      child.session.append('assistant/message', {
        stream: [], turn: 1, step: 1,
        message: createAssistantMessage({ content: [{ type: 'text', text: 'late answer' }], source: { provider: 'mock', model: 'mock' } }),
      }, { surfaceOp: 'append' })
    }, 'test: late append')
    // Keep the settlement watcher behind the lock, so the manager captures the
    // result in `agent/disposed`, after the child scope is gone.
    const lock = await holdChildLock(ctx, started.childId)

    const disposed = activation.handle.dispose()
    hold.resolve(undefined)
    await disposed
    lock.release()
    await lock.held

    const epoch = child.session.snapshotEvents().slice(epochStart)
    await expect(started.result).resolves.toEqual({
      output: finalAssistantOutput(epoch) ?? [],
      stopReason: epochStopReason(foldConsumedWork(epoch)),
    })
    await expect(started.result).resolves.toMatchObject({ output: [{ type: 'text', text: 'late answer' }] })
  })

  it('rejects the result with the error that folding its events threw', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    ctx.logger.warn = () => {}
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const malformed = child.session.append('assistant/attempt', { turn: 1, step: 1 } as SessionEventMap['assistant/attempt'])
    let expected: unknown
    try { finalAssistantOutput([malformed]) } catch (error: unknown) { expected = error }
    expect(expected).toBeInstanceOf(TypeError)

    hold.resolve(undefined)
    await expect(started.result).rejects.toThrow((expected as TypeError).message)
  })

  it('observes a child that runs outside the scope the manager is mounted in', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    const root = mkdtempSync(join(tmpdir(), 'dsh-subagent-continuation-'))
    const persistence = ctx.use(JsonlSessionPersistence, { root })
    await persistence
    cleanups.push(async () => {
      await ctx.fiber.dispose()
      await persistence.dispose()
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })
    await ctx.use(AgentLoop, {})
    await ctx.use(TestSessionQuery)
    await mountWorkingDirectoryFixture(ctx)
    if (ctx.get('sessionProjections') === undefined) await ctx.use(SessionProjectionRegistry)
    await createScope(ctx, {}).ctx.use(SubagentRuntime, {})
    await ctx.use(SubagentSpawn, { providerName: 'spawn' })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('answer')]))
    const parent = await createTestAgent(ctx, brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })

    await expect(started.result).resolves.toEqual({ output: [{ type: 'text', text: 'answer' }], stopReason: 'completed' })
  })

  it('releases the activation-owner scope when manager teardown fails', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const errors: unknown[] = []
    ctx.logger.error = (error: unknown) => { errors.push(error) }
    ctx.logger.warn = () => {}
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const { ownerCtx, resident } = managerState(ctx)
    const handle = requireLocalActivation(resident.get(started.childId)!).handle
    const realDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      await realDispose()
      throw new Error('child cleanup failed')
    }

    const unloaded = subagentConfigs.get(ctx)!.fiber.dispose()
    hold.resolve(undefined)
    await unloaded

    // The drain rejected, so the manager's teardown failed after settling the child.
    expect(String(errors.at(-1))).toContain('child cleanup failed')
    expect(ownerCtx.fiber.state).toBe(FiberState.DISPOSED)
  })

  it('disposes every subagent tree instance on manager teardown', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child done'), gate: hold.promise },
      { chunks: textResponse('grandchild'), gate: hold.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' })
    await vi.waitFor(() => { expect(ctx.agents.get(grandchild.childId)).toBeDefined() })

    const disposals: SessionId[] = []
    ctx.on('agent/disposed', ({ agent }) => { disposals.push(agent.id) })
    const drained = drainManager(ctx)
    // Let the held model call observe its cancellation so quiescence can settle.
    hold.resolve(undefined)
    await drained

    expect(new Set(disposals)).toEqual(new Set([started.childId, grandchild.childId]))
    // Durable sessions survive process-local teardown.
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.meta.id).toBe(started.childId)
  })

  it('drains one parent forest without disabling a sibling parent forest', async () => {
    const releaseTarget = Promise.withResolvers<undefined>()
    const releaseGrandchild = Promise.withResolvers<undefined>()
    const releaseSibling = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('target child'), gate: releaseTarget.promise },
      { chunks: textResponse('sibling child'), gate: releaseSibling.promise },
      { chunks: textResponse('target grandchild'), gate: releaseGrandchild.promise },
      { chunks: textResponse('sibling follow-up') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const siblingParent = await createTestAgent(ctx,
      brandString<SessionId>('sibling-parent'),
      { provider: 'mock', model: 'mock' },
    )
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const sibling = await ctx.subagents.startActivation({ ...startSpec(siblingParent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const targetChild = ctx.agents.get(target.childId)!
    const siblingChild = ctx.agents.get(sibling.childId)!
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(targetChild), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(3) })
    const cancellations: SessionId[] = []
    observeCancel(targetChild, () => { cancellations.push(targetChild.id) })
    const grandchildAgent = ctx.agents.get(grandchild.childId)!
    observeCancel(grandchildAgent, () => { cancellations.push(grandchildAgent.id) })

    const drained = ctx.subagents.drainDescendants([parent])
    const convergedDrain = ctx.subagents.drainDescendants([parent])

    // The scoped cutoff stops only the selected forest. The sibling child stays
    // resident and can accept later work while target cleanup is still blocked.
    expect(cancellations).toEqual([target.childId, grandchild.childId])
    expect(ctx.agents.get(target.childId)).toBe(targetChild)
    expect(ctx.agents.get(grandchild.childId)).toBeDefined()
    expect(ctx.agents.get(sibling.childId)).toBe(siblingChild)
    await expect(queuePrompt(ctx, sibling.childId, message('still live')))
      .resolves.toBeTypeOf('string')
    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toMatchObject({ code: 'DRAINING' })
    await expect(queuePrompt(ctx, target.childId, message('too late')))
      .rejects.toMatchObject({ code: 'DRAINING' })

    releaseTarget.resolve(undefined)
    releaseGrandchild.resolve(undefined)
    await Promise.all([drained, convergedDrain])
    expect(ctx.agents.get(target.childId)).toBeUndefined()
    expect(ctx.agents.get(grandchild.childId)).toBeUndefined()
    expect(ctx.agents.get(sibling.childId)).toBe(siblingChild)
    // The exact root remains closed until its host disposes it, even after all
    // current descendants are gone.
    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toMatchObject({ code: 'DRAINING' })

    releaseSibling.resolve(undefined)
    await waitNoActivation(ctx, sibling.childId)
  })

  it('does not drain a subagent tree when only an ordinary member closes', async () => {
    const { ctx, parent } = await setup(['hang', 'hang'])
    const creator = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const child = ctx.agents.get(creator.childId)!
    const leaf = await ctx.subagents.startActivation({ ...startSpec(child), delivery: 'caller' })
    const leafAgent = ctx.agents.get(leaf.childId)!
    await ctx.subagents.drainDescendants([child])
    expect(ctx.agents.get(leaf.childId)).toBe(leafAgent)
    await creator.dispose()
    expect(ctx.agents.get(creator.childId)).toBeUndefined()
    expect(ctx.agents.get(leaf.childId)).toBe(leafAgent)
    await ctx.subagents.drainDescendants([parent])
    expect(ctx.agents.get(leaf.childId)).toBeUndefined()
  })

  it('disposes one activation without releasing siblings or descendants', async () => {
    const releaseTarget = Promise.withResolvers<undefined>()
    const releaseSibling = Promise.withResolvers<undefined>()
    const releaseGrandchild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('target'), gate: releaseTarget.promise },
      { chunks: textResponse('sibling'), gate: releaseSibling.promise },
      { chunks: textResponse('grandchild'), gate: releaseGrandchild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const sibling = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const targetAgent = ctx.agents.get(target.childId)!
    const siblingAgent = ctx.agents.get(sibling.childId)!
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(targetAgent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(3) })
    const cancel = vi.spyOn(targetAgent, 'cancel')

    const drained = Promise.all([target.dispose(), target.dispose()])

    expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'parent' })
    expect(ctx.agents.get(sibling.childId)).toBe(siblingAgent)
    releaseTarget.resolve(undefined)
    await drained
    expect(ctx.agents.get(target.childId)).toBeUndefined()
    expect(ctx.agents.get(grandchild.childId)).toBeDefined()
    releaseGrandchild.resolve(undefined)
    await waitNoActivation(ctx, grandchild.childId)
    expect(ctx.agents.get(sibling.childId)).toBe(siblingAgent)
    releaseSibling.resolve(undefined)
    await waitNoActivation(ctx, sibling.childId)
  })

  it('reports activation disposal failures after releasing the child', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('target'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const target = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const activation = managerState(ctx).resident.get(target.childId)!
    const handle = requireLocalActivation(activation).handle
    const realDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      await realDispose()
      throw new Error('selected cleanup failed')
    }

    const drained = target.dispose()
    hold.resolve(undefined)

    await expect(drained).rejects.toMatchObject({ code: 'ACTIVATION_TEARDOWN_FAILED' })
    expect(ctx.agents.get(target.childId)).toBeUndefined()
  })

  it('drains the subagent tree after an intermediate creator leaves the registry', async () => {
    const releaseIntermediate = Promise.withResolvers<undefined>()
    const releaseDescendant = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('host task'), gate: releaseIntermediate.promise },
      { chunks: textResponse('continuable descendant'), gate: releaseDescendant.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    try {
      const handle = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
      const intermediate = ctx.agents.get(handle.childId)!
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      const descendant = await ctx.subagents.startActivation({ ...startSpec(intermediate), delivery: 'parent' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })

      const intermediateId = intermediate.id
      const disposingIntermediate = handle.dispose()
      releaseIntermediate.resolve(undefined)
      await disposingIntermediate
      expect(ctx.agents.get(intermediateId)).toBeUndefined()
      expect(ctx.agents.get(descendant.childId)).toBeDefined()
      const cancellations: SessionId[] = []
      const descendantAgent = ctx.agents.get(descendant.childId)!
      observeCancel(descendantAgent, () => { cancellations.push(descendantAgent.id) })

      const drained = ctx.subagents.drainDescendants([parent])

      expect(cancellations).toEqual([descendant.childId])
      releaseDescendant.resolve(undefined)
      await drained
      expect(ctx.agents.get(descendant.childId)).toBeUndefined()
    } finally {
      releaseIntermediate.resolve(undefined)
      releaseDescendant.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it.each(['drain', 'stop'] as const)('awaits and rolls back an admitted materialization below a scoped root (%s)', async (scope) => {
    const { ctx, parent } = await setup([])
    const agents = managerState(ctx).ownerCtx.agents
    const create = agents.create.bind(agents)
    const published = Promise.withResolvers<SessionId>()
    const releaseMaterialization = Promise.withResolvers<undefined>()
    const createSpy = vi.spyOn(agents, 'create').mockImplementation(async (options) => {
      const handle = await create(options)
      published.resolve(handle.agent.id)
      await releaseMaterialization.promise
      return handle
    })

    try {
      const starting = ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      const childId = await published.promise
      let drainResolved = false
      const scoped = scope === 'drain'
        ? ctx.subagents.drainDescendants([parent])
        : ctx.parallel('workspace/session-stop', { sessionIds: [parent.id] })
      const drained = scoped.then(() => {
        drainResolved = true
      })
      await Promise.resolve()
      expect(drainResolved).toBe(false)

      releaseMaterialization.resolve(undefined)
      // A stop leaves admission open; only a drain marks the tree root as closing.
      await expect(starting).rejects.toMatchObject(scope === 'drain' ? { code: 'DRAINING' } : { name: 'AbortError' })
      await drained
      expect(ctx.agents.get(childId)).toBeUndefined()
    } finally {
      createSpy.mockRestore()
    }
  })

  it('ignores a stale scoped root without disabling its live same-id Agent', async () => {
    const { ctx, parent } = await setup([textResponse('done')])
    const stale = { ...parent, id: parent.id } as Agent

    await ctx.subagents.drainDescendants([stale])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })

    await waitNoActivation(ctx, started.childId)
  })

  it('reports a scoped teardown failure after releasing the selected branch', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('target child'), gate: hold.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const activation = managerState(ctx).resident.get(started.childId)!
    const handle = requireLocalActivation(activation).handle
    const realDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      await realDispose()
      throw new Error('scoped child reap failed')
    }

    const drained = ctx.subagents.drainDescendants([parent])
    hold.resolve(undefined)

    await expect(drained).rejects.toMatchObject({ code: 'ACTIVATION_TEARDOWN_FAILED' })
    expect(ctx.agents.get(started.childId)).toBeUndefined()
  })

  it('rejects new materialization and delivery once draining begins', async () => {
    const { ctx, parent } = await setup([textResponse('done')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await drainManager(ctx)

    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toMatchObject({ code: 'DRAINING' })
    await expect(queuePrompt(ctx, started.childId, message('too late')))
      .rejects.toMatchObject({ code: 'DRAINING' })
  })

  it('rejects an initial prompt when drain starts after materialization', async () => {
    const { ctx, parent } = await setup([])
    const drains: Promise<void>[] = []
    const accepted: MessageId[] = []
    ctx.on('subagent/start', () => { drains.push(drainManager(ctx)) })
    ctx.on('agent/inbox/inserted', ({ message }) => { accepted.push(message.id) })

    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toMatchObject({ code: 'DRAINING' })
    await Promise.all(drains)

    expect(accepted).toEqual([])
    expect(ctx.agents.list()).toEqual([parent])
  })

  it('waits for a published materialization to finish rollback before drain resolves', async () => {
    const { ctx, parent } = await setup([])
    const order: string[] = []
    const drains: Promise<void>[] = []
    ctx.on('agent/created', ({ agent: child }) => {
      if (child === parent) return
      const draining = drainManager(ctx).then(() => { order.push('drain') })
      drains.push(draining)
    })
    ctx.on('agent/disposed', ({ agent: child }) => {
      if (child !== parent) order.push('disposed')
    })

    // `agent/created` runs after registry publication but before materialize()
    // receives the handle and installs the Activation.
    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toMatchObject({ code: 'DRAINING' })
    await Promise.all(drains)

    expect(order).toEqual(['disposed', 'drain'])
    expect(ctx.agents.list()).toEqual([parent])
  })

  it('admits a live follow-up before a later drain can begin disposal', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const order: string[] = []
    child.ctx.on('agent/inbox/inserted', ({ message }) => {
      if (message.content.some(block => block.type === 'text' && block.text === 'before drain')) {
        order.push('enqueue')
      }
    })
    observeCancel(child, () => { order.push('cancel') })

    const delivery = queuePrompt(ctx, started.childId, message('before drain'))
    // Let the child-lock operation reach the live admission cutoff. Admission
    // and inbox submission must then complete in one synchronous span.
    await Promise.resolve()
    const drained = drainManager(ctx)
    hold.resolve(undefined)

    await expect(delivery).resolves.toBeTypeOf('string')
    await drained
    expect(order).toEqual(['enqueue', 'cancel'])
  })

  it('has no automatic replay for an accepted but unlogged message', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('first'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    // Accepted into the inbox, but this queued turn never opens.
    await queuePrompt(ctx, started.childId, message('never logged'))

    const drained = drainManager(ctx)
    hold.resolve(undefined)
    await drained
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    // Only what actually reached the log is reconstructable.
    expect(hasUserText(loaded.events, 'never logged')).toBe(false)
  })
})

describe('continuable review regressions', () => {
  it('rechecks exact root liveness after cold-resume materialization', async () => {
    const { ctx } = await setup([textResponse('first')])
    const parentId = brandString<SessionId>('replaceable-parent')
    const originalParent = await ctx.agents.create({
      sessionId: parentId,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const started = await ctx.subagents.startActivation({ ...startSpec(originalParent.agent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const ownerAgents = managerState(ctx).ownerCtx.agents
    const originalResume = ownerAgents.resume.bind(ownerAgents)
    const resumed = Promise.withResolvers<undefined>()
    const releaseResume = Promise.withResolvers<undefined>()
    const resumeSpy = vi.spyOn(ownerAgents, 'resume').mockImplementation(async (options) => {
      const handle = await originalResume(options)
      resumed.resolve(undefined)
      await releaseResume.promise
      return handle
    })

    const delivery = queuePrompt(
      ctx,
      started.childId,
      message('must not cross parent replacement'),
    )
    await resumed.promise
    await originalParent.dispose()
    // The durable store still holds the parent, so a same-id replacement is a
    // resume of the persisted session — a distinct exact Agent identity.
    // Called through the unmocked bound original: the spy above must keep
    // gating only the child's in-flight cold resume.
    const replacement = await originalResume({
      resumeSessionId: parentId,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    releaseResume.resolve(undefined)

    await expect(delivery).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    resumeSpy.mockRestore()
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'must not cross parent replacement')).toBe(false)
    await replacement.dispose()
  })

  it('accepts a later delivery after Agent.followup throws', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const realFollowup = child.followup.bind(child)
    child.followup = () => {
      throw new Error('synthetic inbox failure')
    }

    await expect(queuePrompt(ctx, started.childId, message('throws')))
      .rejects.toThrow(/synthetic inbox failure/)

    child.followup = realFollowup
    const accepted = await queuePrompt(ctx, started.childId, message('accepted later'))
    expect(child.inbox.nextTurn.some(candidate => candidate.id === accepted)).toBe(true)
    const drained = drainManager(ctx)
    hold.resolve(undefined)
    await drained
  })

  it('reports the child\'s own terminal reason, not teardown success', async () => {
    // The child hits its token ceiling; teardown still succeeds.
    const { ctx, parent } = await setupWith(new MockAdapter([
      [{ type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: 'partial' },
        { type: 'block-end', index: 0, block: { type: 'text', text: 'partial' } },
        { type: 'finish', reason: { kind: 'max-tokens' } }],
    ]))
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    // Deriving this from disposal success would report the failure as completed.
    expect(ends[0]!.stopReason).toBe('max-tokens')
  })

  it.each(['turn/start', 'turn/end'] as const)('settles a local child whose first %s append fails', async (failedEvent) => {
    const { ctx, parent, adapter } = await setup([textResponse('child answer')])
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })
    ctx.on('subagent/start', ({ id }) => {
      const child = ctx.agents.get(id)!
      const append = child.session.append.bind(child.session)
      const spy = vi.spyOn(child.session, 'append')
      spy.mockImplementation(((type: string, ...rest: never[]) => {
        if (type === failedEvent) {
          spy.mockRestore()
          throw new Error(`first ${failedEvent} unavailable`)
        }
        return (append as (...args: never[]) => unknown)(type as never, ...rest)
      }) as never)
    })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    try {
      let settled = false
      const result = started.result.then((value) => { settled = true; return value })
      await vi.waitFor(() => { expect(settled).toBe(true) })
      await expect(result).resolves.toMatchObject({ stopReason: 'error' })
      expect(ends).toHaveLength(1)
      expect(ends[0]!.stopReason).toBe('error')
      expect(adapter.requests).toHaveLength(failedEvent === 'turn/start' ? 0 : 1)
      expect(ctx.agents.get(started.childId)).toBeUndefined()
    } finally {
      await started.dispose()
      await ctx.fiber.dispose()
    }
  })

  it.each(['turn/start', 'turn/end'] as const)('accepts recovery after a local %s append failure', async (failedEvent) => {
    const { ctx, parent } = await setup(failedEvent === 'turn/start'
      ? [textResponse('recovered')]
      : [textResponse('first answer'), textResponse('recovered')])
    let failed = false
    ctx.on('subagent/start', ({ id }) => {
      const child = ctx.agents.get(id)!
      const append = child.session.append.bind(child.session)
      const spy = vi.spyOn(child.session, 'append')
      spy.mockImplementation(((type: string, ...rest: never[]) => {
        if (type === failedEvent) {
          spy.mockRestore()
          failed = true
          throw new Error('transient local append failure')
        }
        return (append as (...args: never[]) => unknown)(type as never, ...rest)
      }) as never)
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (agent === parent || status !== 'idle' || !failed) return
      failed = false
      agent.cancel({ kind: 'hook', reason: 'replace failed task with its retry' })
      agent.followup(createUserMessage({ content: message('retry'), source: { kind: 'user' } }))
    })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    try {
      await expect(started.result).resolves.toMatchObject({
        stopReason: 'completed', output: [{ type: 'text', text: 'recovered' }],
      })
    } finally {
      await started.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('retains a local failure emitted during an earlier terminal notification', async () => {
    const { ctx, parent } = await setup([textResponse('child answer')])
    ctx.on('session/event', (session, event) => {
      if (session === parent.session || event.type !== 'turn/end') return
      const child = ctx.agents.get(session.id)!
      agentEvents(ctx, child).emit('agent/error', {
        turn: event.data.turn, step: 0, error: new Error('terminal observer failure'),
      })
    }, { prepend: true })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    try {
      await expect(started.result).resolves.toMatchObject({ stopReason: 'error' })
    } finally {
      await started.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('ignores another Agent failure delivered to a local activation observer', async () => {
    const { ctx, parent } = await setup([textResponse('child answer')])
    ctx.on('subagent/start', ({ id }) => {
      const child = ctx.agents.get(id)!
      child.ctx.emit('agent/error', { agent: parent, turn: 0, step: 0, error: new Error('unrelated failure') })
    })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    try {
      await expect(started.result).resolves.toMatchObject({ stopReason: 'completed' })
    } finally {
      await started.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('rejects a live delivery whose caller signal aborted before admission', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: releaseFirst.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const before = child.session.snapshotEvents().length

    const controller = new AbortController()
    controller.abort('caller gave up')
    await expect(queuePrompt(ctx, started.childId, message('cancelled'), controller.signal))
      .rejects.toThrow()

    // Nothing was enqueued, so no later turn can carry it.
    releaseFirst.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'cancelled')).toBe(false)
    expect(before).toBeGreaterThan(0)
  })

  it('reports this epoch\'s own output, captured while the child was still live', async () => {
    const { ctx, parent } = await setup([
      textResponse('first answer'), textResponse('first acknowledgement'),
      textResponse('second answer'), textResponse('second acknowledgement'),
    ])
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    // Handle disposal unregisters the child, so the edge's content must have
    // been captured before that — an after-the-fact lookup would find nothing.
    expect(ends[0]!.lastAssistantMessage).toEqual([{ type: 'text', text: 'first answer' }])
    await parent.whenIdle()

    // A cold resume is a new epoch: it must report its OWN answer, never the
    // previous epoch's, which the replayed transcript still contains.
    await queuePrompt(ctx, started.childId, message('again'))
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(ends).toHaveLength(2) })
    expect(ends[1]!.lastAssistantMessage).toEqual([{ type: 'text', text: 'second answer' }])
    await parent.whenIdle()
    const notices = settlementNotices(parent)
    expect(notices).toMatchObject([
      { stopReason: 'completed' },
      { stopReason: 'completed' },
    ])
    expect(notices[0]!.text).toContain('first answer')
    expect(notices[1]!.text).toContain('second answer')
  })

  it('keeps the epoch\'s earlier text past a final empty usage-only message', async () => {
    // A tool-only max-tokens step records an empty assistant/message for
    // usage. The terminal event retains the previous assistant content,
    // including its tool call but not the intervening tool result.
    const { ctx, parent } = await setup([
      toolCallResponse('t1', 'noop', {}, 'partial one'),
      [
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id: brandString<ToolCallId>('t2'), name: 'noop', argumentsDelta: '{}' },
        { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('t2'), name: 'noop', arguments: '{}' } },
        { type: 'usage', usage: { inputTokens: 20, outputTokens: 5 } },
        { type: 'finish', reason: { kind: 'max-tokens' } },
      ],
    ])
    ctx.tools.register(defineTool({
      name: 'noop',
      description: 'does nothing',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {} },
        render: () => [{ type: 'text', text: 'noop' }],
      },
      execute: () => Promise.resolve({}),
    }))
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    expect(ends[0]!.stopReason).toBe('max-tokens')
    expect(ends[0]!.lastAssistantMessage).toEqual([
      { type: 'text', text: 'partial one' },
      { type: 'tool-call', id: 't1', name: 'noop', arguments: '{}' },
    ])
  })

  it('reports a resumed epoch that opened no turn without the previous answer', async () => {
    const { ctx, parent } = await setup([textResponse('first answer')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })
    // Block the resumed prompt so this epoch produces nothing of its own.
    ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject === parent) return next()
      return { kind: 'reject' }
    })
    await queuePrompt(ctx, started.childId, message('again'))
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    // Reading the whole session would resurrect 'first answer' here. The
    // rejection discarded the claimed follow-up, so the epoch reads as refused.
    expect(ends[0]!.lastAssistantMessage).toBeUndefined()
    expect(ends[0]!.stopReason).toBe('refusal')
  })

  it('delivers a local result after handle cleanup and parent notifications', async () => {
    const turn = Promise.withResolvers<undefined>()
    const cleaning = Promise.withResolvers<undefined>()
    const cleanup = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: turn.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const followup = vi.spyOn(parent, 'followup')
    const steer = vi.spyOn(parent, 'steer')
    const ended = vi.fn()
    ctx.on('subagent/end', ended)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const activation = managerState(ctx).resident.get(started.childId)!
    const handle = requireLocalActivation(activation).handle
    const realDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      cleaning.resolve(undefined)
      await cleanup.promise
      await realDispose()
    }
    const observed = vi.fn()
    void started.result.then(observed, observed)
    const waiting = ctx.subagents.waitForTreeWork(parent)
    turn.resolve(undefined)
    try {
      await cleaning.promise
      expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 1, limit: 8 })
      expect(observed).not.toHaveBeenCalled()
      expect(ended).not.toHaveBeenCalled()
      expect(followup).not.toHaveBeenCalled()
      expect(steer).not.toHaveBeenCalled()
    } finally {
      cleanup.resolve(undefined)
      await started.dispose()
    }
    await expect(started.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(ctx.subagents.capacityOf(parent)).toEqual({ running: 0, limit: 8 })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(followup.mock.calls.length + steer.mock.calls.length).toBe(1)
    expect(managerState(ctx).resident.get(started.childId)).toBeUndefined()
    await expect(waiting).resolves.toBe(true)
  })

  it('reports handle-disposal failure on the terminal edge', async () => {
    const { ctx, parent } = await setup([textResponse('answer')])
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const activation = await vi.waitFor(() => {
      const found = managerState(ctx).resident.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    const handle = requireLocalActivation(activation).handle
    const realDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      await realDispose()
      throw new Error('scoped cleanup failed')
    }

    await expect(drainManager(ctx)).rejects.toThrow()
    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    // Emitting before disposal would have reported this failed epoch as success.
    expect(ends[0]!.stopReason).toBe('error')
  })

  it('reports a pre-disposal teardown failure on the terminal edge', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', info => void ends.push(info))

    await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const capture = vi.spyOn(activationResults, 'captureLocalResult').mockImplementationOnce(() => { throw new Error('capture failed') })

    try {
      const drained = drainManager(ctx)
      hold.resolve(undefined)
      await expect(drained).rejects.toMatchObject({ code: 'ACTIVATION_TEARDOWN_FAILED' })
      await vi.waitFor(() => { expect(ends).toHaveLength(1) })
      expect(ends[0]!.stopReason).toBe('error')
    } finally {
      capture.mockRestore()
      hold.resolve(undefined)
    }
  })

  it('releases a naturally settled Activation when terminal capture fails', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', info => void ends.push(info))

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = ctx.agents.get(started.childId)!
    const flushing = Promise.withResolvers<undefined>()
    const releaseFlush = Promise.withResolvers<undefined>()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const flushSpy = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session === child.session) {
        flushing.resolve(undefined)
        await releaseFlush.promise
      }
      return flush(session)
    })
    const failure = new Error('capture failed')
    const result = started.result.catch((error: unknown) => error)
    const resultObserved = vi.spyOn(started.result, 'catch')
    const capture = vi.spyOn(activationResults, 'captureLocalResult').mockImplementationOnce(() => {
      throw failure
    })
    let waiting: Promise<boolean> | undefined

    try {
      hold.resolve(undefined)
      await flushing.promise
      waiting = ctx.subagents.waitForTreeWork(parent)
      await vi.waitFor(() => { expect(resultObserved).toHaveBeenCalled() })
      releaseFlush.resolve(undefined)
      await expect(waiting).resolves.toBe(true)
      await expect(result).resolves.toBe(failure)
      await waitNoActivation(ctx, started.childId)
      await vi.waitFor(() => { expect(ends).toHaveLength(1) })
      expect(ends[0]!.stopReason).toBe('error')
    } finally {
      capture.mockRestore()
      hold.resolve(undefined)
      releaseFlush.resolve(undefined)
      await waiting
      await started.result.catch(() => undefined)
      resultObserved.mockRestore()
      flushSpy.mockRestore()
    }
  })

  it('preserves independent pre-disposal and handle-disposal failures', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const activation = managerState(ctx).resident.get(started.childId)!
    const handle = requireLocalActivation(activation).handle
    const realDispose = handle.dispose.bind(handle)
    const capture = vi.spyOn(activationResults, 'captureLocalResult').mockImplementationOnce(() => { throw new Error('capture failed') })
    handle.dispose = async () => {
      await realDispose()
      throw new Error('scoped cleanup failed')
    }

    try {
      const drained = drainManager(ctx)
      hold.resolve(undefined)
      const failure = await drained.catch((error: unknown) => error)

      expect(failure).toMatchObject({ code: 'ACTIVATION_TEARDOWN_FAILED' })
      expect(String(failure)).toContain('capture failed')
      expect(String(failure)).toContain('scoped cleanup failed')
      expect(ctx.agents.get(started.childId)).toBeUndefined()
    } finally {
      capture.mockRestore()
      hold.resolve(undefined)
    }
  })

  it('cancels a running turn before the best-effort final flush', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('slow'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const order: string[] = []
    ctx.on('session/flush', (session) => {
      if (session.header.parentSession !== undefined) order.push('flush')
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    observeCancel(child, () => { order.push('cancel') })

    const drained = drainManager(ctx)
    hold.resolve(undefined)
    await drained

    // Flushing a still-running turn cannot cover the events cancellation adds.
    expect(order.indexOf('cancel')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('cancel')).toBeLessThan(order.lastIndexOf('flush'))
  })

  it('releases an accepted message that is discarded instead of run', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    // Queue a turn, then cancel so it is discarded rather than dequeued. The
    // Activation must still reach settlement instead of waiting on that id.
    await queuePrompt(ctx, started.childId, message('discarded'))

    const drained = drainManager(ctx)
    hold.resolve(undefined)
    await drained

    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'discarded')).toBe(false)
  })

  it('settles after removing the last message from an idle parked Inbox', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: release.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const messageId = await queuePrompt(ctx, started.childId, message('queued'))
    ctx.subagents.interrupt(started.childId, { kind: 'user' })
    release.resolve(undefined)
    await child.whenIdle()
    await passSettlementCheck(ctx, started.childId)
    expect(child.inbox.remove(messageId)).toBe(true)
    await waitNoActivation(ctx, started.childId)
  })

  it('shares disposal when explicit close overtakes a queued idle settlement', async () => {
    const turn = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: turn.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const activation = managerState(ctx).resident.get(started.childId)!
    const child = ctx.agents.get(started.childId)!
    const handle = requireLocalActivation(activation).handle
    const disposed = vi.spyOn(handle, 'dispose')
    const ended = vi.fn()
    ctx.on('subagent/end', ended)
    const lock = await holdChildLock(ctx, started.childId)
    try {
      turn.resolve(undefined)
      await child.whenIdle()
      await started.dispose()
    } finally {
      lock.release()
      await lock.held
    }
    await passSettlementCheck(ctx, started.childId)
    await expect(started.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(disposed).toHaveBeenCalledTimes(1)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(managerState(ctx).resident.get(started.childId)).toBeUndefined()
  })

  it('keeps a maintenance task that claimed the idle phase after whenIdle resolved', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: release.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    // Held while the child still runs, so the watcher observes idle and then
    // waits here with its settlement decision already outstanding.
    const lock = await holdChildLock(ctx, started.childId)
    release.resolve(undefined)
    await child.whenIdle()
    const finishMaintenance = Promise.withResolvers<undefined>()
    let maintenanceSignal: AbortSignal | undefined
    const maintenance = child.runMaintenance(async (signal) => {
      maintenanceSignal = signal
      await finishMaintenance.promise
    })
    lock.release()
    await lock.held
    await passSettlementCheck(ctx, started.childId)
    expect(maintenanceSignal?.aborted).toBe(false)
    expect(ctx.agents.get(started.childId) !== undefined).toBe(true)
    finishMaintenance.resolve(undefined)
    await maintenance
    await waitNoActivation(ctx, started.childId)
  })

  it('settles when maintenance finishes after losing the idle phase', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: release.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const lock = await holdChildLock(ctx, started.childId)
    release.resolve(undefined)
    await child.whenIdle()
    const finishMaintenance = Promise.withResolvers<undefined>()
    const maintenance = child.runMaintenance(async () => { await finishMaintenance.promise })
    lock.release()
    // Let the queued settlement check observe maintenance, then finish it
    // before that check's caller receives the false result.
    queueMicrotask(() => {
      queueMicrotask(() => { finishMaintenance.resolve(undefined) })
    })
    await lock.held
    await maintenance
    await waitNoActivation(ctx, started.childId)
  })

  it.each([
    { label: 'plugin', source: { kind: 'tool-jobs' as const } },
    { label: 'non-plugin', source: { kind: 'team-message', teamId: 't-1' } as never },
  ])('keeps an idle child resident while its Inbox holds $label injected context', async ({ source }) => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: release.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const lock = await holdChildLock(ctx, started.childId)
    release.resolve(undefined)
    await child.whenIdle()
    const context = createUserMessage({ content: message('parked context'), source })
    child.inject(context)
    expect(child.inbox.nextStep).toHaveLength(1)
    lock.release()
    await lock.held
    await passSettlementCheck(ctx, started.childId)
    expect(ctx.agents.get(started.childId) !== undefined).toBe(true)
    expect(child.inbox.remove(context.id)).toBe(true)
    await waitNoActivation(ctx, started.childId)
  })

  it('keeps an idle child resident while plugin-sourced steering stays unclaimed', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: release.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    // A cordis-host-runner failure report: `steer()` from a plugin still wakes
    // a handle, so residency must survive until that turn claims the message.
    const steered = createUserMessage({
      content: message('Cordis Host handler failed'),
      source: { kind: 'cordis-host-runner' },
    })
    child.steer(steered)
    ctx.subagents.interrupt(started.childId, { kind: 'user' })
    release.resolve(undefined)
    await child.whenIdle()
    await passSettlementCheck(ctx, started.childId)
    expect(ctx.agents.get(started.childId) !== undefined).toBe(true)
    expect(child.inbox.remove(steered.id)).toBe(true)
    await waitNoActivation(ctx, started.childId)
  })

  it('keeps an idle child resident while an interrupted turn leaves human steering parked', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: release.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    await humanPrompt(ctx, started.childId, 'steered', 'steer')
    ctx.subagents.interrupt(started.childId, { kind: 'user' })
    release.resolve(undefined)
    await child.whenIdle()
    const parked = child.inbox.nextStep[0]!
    await passSettlementCheck(ctx, started.childId)
    expect(ctx.agents.get(started.childId) !== undefined).toBe(true)
    expect(child.inbox.remove(parked.id)).toBe(true)
    await waitNoActivation(ctx, started.childId)
  })

  it('settles after a delivery discarded inside its own admission window', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: releaseFirst.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!

    // Cancel from the synchronous enqueue observer, before `queuePrompt()`
    // returns from Agent.followup().
    const off = child.ctx.on('agent/inbox/inserted', ({ message }) => {
      if (message.content.some(block => block.type === 'text' && block.text === 'doomed')) {
        child.cancel({ kind: 'user' })
      }
    })
    await queuePrompt(ctx, started.childId, message('doomed'))
    off()

    releaseFirst.resolve(undefined)
    // The discarded delivery leaves no phantom activity that pins residency.
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'doomed')).toBe(false)
  })

  it('settles after a later delivery discards older queued work', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: releaseFirst.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!

    await queuePrompt(ctx, started.childId, message('queued'))
    const off = child.ctx.on('agent/inbox/inserted', ({ message }) => {
      if (message.content.some(block => block.type === 'text' && block.text === 'doomed')) {
        child.cancel({ kind: 'user' })
      }
    })
    await queuePrompt(ctx, started.childId, message('doomed'))
    off()

    releaseFirst.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'queued')).toBe(false)
    expect(hasUserText(loaded.events, 'doomed')).toBe(false)
  })

  it('reports a prompt a pre-step rejection discarded as refusal', async () => {
    const { ctx, parent } = await setup([])
    parkParent(ctx, parent)
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })
    // A UserPromptSubmit deny or a policy plugin: the child claims its prompt,
    // the rejection discards it, and no step ever runs.
    ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject === parent) return next()
      return { kind: 'reject' }
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    // The parent would otherwise believe a vetoed delivery was done and never
    // resend it — the one failure the settlement promise says cannot happen.
    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    expect(ends[0]!.stopReason).toBe('refusal')
  })

  it('retains the Activation while an accepted message is still in the inbox', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first'), gate: releaseFirst.promise },
      { chunks: textResponse('second') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const registeredAtEnqueue: boolean[] = []
    // A synchronous inbox observer runs before the admitting microtask, the
    // exact window where `Agent.status` is still idle.
    ctx.on('agent/inbox/inserted', ({ agent }) => {
      if (agent.session.header.parentSession !== undefined) {
        registeredAtEnqueue.push(ctx.agents.get(agent.id) === agent)
      }
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)
    await queuePrompt(ctx, started.childId, message('queued'))

    expect(registeredAtEnqueue.length).toBeGreaterThan(0)
    expect(registeredAtEnqueue).not.toContain(false)
    expect(ctx.agents.get(started.childId)).toBe(child)
    releaseFirst.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    // Two child turns; the third request is the parent's own turn on the
    // settlement notice.
    expect(adapter.requests.filter(request => request.sessionId === started.childId)).toHaveLength(2)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'queued')).toBe(true)
  })
})

/** Every settlement notice this agent received, in order, as flat text. */
function settlementNotices(agent: Agent) {
  const logged = agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data] : [])
  return [...logged, ...agent.inbox.nextStep, ...agent.inbox.nextTurn].flatMap((message) => {
    if (message.source.kind !== 'subagent-settled') return []
    return [{
      sender: message.source.senderSessionId,
      summary: message.source.summary,
      stopReason: message.source.stopReason,
      text: message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'),
    }]
  })
}

describe('continuable adjacent-Agent delivery', () => {
  it('rejects a stale sender before resolving either adjacent target', async () => {
    const { ctx, parent } = await setup([])
    const stale = { ...parent, id: parent.id } as Agent

    await expect(ctx.subagents.sendMessage(stale, brandString<SessionId>('target'), message('stale'), {
      signal: testSignal,
    })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('explains that a host-owned child Session is not a resident continuable child', async () => {
    const { ctx, parent } = await setup([])
    const childId = brandString<SessionId>('host-owned-child')
    const handle = await ctx.agents.create({
      sessionId: childId,
      meta: { parentSession: parent.id, origin: 'subagent' },
      agentOptions: { provider: 'mock', model: 'mock' },
    })

    await expect(ctx.subagents.sendMessage(handle.agent, parent.id, message('cannot report'), {
      signal: testSignal,
    })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'agent has no active runtime owner',
    })

    await handle.dispose()
  })

  it('steers an idle direct parent and preserves sender attribution', async () => {
    const releaseChild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child answer'), gate: releaseChild.promise },
      { chunks: textResponse('parent report ack') },
      { chunks: textResponse('parent settlement ack') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => {
      expect(adapter.requests.filter(request => request.sessionId === started.childId)).toHaveLength(1)
    })
    const child = ctx.agents.get(started.childId)
    expect(child).toBeDefined()

    const messageId = await ctx.subagents.sendMessage(child!, parent.id, message('an explicit message'), {
      signal: testSignal,
    })

    await vi.waitFor(() => {
      expect(adapter.requests.filter(request => request.sessionId === parent.id)).toHaveLength(1)
    })
    const delivered = parent.session.snapshotEvents().flatMap(event => event.type === 'user/message'
      && event.data.source.kind === 'agent-message' ? [event.data] : [])[0]
    expect(delivered?.id).toBe(messageId)
    expect(delivered?.source).toMatchObject({
      kind: 'agent-message',
      form: 'relay',
      senderSessionId: started.childId,
    })
    expect(delivered?.content).toEqual([
      { type: 'text', text: `Agent ${started.name} sent a message: ` },
      { type: 'text', text: 'an explicit message' },
    ])

    releaseChild.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => {
      expect(adapter.requests.filter(request => request.sessionId === parent.id)).toHaveLength(2)
    })
  })

  it.each(['absent', 'replaced'] as const)('rejects delivery when the subagent tree root is %s', async (state) => {
    const releaseChild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child answer'), gate: releaseChild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    const get = ctx.agents.get.bind(ctx.agents)
    const getSpy = vi.spyOn(ctx.agents, 'get').mockImplementation(id => (
      id === parent.id ? state === 'absent' ? undefined : { ...parent } : get(id)
    ))

    await expect(ctx.subagents.sendMessage(child, parent.id, message('cannot arrive'), {
      signal: testSignal,
    })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })

    getSpy.mockRestore()
    releaseChild.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })

  it('propagates the subagent tree root inbox rejection', async () => {
    const releaseChild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child answer'), gate: releaseChild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    const rejection = new Error('parent closed admission')
    vi.spyOn(parent, 'steer').mockImplementation(() => { throw rejection })

    await expect(ctx.subagents.sendMessage(child, parent.id, message('cannot arrive'), {
      signal: testSignal,
    })).rejects.toBe(rejection)

    releaseChild.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })
})

describe('continuable settlement delivery', () => {
  it.each(['parent', 'root', 'sibling'] as const)('omits closing text only after messaging the direct parent: %s', async (target) => {
    const releaseCreator = Promise.withResolvers<undefined>()
    const releaseLeaf = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('creator done'), gate: releaseCreator.promise },
      { chunks: textResponse('leaf answer'), gate: releaseLeaf.promise },
      { chunks: textResponse('sibling done'), gate: releaseCreator.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    parkParent(ctx, parent)
    try {
      const creator = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      const creatorAgent = ctx.agents.get(creator.childId)!
      const leaf = await ctx.subagents.startActivation({ ...startSpec(creatorAgent), delivery: 'parent' })
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
      const leafAgent = ctx.agents.get(leaf.childId)!
      const targetId = target === 'parent' ? creator.childId : target === 'root' ? parent.id
        : (await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })).childId
      await ctx.subagents.sendMessage(leafAgent, targetId, message('a finding'), { signal: testSignal })
      releaseLeaf.resolve(undefined)
      await leaf.result
      const notice = settlementNotices(creatorAgent).find(item => item.sender === leaf.childId)!
      expect(notice.text).toBe(
        `Background subagent ${leaf.name} finished and will do no further work unless you send it more.\n`
        + (target === 'parent'
          ? 'It sent you a message just before finishing, so its closing message is omitted.'
          : 'Its closing message:\nleaf answer'),
      )
    } finally {
      releaseCreator.resolve(undefined)
      releaseLeaf.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('includes the child answer when messaging is available', async () => {
    const { ctx, parent } = await setup([textResponse('the answer'), textResponse('parent ack')])
    await ctx.use(SubagentControl)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    const notice = settlementNotices(parent)[0]!
    expect(notice.sender).toBe(started.childId)
    expect(notice.text).toBe(
      `Background subagent ${started.name} finished and will do no further work unless you send it more.\nIts closing message:\nthe answer`,
    )
    // The collapsed row states the outcome without the child's content.
    expect(notice.summary).toBe(
      `Background subagent ${started.name} finished and will do no further work unless you send it more.`,
    )
  })

  it('delivers settlement even when the child already sent a message', async () => {
    const { ctx, parent } = await setup([textResponse('the answer'), textResponse('parent ack')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const live = ctx.agents.get(started.childId)
      expect(live).toBeDefined()
      return live!
    })
    await ctx.subagents.sendMessage(child, parent.id, message('an explicit message'), {
      signal: testSignal,
    })
    await waitNoActivation(ctx, started.childId)

    // The contract is unconditional precisely so the parent-side tool
    // description can promise it; only the closing text, which restates the
    // message, is left out.
    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} finished and will do no further work unless you send it more.\n`
      + 'It sent you a message just before finishing, so its closing message is omitted.',
    )
  })

  it('reports the closing message again when the child received input after its message', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('interim'), gate: release.promise },
      { chunks: textResponse('parent ack') },
      { chunks: textResponse('the answer') },
      { chunks: textResponse('parent ack') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const live = ctx.agents.get(started.childId)
      expect(live).toBeDefined()
      expect(adapter.requests).toHaveLength(1)
      return live!
    })
    await ctx.subagents.sendMessage(child, parent.id, message('an interim finding'), { signal: testSignal })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    await parent.whenIdle()
    await ctx.subagents.sendMessage(parent, started.childId, message('now finish'), { signal: testSignal })
    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} finished and will do no further work unless you send it more.\nIts closing message:\nthe answer`,
    )
  })

  it('reports the closing message when the child ran a tool after its message, even past a short-circuiting tool policy', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: toolCallResponse('t1', 'noop', {}), gate: release.promise },
      { chunks: textResponse('parent ack') },
      { chunks: textResponse('the answer') },
      { chunks: textResponse('parent ack') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    ctx.tools.register(defineTool({
      name: 'noop',
      description: 'does nothing',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {} },
        render: () => [{ type: 'text', text: 'noop' }],
      },
      execute: () => Promise.resolve({}),
    }))
    // A policy that allows the call without delegating hides it from later pre-execute listeners.
    ctx.on('tools/pre-execute', (exec, next) => exec.name === 'noop' ? Promise.resolve({ kind: 'allow' as const }) : next(), { prepend: true })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const live = ctx.agents.get(started.childId)
      expect(live).toBeDefined()
      expect(adapter.requests).toHaveLength(1)
      return live!
    })
    await ctx.subagents.sendMessage(child, parent.id, message('an interim finding'), { signal: testSignal })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} finished and will do no further work unless you send it more.\nIts closing message:\nthe answer`,
    )
  })

  it.each([
    ['reports', 'another call follows the message in its step', ['send_message', 'noop'], 'Its closing message:\nthe answer'],
    ['omits', 'the message is the last call of its step', ['noop', 'send_message'], 'It sent you a message just before finishing, so its closing message is omitted.'],
  ] as const)('%s the closing message when %s', async (_verb, _case, order, ending) => {
    let childTurns = 0
    const respond = (options: GenerateOptions): StreamChunk[] => {
      const history = JSON.stringify(options.messages)
      if (!history.includes('You are a subagent delegated by agent')) return textResponse('parent ack')
      childTurns += 1
      if (childTurns > 1) return textResponse('the answer')
      const parentId = /You are a subagent delegated by agent \\"([^\\]+)\\"/.exec(history)![1]!
      const calls = order.map(name => name === 'noop'
        ? { id: brandString<ToolCallId>('n1'), name, arguments: '{}' }
        : { id: brandString<ToolCallId>('s1'), name, arguments: JSON.stringify({ agent: parentId, message: 'interim' }) })
      return [
        ...calls.flatMap((call, index): StreamChunk[] => [
          { type: 'block-start', index, blockType: 'tool-call' },
          { type: 'tool-call-delta', index, id: call.id, name: call.name, argumentsDelta: call.arguments },
          { type: 'block-end', index, block: { type: 'tool-call', ...call } },
        ]),
        { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ]
    }
    const { ctx, parent } = await setup(Array.from({ length: 6 }, () => respond))
    await ctx.use(SubagentControl)
    ctx.tools.register(defineTool({
      name: 'noop',
      description: 'does nothing',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {} },
        render: () => [{ type: 'text', text: 'noop' }],
      },
      execute: () => Promise.resolve({}),
    }))
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} finished and will do no further work unless you send it more.\n${ending}`,
    )
  })

  it('delivers the terminal reason when the child never had a chance to report', async () => {
    const { ctx, parent } = await setup([maxTokensResponse('half an ans'), textResponse('parent ack')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} ran out of room before it finished.\nIts closing message:\nhalf an ans`,
    )
  })

  it('tells the parent which failure ended the child turn', async () => {
    const rateLimited: StreamChunk[] = [{
      type: 'finish',
      reason: { kind: 'error', failure: { message: 'raw provider body', code: 'RATE_LIMIT', status: 429 } },
    }]
    const { ctx, parent } = await setup([rateLimited, textResponse('parent ack')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    await expect(started.result).resolves.toEqual({
      output: [], stopReason: 'error', diagnostic: 'Subagent failure (code: RATE_LIMIT; HTTP status: 429)',
    })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} failed before it finished.\nIt left no closing message.\n`
      + 'Subagent failure (code: RATE_LIMIT; HTTP status: 429)',
    )
  })

  it('tells the parent a policy-rejected delivery was declined, not finished', async () => {
    const { ctx, parent } = await setup([textResponse('parent ack')])
    // A pre-step rejection on the child — a UserPromptSubmit deny, a policy
    // plugin — discards the claimed prompt without running it.
    ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject === parent) return next()
      return { kind: 'reject' }
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} declined the task.\nIt left no closing message.`,
    )
  })

  it('keeps input from a failed pre-step parked until the caller clears it', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('the answer'), gate: releaseFirst.promise },
      { chunks: textResponse('parent ack') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    // The shipped durability checkpoint (`dsh-session-checkpoint-policy`) is
    // fail-closed at the step boundary, so a rejected write ends the turn after
    // it claimed its messages and before it entered a step.
    ctx.on('agent/pre-step', async ({ agent: subject, turn }, next) => {
      if (subject.session.header.parentSession === undefined || turn < 2) return next()
      throw new Error('ENOSPC: no space left on device')
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await queuePrompt(ctx, started.childId, message('second task'))
    const liveChild = ctx.agents.get(started.childId)!
    releaseFirst.resolve(undefined)
    await liveChild.whenIdle()
    await passSettlementCheck(ctx, started.childId)
    const [queued] = liveChild.inbox.nextTurn
    expect(queued?.content).toEqual(message('second task'))
    expect(ctx.agents.get(started.childId)).toBe(liveChild)
    expect(settlementNotices(parent)).toHaveLength(0)
    expect(liveChild.inbox.remove(queued!.id)).toBe(true)
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    const child = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(child.events, 'second task')).toBe(false)
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} failed before it finished.\nIts closing message:\nthe answer\n`
      + 'Subagent failure (code: UNKNOWN)',
    )
  })

  it('reports accepted work cut short before its first step as stopped', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const releaseCheckpoint = Promise.withResolvers<undefined>()
    const atCheckpoint = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('the answer'), gate: releaseFirst.promise }])
    const { ctx, parent } = await setupWith(adapter)
    // A step-boundary participant — the shipped durability checkpoint, a hook,
    // prompt assembly — holding the child's second turn open before its first
    // step, which is where teardown cancellation then catches it.
    ctx.on('agent/pre-step', async ({ agent: subject, turn }, next) => {
      if (subject.session.header.parentSession === undefined || turn < 2) return next()
      atCheckpoint.resolve(undefined)
      await releaseCheckpoint.promise
      return next()
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    // Queued while turn 1 still runs, so turn 2 opens and claims it without a
    // second model call: the Activation is mid-turn when the drain cancels it.
    await queuePrompt(ctx, started.childId, message('second task'))
    releaseFirst.resolve(undefined)
    await atCheckpoint.promise
    const drained = drainManager(ctx)
    releaseCheckpoint.resolve(undefined)
    await drained

    // Turn 2 leaves a balanced no-step `aborted` end, so the log alone would
    // answer with turn 1's clean completion and tell the parent its still-unrun
    // task had finished.
    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} was stopped before it finished.\nIts closing message:\nthe answer`,
    )
  })

  it('reports a child stopped before it ever reached the model as stopped', async () => {
    const releaseCheckpoint = Promise.withResolvers<undefined>()
    const atCheckpoint = Promise.withResolvers<undefined>()
    const { ctx, parent } = await setupWith(new GatedAdapter([]))
    ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject.session.header.parentSession === undefined) return next()
      atCheckpoint.resolve(undefined)
      await releaseCheckpoint.promise
      return next()
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await atCheckpoint.promise
    const drained = drainManager(ctx)
    releaseCheckpoint.resolve(undefined)
    await drained

    // This epoch closed no stepped turn at all, which on its own reads as "had
    // nothing to report"; only the interruption distinguishes it from a child
    // that genuinely finished with no output.
    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} was stopped before it finished.\nIt left no closing message.`,
    )
  })

  it('tells the parent that the user stopped the child', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('working'), gate: release.promise },
      { chunks: textResponse('parent ack') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })

    ctx.subagents.interrupt(started.childId, { kind: 'user' })
    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} was stopped before it finished.\nIt left no closing message.\n`
      + 'The user stopped this subagent.',
    )
  })

  it('keeps an ancestor-stopped child resident while its first input is queued', async () => {
    const atCheckpoint = Promise.withResolvers<undefined>()
    const releaseCheckpoint = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('parent ack') }])
    const { ctx, parent } = await setupWith(adapter)
    ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject.session.header.parentSession === undefined) return next()
      atCheckpoint.resolve(undefined)
      await releaseCheckpoint.promise
      return next()
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await atCheckpoint.promise
    // The shipped interrupt path: nothing about it runs inside this manager, so
    // no pre-cancel sample could see it — the child's own log has to say so.
    ctx.subagents.interrupt(started.childId, { kind: 'ancestor', agent: parent })
    const child = ctx.agents.get(started.childId)!
    releaseCheckpoint.resolve(undefined)
    await child.whenIdle()
    await passSettlementCheck(ctx, started.childId)
    expect(child.inbox.nextTurn).toHaveLength(1)
    expect(ctx.agents.get(started.childId)).toBe(child)
    expect(settlementNotices(parent)).toHaveLength(0)
    child.inbox.clear()
    await waitNoActivation(ctx, started.childId)

    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} was stopped before it finished.\nIt left no closing message.`,
    )
  })

  it('reports accepted work cancelled before any turn could open as stopped', async () => {
    const releaseChild = Promise.withResolvers<undefined>()
    const releaseMaintenance = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('the answer'), gate: releaseChild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const live = ctx.agents.get(started.childId)
      expect(live).toBeDefined()
      return live!
    })
    const lock = await holdChildLock(ctx, child.id)
    releaseChild.resolve(undefined)
    await child.whenIdle()

    // Context maintenance folds into `idle` and defers waking work, so this
    // delivery is accepted with no turn to claim it.
    const maintaining = child.runMaintenance(async () => { await releaseMaintenance.promise })
    lock.release()
    await lock.held
    await queuePrompt(ctx, started.childId, message('never runs'))
    const drained = drainManager(ctx)
    releaseMaintenance.resolve(undefined)
    await maintaining
    await drained

    // Turn 1 closed cleanly and no later turn opened, so the cancelled queue is
    // the only record that this epoch was cut short.
    expect(hasUserText(child.session.snapshotEvents(), 'never runs')).toBe(false)
    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} was stopped before it finished.\nIts closing message:\nthe answer`,
    )
  })

  it('delivers the captured answer when local handle cleanup fails', async () => {
    const { ctx, parent } = await setup([textResponse('the answer'), textResponse('parent ack')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const activation = await vi.waitFor(() => {
      const live = managerState(ctx).resident.get(started.childId)
      expect(live).toBeDefined()
      return live!
    })
    const handle = requireLocalActivation(activation).handle
    const dispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      await dispose()
      throw new Error('scope unwind failed')
    }

    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(1) })
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} finished and will do no further work unless you send it more.\nIts closing message:\nthe answer`,
    )
    await expect(started.result).resolves.toMatchObject({ stopReason: 'completed' })
    await expect(started.dispose()).rejects.toThrow('scope unwind failed')
  })

  it('gives an idle parent one ordinary turn on the notice', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('the answer'), textResponse('parent ack')])
    const turnStarts: number[] = []
    ctx.on('session/event', (session, event) => {
      if (session.id === parent.id && event.type === 'turn/start') turnStarts.push(event.data.turn)
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => {
      expect(adapter.requests.filter(request => request.sessionId === parent.id)).toHaveLength(1)
    })
    expect(turnStarts).toEqual([1])
  })

  it('batches simultaneous notices into one step of a busy parent', async () => {
    const releaseChildren = Promise.withResolvers<undefined>()
    const releaseParent = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('parent works'), gate: releaseParent.promise },
      { chunks: textResponse('first child'), gate: releaseChildren.promise },
      { chunks: textResponse('second child'), gate: releaseChildren.promise },
      { chunks: textResponse('parent reacts') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    // Open a parent turn first, so both notices arrive while it is running.
    parent.followup(createUserMessage({ content: message('start working'), source: { kind: 'user' } }))
    await vi.waitFor(() => { expect(parent.status).toBe('running') })

    const first = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const second = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    releaseChildren.resolve(undefined)
    await waitNoActivation(ctx, first.childId)
    await waitNoActivation(ctx, second.childId)

    // Both notices are waiting for the same step boundary, not two turns.
    expect(parent.inbox.nextStep).toHaveLength(2)
    expect(parent.inbox.nextTurn).toHaveLength(0)
    const turnStarts: number[] = []
    ctx.on('session/event', (session, event) => {
      if (session.id === parent.id && event.type === 'turn/start') turnStarts.push(event.data.turn)
    })
    releaseParent.resolve(undefined)
    await vi.waitFor(() => { expect(settlementNotices(parent)).toHaveLength(2) })
    expect(turnStarts).toEqual([])
    // Both children released together, so which settles first is not ordered.
    expect(new Set(settlementNotices(parent).map(entry => entry.sender)))
      .toEqual(new Set([first.childId, second.childId]))
  })





  it('does not wake a parent whose own teardown already began', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('interrupted'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeDefined() })

    const drained = drainManager(ctx)
    hold.resolve(undefined)
    await drained

    // Delivered and durably logged, but no turn: waking a parent the host is
    // about to dispose spends a model request nothing reads. What happens to the
    // message when that parent is disposed next is pinned by the test below.
    expect(settlementNotices(parent)).toHaveLength(1)
    expect(settlementNotices(parent)[0]!.text).toBe(
      `Background subagent ${started.name} was stopped before it finished.\nIt left no closing message.`,
    )
    expect(parent.session.snapshotEvents().some(event => event.type === 'agent/inbox/spliced')).toBe(true)
    expect(parent.session.snapshotEvents().some(event => event.type === 'turn/start')).toBe(false)
    expect(parent.status).toBe('idle')
  })

  it('does not wake a parent below a scoped teardown root', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('interrupted'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeDefined() })

    const drained = ctx.subagents.drainDescendants([parent])
    hold.resolve(undefined)
    await drained

    expect(settlementNotices(parent)).toHaveLength(1)
    expect(parent.session.snapshotEvents().some(event => event.type === 'turn/start')).toBe(false)
  })

  it('records but cannot deliver a teardown notice once the parent is disposed too', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('interrupted'), gate: hold.promise }])
    const { ctx } = await setupWith(adapter)
    const parentId = brandString<SessionId>('closing-parent')
    const host = await ctx.agents.create({
      sessionId: parentId,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const started = await ctx.subagents.startActivation({ ...startSpec(host.agent), delivery: 'parent' })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeDefined() })

    const drained = ctx.subagents.drainDescendants([host.agent])
    hold.resolve(undefined)
    await drained
    expect(settlementNotices(host.agent)).toHaveLength(1)

    // Disposal is a `keepInbox: false` cancel, so it durably cancels the notice
    // it never claimed. Teardown delivery therefore reaches a parent that is
    // still resident — a resumed one reads the log, not a pending message — and
    // no wording anywhere may promise otherwise.
    await host.dispose()
    const resumed = await ctx.agents.resume({
      resumeSessionId: parentId,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(settlementNotices(resumed.agent)).toEqual([])
    await resumed.dispose()
    // The account is still in the durable log: delivered, then cancelled unread.
    const persisted = await loadStoredSession(ctx.sessionPersistence, parentId)
    expect(persisted.events.flatMap(event => event.type === 'agent/inbox/spliced'
      ? [{ inserted: event.data.inserted.length, removed: event.data.removedCount ?? 0 }]
      : [])).toEqual([{ inserted: 1, removed: 0 }, { inserted: 0, removed: 1 }])
  })

  it('does not wake a parent whose scope is unwinding during factory unload', async () => {
    const { ctx, parent, loop } = await setup([textResponse('child answer')])
    const flushing = Promise.withResolvers<undefined>()
    const releaseFlush = Promise.withResolvers<undefined>()
    const unwinding = Promise.withResolvers<undefined>()
    const releaseParent = Promise.withResolvers<undefined>()
    parent.ctx.effect(() => async () => {
      unwinding.resolve(undefined)
      await releaseParent.promise
    })
    ctx.on('session/flush', async (session) => {
      if (session.header.origin !== 'subagent') return
      flushing.resolve(undefined)
      await releaseFlush.promise
    })
    let unload: Promise<void> | undefined
    try {
      const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await flushing.promise
      unload = loop.dispose()
      await unwinding.promise
      await started.result
      expect(ctx.agents.get(parent.id)).toBe(parent)
      expect(parent.session.snapshotEvents().some(event => event.type === 'turn/start')).toBe(false)
      expect(settlementNotices(parent)).toEqual([])
    } finally {
      releaseFlush.resolve(undefined)
      releaseParent.resolve(undefined)
      await unload
      await ctx.fiber.dispose()
    }
  })

  it('drops the notice without disturbing teardown when the parent is gone', async () => {
    const releaseChild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('answer'), gate: releaseChild.promise }])
    const { ctx } = await setupWith(adapter)
    const warnings: string[] = []
    ctx.logger.warn = (text: string) => { warnings.push(text) }
    const host = await ctx.agents.create({
      sessionId: brandString<SessionId>('disposable-parent'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const started = await ctx.subagents.startActivation({ ...startSpec(host.agent), delivery: 'parent' })
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })

    releaseChild.resolve(undefined)
    await host.dispose()
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    expect(warnings).toEqual([])
  })

  it('logs a rejected notice instead of failing the child\'s teardown', async () => {
    const { ctx, parent } = await setup([textResponse('the answer')])
    const warnings: string[] = []
    ctx.logger.warn = (text: string) => { warnings.push(text) }
    vi.spyOn(parent, 'followup').mockImplementation(() => {
      throw new Error('parent closed during delivery')
    })
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/end', (info) => { ends.push(info) })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(ends).toHaveLength(1) })
    expect(ends[0]!.stopReason).toBe('completed')
    expect(warnings.some(warning => warning.includes('settlement notice was not delivered'))).toBe(true)
  })

  it('stays silent about a child the caller was told does not exist', async () => {
    const { ctx, parent } = await setup([])
    const drains: Promise<void>[] = []
    ctx.on('subagent/start', () => { drains.push(drainManager(ctx)) })

    await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' }))
      .rejects.toMatchObject({ code: 'DRAINING' })
    await Promise.all(drains)
    expect(settlementNotices(parent)).toEqual([])
  })
})

describe('continuable lifecycle observation', () => {
  it('emits one paired start/end per residency epoch', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('second')])
    parkParent(ctx, parent)
    const starts: SubagentRunInfo[] = []
    const ends: SubagentRunEndInfo[] = []
    ctx.on('subagent/start', (info) => { starts.push(info) })
    ctx.on('subagent/end', (info) => { ends.push(info) })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(ends).toHaveLength(1) })

    // A cold resume is a NEW epoch with its own pair.
    await queuePrompt(ctx, started.childId, message('again'))
    await waitNoActivation(ctx, started.childId)
    await vi.waitFor(() => { expect(ends).toHaveLength(2) })

    expect(starts).toHaveLength(2)
    expect(new Set(starts.map(info => info.runId)).size).toBe(2)
    expect(starts.map(info => info.id)).toEqual([started.childId, started.childId])
    expect(starts.map(info => info.provider)).toEqual(['spawn', 'spawn'])
    // Each end pairs its own start's runId.
    expect(ends.map(info => info.runId)).toEqual(starts.map(info => info.runId))
    // Both epochs ran their own scripted response; neither exhausted the corpus.
    expect(ends.map(info => info.stopReason)).toEqual(['completed', 'completed'])
  })
})

describe('continuable public API', () => {
  it('exposes no host authority, residency query, cancellation, steering, or report operation', async () => {
    const { ctx } = await setup([])
    const subagents: Record<string, unknown> = ctx.subagents as unknown as Record<string, unknown>
    for (const absent of [
      'activationState',
      'cancel',
      'kill',
      'report',
      'resume',
      'steer',
      'steerContinuable',
      'userAuthority',
    ]) {
      expect(subagents[absent]).toBeUndefined()
    }
    // No steering tool and no report tool are registered by this seam.
    const names = ctx.tools.getAll().map(schema => schema.name)
    expect(names).not.toContain('report')
    expect(names).not.toContain('steer_subagent')
  })

  it('catalogs caller-awaited local work without a notice and permits cold continuation', async () => {
    const { ctx, parent } = await setup([textResponse('first answer'), textResponse('second answer')])
    parkParent(ctx, parent)
    const run = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    expect('steer' in run).toBe(false)
    expect((await run.result).output).toEqual(message('first answer'))
    await run.dispose()
    await waitNoActivation(ctx, run.childId)
    expect(settlementNotices(parent)).toEqual([])
    expect(await listChildren(ctx, parent.id)).toMatchObject([
      { id: run.childId, mode: 'continuable' },
    ])
    expect(userTexts((await loadStoredSession(ctx.sessionPersistence, run.childId)).events))
      .toEqual(['child task'])

    await queuePrompt(ctx, run.childId, message('continue'))
    await waitNoActivation(ctx, run.childId)
    const stored = await loadStoredSession(ctx.sessionPersistence, run.childId)
    expect(userTexts(stored.events)).toEqual(['child task', 'continue'])
    expect(stored.events.some(event => event.type === 'assistant/message' && JSON.stringify(event).includes('second answer'))).toBe(true)
  })

  it('reports a caller-signal abort before acceptance without delivering', async () => {
    const { ctx, parent } = await setup([textResponse('first')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const controller = new AbortController()
    controller.abort('caller gave up')
    await expect(queuePrompt(ctx, started.childId, message('aborted'), controller.signal))
      .rejects.toThrow()

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'aborted')).toBe(false)
  })

  it('does not cancel an accepted turn when the caller signal aborts afterwards', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first'), gate: releaseFirst.promise },
      { chunks: textResponse('second') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })

    const controller = new AbortController()
    await queuePrompt(ctx, started.childId, message('survives'), controller.signal)
    // After acceptance the manager owns the Activation independently.
    controller.abort('caller gave up')

    releaseFirst.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(hasUserText(loaded.events, 'survives')).toBe(true)
  })
})

describe('continuable errors', () => {
  it('rejects nested creation until the child has a managed Activation', async () => {
    const { ctx, parent } = await setup([textResponse('child done')])
    parkParent(ctx, parent)
    let observed = false
    ctx.on('agent/created', async ({ agent }) => {
      if (agent.session.header.origin !== 'subagent') return
      observed = true
      await expect(ctx.subagents.startActivation({ ...startSpec(agent), delivery: 'caller' }))
        .rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'agent has no active runtime owner' })
    })
    const child = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    await child.result
    expect(observed).toBe(true)
  })

  it('rejects a duplicate Activation at the agent registry collision boundary', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    // Drop the Activation without disposing the Agent, leaving the id live but
    // unmanaged. Materialization must not adopt it.
    dropActivation(ctx, started.childId)

    await expect(queuePrompt(ctx, started.childId, message('hello')))
      .rejects.toThrow(SubagentError)
    expect(ctx.agents.get(started.childId)).toBe(child)
    hold.resolve(undefined)
  })

  it('rejects delegation from an unregistered instance and input to a closing startup', async () => {
    const { ctx, parent } = await setup(['hang'])
    const unmanaged = await ctx.agents.create({
      sessionId: brandString<SessionId>('unmanaged'),
      meta: { parentSession: parent.id, origin: 'subagent' },
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    await expect(ctx.subagents.startActivation({ ...startSpec(unmanaged.agent), delivery: 'caller' }))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await unmanaged.dispose()
    const drains: Promise<void>[] = []
    const starts: SubagentRunInfo[] = []
    const ends: SubagentRunEndInfo[] = []
    const residentAtStart: boolean[] = []
    const detach = ctx.on('subagent/start', (info) => {
      starts.push(info)
      residentAtStart.push(ctx.agents.get(info.id)?.id === info.id)
      // The start event precedes the public activation receipt.
      drains.push(subagentManager(ctx)['dispose'](managerState(ctx).resident.get(info.id)!))
    })
    ctx.on('subagent/end', (info) => { ends.push(info) })
    try {
      await expect(ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_CLOSING' })
    } finally {
      detach()
      await Promise.all(drains)
    }
    expect(residentAtStart).toEqual([true])
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject(starts[0]!)
  })

  it('rejects establishing a child under a parent whose disposal already began', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('child'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })

    // Begin the parent Activation's teardown, then try to give it a child.
    const drained = drainManager(ctx)
    await expect(ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' }))
      .rejects.toMatchObject({ code: 'DRAINING' })
    hold.resolve(undefined)
    await drained
  })

  it.each([1, 2])('closes the subagent tree only after pending startup at depth %s rolls back', async (depth) => {
    const { ctx, parent } = await setup(Array.from({ length: depth }, () => 'hang' as const))
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
    const child = ctx.agents.get(started.childId)!
    const entered = Promise.withResolvers<AbortSignal>()
    const releaseStartup = Promise.withResolvers<undefined>()
    const cleaning = Promise.withResolvers<undefined>()
    const releaseCleanup = Promise.withResolvers<undefined>()
    let starting: Promise<unknown> | undefined
    let disposal: Promise<void> | undefined
    try {
      let owner = child
      for (let level = 1; level < depth; level++) {
        const nested = await ctx.subagents.startActivation({ ...startSpec(owner), delivery: 'caller' })
        owner = ctx.agents.get(nested.childId)!
      }
      ctx.subagents.registerProvider({
        name: 'external', inheritsParentContext: false,
        capabilities: {
          agentOptions: false, agentPreset: false, depthLimit: false,
        },
        start: async ({ signal }) => {
          entered.resolve(signal)
          await releaseStartup.promise
          return {
            id: brandString<SessionId>('pending-descendant'),
            result: Promise.resolve({ output: [], stopReason: 'completed' }),
            dispose: async () => { cleaning.resolve(undefined); await releaseCleanup.promise },
          }
        },
      })
      starting = ctx.subagents.startActivation({ ...startSpec(owner, 'external'), delivery: 'caller' })
        .catch((error: unknown) => error)
      const signal = await entered.promise
      disposal = ctx.subagents.drainDescendants([parent])
      const disposed = vi.fn()
      void disposal.then(disposed, disposed)
      expect(signal.aborted).toBe(true)
      await expect(ctx.subagents.startActivation({ ...startSpec(child), delivery: 'caller' }))
        .rejects.toMatchObject({ code: 'DRAINING' })
      releaseStartup.resolve(undefined)
      await cleaning.promise
      expect(disposed).not.toHaveBeenCalled()
      releaseCleanup.resolve(undefined)
      await disposal
      await expect(starting).resolves.toMatchObject({ code: 'DRAINING' })
      expect(ctx.agents.get(child.id)).toBeUndefined()
      expect(ctx.agents.get(owner.id)).toBeUndefined()
      expect(ctx.agents.get(parent.id)).toBe(parent)
      await expect(ctx.subagents.waitForTreeWork(parent)).resolves.toBe(false)
    } finally {
      releaseStartup.resolve(undefined)
      releaseCleanup.resolve(undefined)
      await Promise.allSettled([starting, disposal, started.dispose()])
      await ctx.fiber.dispose()
    }
  })

  it('reports a failing branch after every branch settles, without pinning the rest', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child done'), gate: hold.promise },
      { chunks: textResponse('grandchild'), gate: hold.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' })
    await vi.waitFor(() => { expect(ctx.agents.get(grandchild.childId)).toBeDefined() })
    // Make the grandchild's own handle disposal reject: scope teardown failure
    // propagates, unlike a contained `agent/disposed` listener throw.
    const branch = managerState(ctx).resident.get(grandchild.childId)!
    const handle = requireLocalActivation(branch).handle
    const realDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      await realDispose()
      throw new Error('grandchild reap failed')
    }

    const drained = drainManager(ctx)
    hold.resolve(undefined)
    await expect(drained).rejects.toMatchObject({ code: 'ACTIVATION_TEARDOWN_FAILED' })
    // The other branch still released, and durable sessions survive.
    expect(ctx.agents.get(started.childId)).toBeUndefined()
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.meta.id).toBe(started.childId)
  })

  it('rejects a new child at admission when the parent disposal transaction is already open', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('parent child'), gate: hold.promise },
      { chunks: textResponse('unused') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const outer = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(outer.childId)
      expect(found).toBeDefined()
      return found!
    })
    // Closing the creator rejects new delegation before allocating a child.
    const before = new Set(ctx.agents.list().map(agent => agent.id))
    const disposal = outer.dispose()

    try {
      await expect(ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_CLOSING' })
      await vi.waitFor(() => {
        expect(ctx.agents.list().map(agent => agent.id).filter(id => !before.has(id))).toEqual([])
      })
    } finally {
      hold.resolve(undefined)
      await disposal
    }
  })

  it.each(['agent/created', 'subagent/start'] as const)('rejects child admission when parent disposal begins at %s', async (event) => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('parent child'), gate: hold.promise },
      { chunks: textResponse('unused') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const outer = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(outer.childId)
      expect(found).toBeDefined()
      return found!
    })
    const before = new Set(ctx.agents.list().map(agent => agent.id))
    let disposal: Promise<void> | undefined
    const detach = ctx.on(event, () => { disposal = outer.dispose() })

    try {
      await expect(ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' }))
        .rejects.toMatchObject({ code: 'ACTIVATION_CLOSING' })
      await vi.waitFor(() => {
        expect(ctx.agents.list().map(agent => agent.id).filter(id => !before.has(id))).toEqual([])
      })
    } finally {
      detach()
      hold.resolve(undefined)
      await disposal
    }
  })

  it('allows a sender to settle after a cold delivery fails', async () => {
    const release = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child done'), gate: release.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    const child = await vi.waitFor(() => {
      const found = ctx.agents.get(started.childId)
      expect(found).toBeDefined()
      return found!
    })

    await expect(ctx.subagents.sendMessage(child, brandString<SessionId>('no-such-child'), message('hello'), { signal: testSignal }))
      .rejects.toMatchObject({ code: 'NOT_RESUMABLE' })

    release.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })



  it('reapplies the recorded model route and reasoning effort on cold resume', async () => {
    const effort = brandString<ReasoningEffortId>('high')
    const adapter = new MockAdapter([textResponse('first'), textResponse('resumed')], {
      efforts: [{ id: effort, name: 'High' }],
      defaultEffort: effort,
    })
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({
      delivery: 'parent',
      ...startSpec(parent),
      prompt: message('routed work'),
      parent,
      agentOptions: { provider: 'mock', model: 'child-model', reasoningEffort: effort },
    })
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.events.find(event => event.type === 'model/selection')?.data)
      .toEqual({ provider: 'mock', model: 'child-model', reasoningEffort: effort })

    // The resumed Activation runs on the declared route, not the parent's.
    await queuePrompt(ctx, started.childId, message('again'))
    await vi.waitFor(() => {
      expect(ctx.agents.get(started.childId)?.model.current()).toEqual({
        provider: 'mock',
        model: 'child-model',
        reasoningEffort: 'high',
      })
    })
    await waitNoActivation(ctx, started.childId)
    const resumed = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(resumed.events.flatMap(event => event.type === 'request/header'
      ? [event.data.header.config.reasoningEffort]
      : [])).toEqual([effort, effort])
  })

  it('unloading the manager drains its live activations', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('child'), gate: hold.promise }])
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    const root = mkdtempSync(join(tmpdir(), 'dsh-subagent-continuation-'))
    const persistenceFiber = ctx.use(JsonlSessionPersistence, { root })
    await persistenceFiber
    cleanups.push(async () => {
      await persistenceFiber.dispose()
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })
    await ctx.use(AgentLoop, {})
    await mountWorkingDirectoryFixture(ctx)
    if (ctx.get('sessionProjections') === undefined) await ctx.use(SessionProjectionRegistry)
    const serviceFiber = ctx.use(SubagentRuntime)
    await serviceFiber
    await ctx.use(SubagentSpawn, { providerName: 'spawn' })
    ctx.llm.registerAdapter(['mock'], adapter)
    const parent = await createTestAgent(ctx, brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeDefined() })

    // Manager unload uses the same drain, so no child outlives its runtime.
    const disposal = serviceFiber.dispose()
    hold.resolve(undefined)
    await disposal
    expect(ctx.agents.get(started.childId)).toBeUndefined()
  })
})

describe('SubagentRuntime.interrupt', () => {
  it('aborts the current turn durably, parks accepted follow-ups, and settles after direct Agent followup', async () => {
    const releaseFirst = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('first'), gate: releaseFirst.promise },
      { chunks: textResponse('second') },
      { chunks: textResponse('third') },
      { chunks: textResponse('fourth') },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    await queuePrompt(ctx, started.childId, message('parked B'))
    await queuePrompt(ctx, started.childId, message('parked C'))
    const cancelSpy = vi.spyOn(child, 'cancel')

    ctx.subagents.interrupt(started.childId, { kind: 'user' })

    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(cancelSpy).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
    // Cancellation is cooperative: the held model call observes it on release.
    releaseFirst.resolve(undefined)
    await child.whenIdle()
    await passSettlementCheck(ctx, started.childId)
    // Parked, not resumed: no second model request follows the abort, the
    // accepted follow-ups stay pending, and the same Activation stays resident.
    expect(adapter.requests).toHaveLength(1)
    expect(child.inbox.nextTurn).toHaveLength(2)
    expect(child.status).toBe('idle')
    expect(ctx.agents.get(started.childId)).toBe(child)

    // A host can wake a resident child through Agent directly; the parked items
    // still run before the new message in the existing FIFO order.
    child.followup(createUserMessage({ content: message('waking D'), source: { kind: 'user' } }))
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(userTexts(loaded.events)).toEqual(['child task', 'parked B', 'parked C', 'waking D'])
    const turnEnds = loaded.events
      .filter(event => event.type === 'turn/end')
      .map(event => (event).data.reason.kind)
    expect(turnEnds).toEqual(['aborted', 'completed', 'completed', 'completed'])
  })

  it('interrupts only the target while its resident descendant keeps running', async () => {
    const releaseChild = Promise.withResolvers<undefined>()
    const releaseGrandchild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child'), gate: releaseChild.promise },
      { chunks: textResponse('grandchild'), gate: releaseGrandchild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const grandchildAgent = ctx.agents.get(grandchild.childId)!
    const childCancel = vi.spyOn(child, 'cancel')
    const grandchildCancel = vi.spyOn(grandchildAgent, 'cancel')

    ctx.subagents.interrupt(started.childId, { kind: 'user' })

    expect(childCancel).toHaveBeenCalledTimes(1)
    releaseChild.resolve(undefined)
    await child.whenIdle()
    // The target parks as a waiting owner; the published descendant was never
    // signalled and keeps its own turn open.
    expect(grandchildCancel).not.toHaveBeenCalled()
    expect(ctx.agents.get(started.childId)).toBe(child)
    expect(ctx.agents.get(grandchild.childId)).toBe(grandchildAgent)

    releaseGrandchild.resolve(undefined)
    await waitNoActivation(ctx, grandchild.childId)
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, grandchild.childId)
    const turnEnds = loaded.events
      .filter(event => event.type === 'turn/end')
      .map(event => (event).data.reason.kind)
    expect(turnEnds).toEqual(['completed'])
  })

  it('interrupts a target by id as a trusted user operation', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const cancelSpy = vi.spyOn(child, 'cancel')

    ctx.subagents.interrupt(started.childId, { kind: 'user' })
    expect(cancelSpy).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
    hold.resolve(undefined)
    await waitNoActivation(ctx, started.childId)
  })

  it('lets a deep exact live ancestor interrupt its descendant with the parent cause', async () => {
    const releaseChild = Promise.withResolvers<undefined>()
    const releaseGrandchild = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('child'), gate: releaseChild.promise },
      { chunks: textResponse('grandchild'), gate: releaseGrandchild.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const grandchild = await ctx.subagents.startActivation({ ...startSpec(child), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const grandchildAgent = ctx.agents.get(grandchild.childId)!
    const childCancel = vi.spyOn(child, 'cancel')
    const grandchildCancel = vi.spyOn(grandchildAgent, 'cancel')

    // Deep ancestor: the top-level parent interrupts the grandchild.
    ctx.subagents.interrupt(grandchild.childId, { kind: 'ancestor', agent: parent })
    expect(grandchildCancel).toHaveBeenCalledWith({ kind: 'parent' }, { keepInbox: true })
    // Direct ancestor: the same authority kind covers the immediate parent.
    ctx.subagents.interrupt(started.childId, { kind: 'ancestor', agent: parent })
    expect(childCancel).toHaveBeenCalledWith({ kind: 'parent' }, { keepInbox: true })

    releaseChild.resolve(undefined)
    releaseGrandchild.resolve(undefined)
    await waitNoActivation(ctx, grandchild.childId)
    await waitNoActivation(ctx, started.childId)
  })

  it('rejects self, sibling, stale, and unrelated ancestor callers without touching the target', async () => {
    const releaseA = Promise.withResolvers<undefined>()
    const releaseB = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([
      { chunks: textResponse('a'), gate: releaseA.promise },
      { chunks: textResponse('b'), gate: releaseB.promise },
    ])
    const { ctx, parent } = await setupWith(adapter)
    const targetStart = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const target = ctx.agents.get(targetStart.childId)!
    const siblingStart = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const sibling = ctx.agents.get(siblingStart.childId)!
    const stranger = await createTestAgent(ctx, brandString<SessionId>('stranger'), { provider: 'mock', model: 'mock' })
    const stale = { ...parent, id: parent.id } as Agent
    const cancelSpy = vi.spyOn(target, 'cancel')

    expect(() => { ctx.subagents.interrupt(targetStart.childId, { kind: 'ancestor', agent: target }) })
      .toThrow(/cannot interrupt itself/)
    expect(() => { ctx.subagents.interrupt(targetStart.childId, { kind: 'ancestor', agent: sibling }) })
      .toThrow(/not a live descendant/)
    expect(() => { ctx.subagents.interrupt(targetStart.childId, { kind: 'ancestor', agent: stranger }) })
      .toThrow(/not a live descendant/)
    expect(() => { ctx.subagents.interrupt(targetStart.childId, { kind: 'ancestor', agent: stale }) })
      .toThrow(/exact live ancestor/)
    // A stale caller is rejected before target lookup, even for an absent id.
    expect(() => { ctx.subagents.interrupt(brandString<SessionId>('missing'), { kind: 'ancestor', agent: stale }) })
      .toThrow(/exact live ancestor/)
    expect(cancelSpy).not.toHaveBeenCalled()

    releaseA.resolve(undefined)
    releaseB.resolve(undefined)
    await waitNoActivation(ctx, targetStart.childId)
    await waitNoActivation(ctx, siblingStart.childId)
  })

  it('accepts absent ids and interrupts caller-awaited local activations', async () => {
    const release = Promise.withResolvers<undefined>()
    const { ctx, parent } = await setupWith(new GatedAdapter([
      { chunks: textResponse('unfinished'), gate: release.promise },
    ]))
    ctx.subagents.interrupt(brandString<SessionId>('missing'), { kind: 'user' })
    ctx.subagents.interrupt(brandString<SessionId>('missing'), { kind: 'ancestor', agent: parent })

    try {
      const run = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'caller' })
      const child = ctx.agents.get(run.childId)!
      const cancelSpy = vi.spyOn(child, 'cancel')
      ctx.subagents.interrupt(run.childId, { kind: 'user' })
      ctx.subagents.interrupt(run.childId, { kind: 'ancestor', agent: parent })
      expect(cancelSpy).toHaveBeenNthCalledWith(1, { kind: 'user' }, { keepInbox: true })
      expect(cancelSpy).toHaveBeenNthCalledWith(2, { kind: 'parent' }, { keepInbox: true })
      release.resolve(undefined)
      expect((await run.result).stopReason).toBe('aborted')
      await run.dispose()
    } finally {
      release.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('accepts an interrupt after natural completion', async () => {
    const { ctx, parent } = await setup([textResponse('done')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)
    ctx.subagents.interrupt(started.childId, { kind: 'user' })
    ctx.subagents.interrupt(started.childId, { kind: 'ancestor', agent: parent })
  })

  it('accepts an interrupt that lost the race with disposal without signalling twice', async () => {
    const hold = Promise.withResolvers<undefined>()
    const adapter = new GatedAdapter([{ chunks: textResponse('working'), gate: hold.promise }])
    const { ctx, parent } = await setupWith(adapter)
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
    const child = ctx.agents.get(started.childId)!
    const cancelSpy = vi.spyOn(child, 'cancel')

    // Scoped teardown opens the disposal transaction synchronously and issues
    // its own whole-Activation cancel before this call returns.
    const drained = ctx.subagents.drainDescendants([parent])
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    // Interrupt after the cutoff: accepted no-op, no second signal, no waiting.
    ctx.subagents.interrupt(started.childId, { kind: 'user' })
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    hold.resolve(undefined)
    await drained
  })
})
