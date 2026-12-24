import { describe, expect, it } from 'vitest'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@deepseek-ai/dsh-ptc-runtime'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { type SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt, { renderContextSnapshot, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import {
  checkpointRowsOf,
  createInboxStub,
  createLiveSession,
  MemorySessionDataService,
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  registerScopedAgent,
  unsupportedInbox,
  unsupportedModel,
} from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

class FixtureRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'fixture'
  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 1_000 }
  }
  run(): Promise<PtcRunResult> {
    return Promise.resolve({ output: [] })
  }
}

describe('dsh-agent-loop-testkit', () => {
  it('rejects an invalid program concurrency limit during prerequisite mounting', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(FixtureRuntime)
      await expect(mountAgentLoopTestDependencies(ctx, {
        tools: { mode: 'ptc', maxParallelSubCalls: 0 },
      })).rejects.toThrow('maxParallelSubCalls')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('mounts the PTC executor with its runtime', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(FixtureRuntime)
      await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'ptc' } })
      expect((await ctx.systemPrompt.assemble()).tools.map(tool => tool.name)).toEqual(['run_code'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects reads and changes through an unsupported Agent stub Model', () => {
    const model = unsupportedModel()

    expect(() => model.current()).toThrow('this test Agent does not support model selection')
    expect(() => { model.select({ provider: 'mock', model: 'mock' }) })
      .toThrow('this test Agent does not support model selection')
  })

  it('rejects mutations through an unsupported Agent stub Inbox', () => {
    const inbox = unsupportedInbox()

    expect(inbox.nextTurn).toEqual([])
    expect(inbox.nextStep).toEqual([])
    expect(() => { inbox.clear() }).toThrow('this test Agent does not support Inbox mutations')
  })

  it('mounts a configurable prerequisite spine and the production AgentLoop', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx, {
      systemPrompt: { personaPrefix: 'Test persona.' },
      tools: { mode: 'native' },
    })

    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain('Test persona.')
    await expect(mountAgentLoopTestHarness(ctx)).resolves.toBeDefined()

    await ctx.fiber.dispose()
  })

  it('keeps an existing filesystem when enabling working directories and their runtime context', async () => {
    const root = await mkdtemp(join(tmpdir(), 'testkit-filesystem-'))
    const ctx = new Context()
    try {
      await ctx.plugin(FsLocal, { cwd: root })
      await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
      const harness = await mountAgentLoopTestHarness(ctx)
      const agent = await harness.create(brandString<SessionId>('existing-filesystem'), {}, { cwd: root })

      expect(ctx.fs.processPath(await ctx.fs.resolve('.'))).toBe(await realpath(root))
      await expect(ctx.workingDirectory.ensure(agent)).resolves.toBe(root)
      expect(renderContextSnapshot(await ctx.systemPrompt.assemble({ agent, scope: agent })))
        .toContain(`Current working directory: ${JSON.stringify(root)}.`)
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('registers an Agent whose context is its own scope, and whose runtime methods do nothing', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    const first = await registerScopedAgent(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('scoped-first') }))
    const second = await registerScopedAgent(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('scoped-second') }), { model: 'fixture' })
    expect(ctx.agents.get(first.id)).toBe(first)
    expect(second.options).toEqual({ model: 'fixture' })
    // Each Agent has a scope of its own, which a tool restriction requires.
    expect(first.ctx).not.toBe(second.ctx)
    const lift = first.ctx.tools.restrict({ deny: ['probe'] })
    expect(() => ctx.tools.restrict({ deny: ['probe'] })).toThrow('requires a scoped context')
    lift()

    first.followup(message('followup'))
    first.steer(message('steer'))
    first.inject(message('inject'))
    first.send(message('send'), 'next-step', false)
    first.wake()
    first.cancel({ kind: 'user' })
    await expect(first.runMaintenance(signal => Promise.resolve(signal.aborted))).resolves.toBe(false)
    await expect(first.whenIdle()).resolves.toBeUndefined()
    expect(first.session.snapshotEvents()).toEqual([])

    await ctx.fiber.dispose()
  })

  it('provides a mutable in-memory Inbox stub for structural Agent tests', () => {
    const inbox = createInboxStub()
    const firstTurn = message('first turn')
    const secondTurn = message('second turn')
    const firstStep = message('first step')
    const editedTurn = message('edited turn')
    const editedStep = message('edited step')

    inbox.append('next-turn', firstTurn)
    inbox.prepend('next-turn', secondTurn)
    inbox.append('next-step', firstStep)
    expect(inbox.nextTurn).toEqual([secondTurn, firstTurn])
    expect(inbox.nextStep).toEqual([firstStep])

    expect(inbox.replace(firstTurn.id, editedTurn)).toBe(true)
    expect(inbox.replace(firstStep.id, editedStep)).toBe(true)
    expect(inbox.replace(firstTurn.id, message('missing replacement'))).toBe(false)
    expect(inbox.remove(firstTurn.id)).toBe(false)
    expect(inbox.splice('next-turn', -1, 1, [])).toEqual([editedTurn])
    expect(inbox.remove(editedStep.id)).toBe(true)

    inbox.clear()
    expect(inbox.nextTurn).toEqual([])
    expect(inbox.nextStep).toEqual([])
  })

  it('drives durable Inbox behavior through a production Agent', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(brandString<SessionId>('agent-loop-testkit-inbox'))
    const turn = message('turn')
    const step = message('step')
    const inserted: string[] = []
    const claimed: Array<{ id: string; turn: number }> = []
    ctx.on('agent/inbox/inserted', ({ agent: subject, message: pending }) => {
      if (subject === agent) inserted.push(pending.id)
    })
    ctx.on('agent/inbox/claimed', ({ agent: subject, message: pending, turn: ownerTurn }) => {
      if (subject === agent) claimed.push({ id: pending.id, turn: ownerTurn })
    })

    agent.inbox.append('next-turn', turn)
    agent.inbox.append('next-step', step)

    expect(inserted).toEqual([turn.id, step.id])
    expect(() => { agent.inbox.append('next-step', turn) }).toThrow(`message "${turn.id}" is already pending`)
    // The mounted provider folds the inbox state of every data it created, so a bad stored splice fails the read loud.
    const invalid = await ctx.sessionData.create(brandString<SessionId>('invalid-persisted-inbox'), {}, {
      seed: [{
        type: 'agent/inbox/spliced',
        seq: SessionSeq(0),
        time: 1,
        data: { target: 'next-turn', start: 99, inserted: [] },
      }],
    })
    try {
      // The unit stops at the invalid splice: the read carries the rejection and the row stays at the empty prefix.
      expect(ctx.sessionProjections.getProjections(invalid.readonlyView(), ['inbox']).error).toEqual(expect.objectContaining({
        message: expect.stringMatching(/invalid persisted inbox splice/) as string,
      }))
      expect(checkpointRowsOf(ctx, invalid).inbox).toMatchObject({ seq: -1 })
    } finally {
      await invalid.close()
    }
    expect(harness.claim(agent, 'next-turn', 3)).toEqual([step, turn])
    expect(claimed).toEqual([
      { id: step.id, turn: 3 },
      { id: turn.id, turn: 3 },
    ])
    expect(agent.session.snapshotEvents().map(event => event.type)).toEqual([
      'agent/inbox/spliced',
      'agent/inbox/spliced',
      'agent/inbox/spliced',
      'agent/inbox/spliced',
    ])

    await ctx.fiber.dispose()
  })
})
