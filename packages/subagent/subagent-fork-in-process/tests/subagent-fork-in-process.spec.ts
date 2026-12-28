import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { mountLocalActivations, startTestActivation as start } from '../../subagent/tests/local-activation.ts'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import * as fork from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

type Script = ConstructorParameters<typeof MockAdapter>[0]

/** A bare `stop` finish that streams no content → the turn ends `completed`
 * with NO `assistant/message` of its own. */
const emptyStop: StreamChunk[] = [{ type: 'finish', reason: { kind: 'stop' } }]

/**
 * Drives the REAL fork backend with a real loop + scripted mock MODEL.
 */
async function setup(script: Script) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await mountLocalActivations(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(fork, { providerName: 'fork' })
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await createTestAgent(ctx, brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
  return { ctx, parent, adapter }
}

function text(blocks: readonly { type: string; text?: string }[]): string {
  return blocks.filter(b => b.type === 'text').map(b => b.text).join('')
}

describe('dsh-subagent-fork-in-process', () => {
  it('emits subagent/start only after the seeded child is published', async () => {
    const { ctx, parent } = await setup([textResponse('child answer')])
    let childAtStart: ReturnType<typeof ctx.agents.get>
    ctx.on('subagent/start', (info) => {
      if (info.provider === 'fork') childAtStart = ctx.agents.get(info.id)
    })

    const starting = start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    expect(childAtStart).toBeUndefined()
    const run = await starting
    expect(childAtStart).toBe(ctx.agents.get(run.id))
    expect(childAtStart?.id).toBe(run.id)

    await run.result
    await run.dispose()
  })

  it('starts a fresh child when the parent log is empty', async () => {
    const { ctx, parent } = await setup([textResponse('fresh child')])
    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(text(result.output)).toBe('fresh child')
    const child = run.localAgent
    // Only the child's own turn — no seeded parent turns.
    expect(child.session.snapshotEvents().filter(e => e.type === 'turn/end')).toHaveLength(1)
    expect(child.session.header.isSeeded).toBe(false)
    expect(child.session.inheritedEventCount).toBe(0)
    await run.dispose()
  })

  it('captures an open turn before its first step even if the turn ends during startup', async () => {
    const { ctx, parent } = await setup([textResponse('child answer')])
    const turn = parent.session.append('turn/start', { turn: 1 })
    const starting = start(ctx, 'fork', { parent, prompt: [{ type: 'text', text: 'child task' }] })
    parent.session.append('turn/end', { turn: 1, reason: { kind: 'blocked' } })

    const run = await starting
    onTestFinished(() => run.dispose())
    await run.result
    const child = run.localAgent.session
    expect(child.inheritedEventCount).toBe(turn.seq + 1)
    expect((await child.readEvents()).slice(child.inheritedEventCount, child.inheritedEventCount + 2)).toMatchObject([
      { type: 'session/end-seed', data: { inherited: true } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'forked' } } },
    ])
  })

  it('seeds every completed parent turn through the last turn/end', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('second'), textResponse('child')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q1' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q2' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const parentPrefixLen = parent.session.snapshotEvents().length

    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    await run.result
    const child = run.localAgent
    expect(child.session.header.isSeeded).toBe(true)
    expect(child.session.inheritedEventCount).toBe(parentPrefixLen)
    expect(child.session.snapshotEvents().slice(0, parentPrefixLen).at(-1)?.type).toBe('turn/end')
    expect(child.session.snapshotEvents().slice(0, parentPrefixLen).filter(e => e.type === 'turn/end')).toHaveLength(2)
    await run.dispose()
  })

  it('seeds the child with the parent\'s completed-turn prefix (child inherits context)', async () => {
    const { ctx, parent } = await setup([textResponse('parent answer'), textResponse('child answer')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent question' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const parentPrefixLen = parent.session.snapshotEvents().length

    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child question' }], parent })
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(text(result.output)).toBe('child answer')

    const child = run.localAgent
    // The child's log STARTS with the parent's prefix (seeded), then its own turn.
    expect(child.session.snapshotEvents().length).toBeGreaterThan(parentPrefixLen)
    // The seeded prefix carried the parent's user message.
    const seededUser = child.session.snapshotEvents().slice(0, parentPrefixLen).find(e => e.type === 'user/message')
    expect(seededUser).toBeDefined()
    // Lineage stamped.
    expect(child.session.header.parentSession).toBe(parent.session.header.id)
    // Logical metadata records lineage while Session state retains the exact
    // inherited cut for reload and replay.
    expect(child.session.header.isSeeded).toBe(true)
    expect(child.session.inheritedEventCount).toBe(parentPrefixLen)
    await run.dispose()
  })

  it('forks before the open first step of the next turn', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('done'), 'hang', textResponse('child')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q1' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    onTestFinished(async () => {
      parent.cancel({ kind: 'user' })
      await parent.whenIdle()
    })
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q2' }], source: { kind: 'user' } }))
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    const open = await parent.session.readEvents()
    const cut = open.findLast(event => event.type === 'step/start')?.seq
    if (cut === undefined) throw new Error('The next turn opened no step')

    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    onTestFinished(() => run.dispose())
    expect((await run.result).stopReason).toBe('completed')
    expect(run.localAgent.session.inheritedEventCount).toBe(cut)
    const events = await run.localAgent.session.readEvents()
    expect(events.slice(0, cut)).toEqual(open.slice(0, cut))
    expect(events.slice(cut, cut + 2)).toMatchObject([
      { type: 'session/end-seed', data: { inherited: true } },
      { type: 'turn/end', data: { turn: 2, reason: { kind: 'forked' } } },
    ])
    const messages = adapter.requests[2]?.messages.map(message => text(message.content))
    expect(messages).toContain('q1')
    expect(messages).not.toContain('q2')
  })

  it('inherits the previous tool step and leaves the delegating batch and queued input with the parent', async () => {
    const { ctx, parent, adapter } = await setup([
      toolCallResponse('lookup', 'probe', {}, 'first step'),
      [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'block-end', index: 0, block: { type: 'text', text: 'delegating now' } },
        { type: 'block-start', index: 1, blockType: 'tool-call' },
        { type: 'block-end', index: 1, block: { type: 'tool-call', id: ToolCallId('sibling'), name: 'probe', arguments: '{}' } },
        { type: 'block-start', index: 2, blockType: 'tool-call' },
        { type: 'block-end', index: 2, block: { type: 'tool-call', id: ToolCallId('delegate'), name: 'probe', arguments: '{}' } },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ],
      textResponse('child answer'), textResponse('parent answer'), textResponse('follow-up answer'),
    ])
    let child: typeof parent.session | undefined
    ctx.tools.register({
      name: 'probe', description: 'Probe the fork point', parameters: {},
      output: { schema: { type: 'string' }, render: (_, value: string) => [{ type: 'text', text: value }] },
      async execute(_, { callId, signal }) {
        if (callId === 'lookup') {
          parent.steer(createUserMessage({ content: [{ type: 'text', text: 'parent steer' }], source: { kind: 'user' } }))
          parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent follow-up' }], source: { kind: 'user' } }))
          return 'lookup result'
        }
        if (callId === 'sibling') return 'sibling result'
        const run = await start(ctx, 'fork', { parent, signal, prompt: [{ type: 'text', text: 'child task' }] })
        try {
          child = run.localAgent.session
          return text((await run.result).output)
        } finally {
          await run.dispose()
        }
      },
    })
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent task' }], source: { kind: 'user' } }))
    await parent.whenIdle()

    if (!child) throw new Error('The delegating tool did not start a child')
    const source = await parent.session.readEvents()
    const cut = source.find(event => event.type === 'step/start' && event.data.step === 2)?.seq
    if (cut === undefined) throw new Error('The delegating step did not start')
    expect(child.inheritedEventCount).toBe(cut)
    const events = await child.readEvents()
    expect(events.slice(0, cut)).toEqual(source.slice(0, cut))
    expect(events.slice(cut, cut + 2)).toMatchObject([
      { type: 'session/end-seed', data: { inherited: true } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'forked' } } },
    ])
    // The delegating step claimed the steer before it started; only the queued follow-up needs canceling.
    const canceled = events.slice(cut).filter(event => event.type === 'agent/inbox/spliced' && event.data.outcome === 'canceled')
    expect(canceled).toMatchObject([{ data: { target: 'next-turn', removedCount: 1 } }])
    const requests = adapter.requests.map(request => JSON.stringify(request.messages))
    expect(requests).toHaveLength(5)
    expect(requests[1]).toContain('parent steer')
    expect(requests[2]).toContain('lookup result')
    expect(requests[2]).toContain('child task')
    expect(requests[2]).not.toMatch(/delegating now|"sibling"|"delegate"|sibling result|parent steer|parent follow-up/)
    expect(requests[3]).toContain('sibling result')
    expect(requests[3]).toContain('child answer')
    expect(requests[4]).toContain('parent follow-up')
  })

  it('inherits work done before the delegating step starts', async () => {
    const { ctx, parent, adapter } = await setup([
      toolCallResponse('lookup', 'probe', {}, 'first step'),
      toolCallResponse('delegate', 'probe', {}, 'second step'),
      textResponse('child answer'), textResponse('parent answer'),
    ])
    ctx.tools.register({
      name: 'probe', description: 'Probe the fork point', parameters: {},
      output: { schema: { type: 'string' }, render: (_, value: string) => [{ type: 'text', text: value }] },
      async execute(_, { callId, signal }) {
        if (callId === 'lookup') return 'lookup result'
        const run = await start(ctx, 'fork', { parent, signal, prompt: [{ type: 'text', text: 'child task' }] })
        try {
          return text((await run.result).output)
        } finally {
          await run.dispose()
        }
      },
    })
    // Tool-result pruning and compaction rewrite history this way between steps.
    ctx.on('agent/pre-step', async ({ agent, step }, next) => {
      if (agent !== parent || step !== 2) return next()
      const lookup = (await parent.session.readEvents()).find(event => event.type === 'tool/result')
      if (lookup?.type !== 'tool/result') throw new Error('The first step recorded no tool result')
      parent.session.append('tool/result', {
        ...lookup.data,
        message: { ...lookup.data.message, content: [{ type: 'text', text: 'pruned lookup' }] },
      }, { surfaceOp: { op: 'replace', startSeq: lookup.seq, endSeq: lookup.seq }, sourceEventSeqs: [lookup.seq] })
      return next()
    })
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent task' }], source: { kind: 'user' } }))
    await parent.whenIdle()

    const requests = adapter.requests.map(request => JSON.stringify(request.messages))
    expect(requests).toHaveLength(4)
    expect(requests[1]).toContain('pruned lookup')
    expect(requests[2]).toContain('child task')
    expect(requests[2]).toContain('pruned lookup')
    expect(requests[2]).not.toContain('lookup result')
  })

  it('includes events appended between steps when a plugin forks in pre-step', async () => {
    const { ctx, parent } = await setup([
      toolCallResponse('lookup', 'probe', {}, 'first step'),
      textResponse('child answer'), textResponse('parent answer'),
    ])
    ctx.tools.register({
      name: 'probe', description: 'Probe the fork point', parameters: {},
      output: { schema: { type: 'string' }, render: (_, value: string) => [{ type: 'text', text: value }] },
      execute: () => Promise.resolve('lookup result'),
    })
    let lastInheritedType: string | undefined
    ctx.on('agent/pre-step', async ({ agent, step }, next) => {
      if (agent !== parent || step !== 2) return next()
      parent.session.append('permission/preset', { preset: 'auto' })
      const run = await start(ctx, 'fork', { parent, prompt: [{ type: 'text', text: 'child task' }] })
      try {
        await run.result
        const child = run.localAgent.session
        lastInheritedType = (await child.readEvents(undefined, child.inheritedEventCount)).at(-1)?.type
      } finally {
        await run.dispose()
      }
      return next()
    })
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent task' }], source: { kind: 'user' } }))
    await parent.whenIdle()

    expect(lastInheritedType).toBe('permission/preset')
  })

  it('does NOT return the seeded parent output when the child produces no message of its own', async () => {
    // `readResult` must scan only child-owned events after the seed. The child emits no assistant
    // message, so scanning the whole log would incorrectly return the parent's distinctive text.
    const { ctx, parent } = await setup([textResponse('parent stale'), emptyStop])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent question' }], source: { kind: 'user' } }))
    await parent.whenIdle()

    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child question' }], parent })
    const result = await run.result
    // The child completed its own (empty) turn — completed, but with NO output
    // borrowed from the seeded parent prefix.
    expect(result.stopReason).toBe('completed')
    expect(result.output).toEqual([])
    await run.dispose()
  })

  it('advertises every start-time capability', async () => {
    const { ctx } = await setup([])
    expect(ctx.subagents.getProvider('fork')!.capabilities).toEqual({
      agentOptions: true,
      agentPreset: false,
      depthLimit: true,
    })
  })

  it('unregisters the provider when its fiber is disposed (HMR safety)', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)

    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(AgentRegistry)
    const fiber = await ctx.plugin(fork, { providerName: 'fork' })
    expect(ctx.subagents.getProvider('fork')).toBeDefined()
    await fiber.dispose()
    expect(ctx.subagents.getProvider('fork')).toBeUndefined()
  })

  it('inherits the latest events from an idle parent without consuming its queued input', async () => {
    const { ctx, parent, adapter } = await setup([textResponse('parent turn'), textResponse('child answer')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    parent.session.append('permission/preset', { preset: 'auto' })
    const pending = createUserMessage({ content: [{ type: 'text', text: 'parent only' }], source: { kind: 'user' } })
    parent.inject(pending)
    const prefix = await parent.session.readEvents()
    const reading = vi.spyOn(parent.session, 'readEvents')
    onTestFinished(() => { reading.mockRestore() })
    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    onTestFinished(() => run.dispose())
    await run.result
    expect(reading).not.toHaveBeenCalled()
    const child = run.localAgent.session
    expect(child.inheritedEventCount).toBe(prefix.length)
    expect(await child.readEvents(undefined, child.inheritedEventCount)).toEqual(prefix)
    expect(parent.inbox.nextStep).toEqual([pending])
    const messages = JSON.stringify(adapter.requests[1]?.messages)
    expect(messages).toContain('child q')
    expect(messages).not.toContain('parent only')
  })

  it('has the namespace-plugin export shape (no stray default)', () => {
    expect('default' in fork).toBe(false)
    expect(fork.name).toBe('subagent-fork-in-process')
    expect(fork.inject).toEqual(['subagents'])
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(fork) as Record<string, unknown>
    expect(unwrapped).toBe(fork)
    expect(unwrapped.name).toBe('subagent-fork-in-process')
    expect(unwrapped.inject).toEqual(['subagents'])
    expect(typeof unwrapped.apply).toBe('function')
  })
})
