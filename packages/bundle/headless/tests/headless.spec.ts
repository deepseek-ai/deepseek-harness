/** Direct one-shot Agent driving, exact Session adoption, machine-readable projection, and exit mapping. */

import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type {
  Agent,
  AgentStartRequest,
  AssistantStreamFrame,
} from '@deepseek-ai/dsh-agent'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import AgentPresets, { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { type LlmAttemptId, type ReasoningEffortId, type ToolCallId, createAssistantMessage, createToolResultMessage, createUserMessage, type MessageId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import ApprovalService, { setApprovalPolicy, type ApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import type { Session, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import { AgentModel, modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import {
  MemorySessionDataService, createInboxStub, createLiveSession, provideWorkingDirectoryFixture,
  registerTestAgent,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { apply, Config, inject } from '../src/index.ts'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import { internals } from '../src/runner-internals.ts'

const originalInternals = { ...internals }
afterEach(() => { Object.assign(internals, originalInternals) })

interface Script {
  before?(session: Session): void
  afterPrompt(session: Session, message: UserMessage, agent: Agent): Promise<void> | void
}

/** Observation stub returned by the `--session-id` query path. */
interface ObservationStub {
  header: { cwd?: string; origin?: string; parentSession?: string; agentPreset?: string }
  events: readonly { type: string; data: unknown }[]
  /** Projection values at the cut; a stub that omits the key gets the agent preset its header and events fold to. */
  projections?: { values: { agentPreset?: string | null } } | undefined
  [Symbol.dispose](): void
}

/** Complete a stub with the agent preset the registered projection folds from its header and events. */
function withPresetProjection(stub: ObservationStub): ObservationStub {
  if ('projections' in stub) return stub
  const { init, apply } = agentPresetProjectionDefinition
  const agentPreset = stub.events.reduce((state, event) => apply(state, event as never), init(stub.header as never))
  return { ...stub, projections: { values: { agentPreset } } }
}

/** Runner invocation options layered over the scripted Agent factory. */
interface BenchOptions {
  /** Provider-resolved cwd, which can differ from the harness process directory. */
  filesystemCwd?: string
  task?: string
  useStdin?: boolean
  readStdin?: () => Promise<string>
  sessionId?: string
  json?: boolean
  permissionMode?: string
  startupPermissionMode?: string
  approvalPolicy?: ApprovalPolicy
  startupApprovalPolicy?: ApprovalPolicy
  additionalWritableRoots?: string[]
  observe?: () => Promise<ObservationStub>
  /** Leave the query service unmounted to exercise the fail-loud path. */
  omitSessionQuery?: boolean
  /** Leave the persistence service unmounted to exercise the fail-loud path. */
  omitPersistence?: boolean
  /** Leave the agent preset registry unmounted to exercise the fail-loud path. */
  omitPresets?: boolean
  /** Register a live Agent under `sessionId` before the runner starts. */
  prelive?: boolean
  /** Header facts for that pre-registered live Agent. */
  preliveMeta?: { cwd?: string; origin?: 'subagent'; agentPreset?: string }
  /** Run when the runner awaits idle, e.g. to append to the attached log. */
  onWhenIdle?: (agent: Agent) => void
  /** Release child cleanup after the observed parent activity ends. */
  afterIdle?: () => void
}

const frameStates = new WeakMap<Agent, { attemptId: LlmAttemptId; revision: number; index: number }>()

function startFrames(agent: Agent, turn = 1, step = 1): void {
  const state = { attemptId: brandString<LlmAttemptId>(`${agent.id}:test`), revision: 1, index: 0 }
  frameStates.set(agent, state)
  agent.ctx.emit('agent/assistant-stream', {
    agent,
    frame: {
      type: 'start', attemptId: state.attemptId, revision: state.revision, turn, step,
    },
  })
}

function emitChunk(agent: Agent, chunk: StreamChunk): void {
  const state = frameStates.get(agent)
  if (state === undefined) throw new Error('test Assistant frames have not started')
  const frame: AssistantStreamFrame = {
    type: 'chunk', attemptId: state.attemptId, revision: ++state.revision,
    index: state.index++, time: Date.now(), chunk,
  }
  agent.ctx.emit('agent/assistant-stream', { agent, frame })
}

function appendTurn(
  session: Session,
  turn: number,
  message: UserMessage,
  text: string | undefined,
  completed: boolean,
): void {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  session.append('user/message', message, { surfaceOp: 'append' })
  if (text !== undefined) {
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text }],
        source: { provider: 'test-provider', model: 'test-model' },
      }),
    }, { surfaceOp: 'append' })
  }
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', {
    turn,
    reason: completed
      ? { kind: 'completed' }
      : { kind: 'aborted', reason: { kind: 'user' } },
  })
}

/** Append the preset-selection event owned by dsh-agent-preset-registry. */
function selectPreset(session: Session, agentPreset: string): void {
  const target = session as unknown as { append(type: string, data: unknown): void }
  target.append('agent-preset/selected', { agentPreset })
}

/** Mount the real registries around a small scripted Agent factory. */
async function bench(script: Script, options: BenchOptions = {}): Promise<{
  ctx: Context
  output(): { out: string; err: string; order: string[] }
  run(): Promise<{ code: number; out: string; err: string; order: string[] }>
}> {
  const ctx = new Context()
  if (options.additionalWritableRoots !== undefined
    || options.startupPermissionMode !== undefined || options.startupApprovalPolicy !== undefined) {
    ctx.provide('headlessStartup', {
      task: options.task, sessionId: options.sessionId, json: options.json ?? false,
      additionalWritableRoots: options.additionalWritableRoots,
      permissionMode: options.startupPermissionMode,
      approvalPolicy: options.startupApprovalPolicy,
    })
  }
  provideWorkingDirectoryFixture(ctx)
  if (options.filesystemCwd !== undefined) {
    const cwd = options.filesystemCwd
    ctx.provide('fs', {
      resolve: async () => ({ targetKey: cwd, displayPath: cwd }),
      processPath: () => cwd,
    } as never)
  }
  let out = ''
  let err = ''
  const order: string[] = []

  const mount = async (
    ownerCtx: Context,
    session: Session,
    request: AgentStartRequest,
  ): Promise<Agent> => {
    const inbox = createInboxStub()
    let idle = Promise.resolve()
    let running = false
    const agentOptions = request.agentOptions ?? {}
    const projection = await ownerCtx.sessionProjections.register(modelSelectionProjectionDefinition)
    const agent: Agent = {
      id: session.id,
      options: agentOptions,
      model: new AgentModel(() => projection.stateOf(session), session, agentOptions),
      session,
      inbox,
      get status() { return running ? 'running' : 'idle' },
      ctx: ownerCtx,
      cancel: () => {},
      wake: () => {},
      runMaintenance: () => Promise.reject(new Error('not used')),
      send: () => {},
      followup: (message: UserMessage) => {
        agent.inbox.append('next-turn', message)
        running = true
        idle = Promise.resolve().then(() => script.afterPrompt(session, message, agent)).finally(() => { running = false })
      },
      steer: () => {},
      inject: () => {},
      whenIdle: async () => {
        options.onWhenIdle?.(agent)
        let activity: Promise<void>
        do { await (activity = idle) } while (activity !== idle)
        options.afterIdle?.()
      },
    }
    await request.setup?.(ownerCtx, agent)
    await registerTestAgent(ctx, agent)
    return agent
  }

  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionStore)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(AgentRegistry)
  await ctx.use(AgentDefaultModelConfig, { provider: 'test-provider', model: 'test-model' })
  if (options.omitPresets !== true) {
    await ctx.use(Loader)
    await ctx.use(AgentPresets, {})
  }
  ctx.agents.setFactory({
    async start(ownerCtx, request) {
      if (request.kind === 'data') throw new Error('unexpected createFromData')
      let session: Session | undefined
      if (request.kind === 'resume') {
        session = ctx.sessions.get(request.sessionId)
        if (session === undefined) throw new Error(`no attached Session ${request.sessionId}`)
      } else {
        session = await createLiveSession(ctx, {
          id: request.sessionId,
          ...request.meta === undefined ? {} : { meta: request.meta },
        })
        script.before?.(session)
      }
      const agent = await mount(ownerCtx, session, request)
      return { agent, dispose: () => Promise.resolve() }
    },
  })
  if (options.omitSessionQuery !== true && (options.sessionId !== undefined || options.observe !== undefined)) {
    const observe = options.observe ?? (() => Promise.reject(new SessionQueryError('missing', 'SESSION_QUERY_SESSION_NOT_FOUND')))
    ctx.provide('sessionQuery', { observeSession: async () => withPresetProjection(await observe()) } as never)
  }
  if (options.omitPersistence !== true) {
    ctx.provide('sessionPersistence', {} as never)
  }
  return {
    ctx,
    output: () => ({ out, err, order: [...order] }),
    run: async () => {
      ctx.on('session/flush', () => { order.push('flush') })
      internals.stdout = { write: (chunk: string) => { out += chunk; return true } }
      internals.stderr = { write: (chunk: string) => { err += chunk; return true } }
      if (options.readStdin !== undefined) internals.readStdin = options.readStdin
      const exited = new Promise<number>((resolve) => {
        ctx.provide('appExit', (code: number) => { order.push('exit'); resolve(code) })
      })
      if (options.prelive === true || options.preliveMeta !== undefined) {
        await ctx.agents.create({
          sessionId: brandString<SessionId>(options.sessionId ?? 'session-exact'),
          meta: { cwd: process.cwd(), ...options.preliveMeta },
        })
      }
      apply(ctx, {
        ...options.useStdin === true ? {} : { task: options.task ?? 'do the thing' },
        ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
        ...options.json === undefined ? {} : { json: options.json },
        ...options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode },
        ...options.approvalPolicy === undefined ? {} : { approvalPolicy: options.approvalPolicy },
      })
      return { code: await exited, out, err, order }
    },
  }
}

describe('headless runner', () => {
  it('does not reuse an earlier completed reason when the final turn has no terminal event', async () => {
    const test = await bench({ afterPrompt(session, message) {
      appendTurn(session, 1, message, 'earlier answer', true)
      session.append('turn/start', { turn: 2 })
    } }, { json: true })
    try {
      const result = await test.run()
      expect(result.code).toBe(1)
      const events = result.out.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      expect(events.at(-1)).toMatchObject({ type: 'final', text: 'earlier answer', reason: null })
    } finally { await test.ctx.fiber.dispose() }
  })
  it('rejects an explicit preset when its service is absent before submitting work', async () => {
    const test = await bench({ afterPrompt() { throw new Error('must not run') } }, { permissionMode: 'workspace-write', json: true })
    try {
      const result = await test.run()
      expect(result.code).toBe(1)
      expect(result.err).toContain('requires the permissionPresets service')
    } finally { await test.ctx.fiber.dispose() }
  })

  it('rejects an unknown preset before creating an Agent', async () => {
    const test = await bench({ afterPrompt() { throw new Error('must not run') } }, {
      permissionMode: 'missing', useStdin: true, readStdin() { throw new Error('must not read stdin') },
    })
    test.ctx.provide('permissionPresets', { resolve() { throw new Error('unknown preset') } } as never)
    try {
      const result = await test.run()
      expect(result.code).toBe(1)
      expect(result.err).toContain('unknown preset')
    } finally { await test.ctx.fiber.dispose() }
  })

  it.each([false, true])('applies the explicit CLI preset ahead of runner config (overridden=%s)', async (overridden) => {
    let selected: string | undefined
    const test = await bench({ afterPrompt(session, message) {
      expect(selected).toBe('workspace-write')
      appendTurn(session, 1, message, 'done', true)
    } }, overridden
      ? { permissionMode: 'danger-full-access', startupPermissionMode: 'workspace-write' }
      : { permissionMode: 'workspace-write' })
    test.ctx.provide('permissionPresets', { resolve() {}, set(_session: Session, name: string) { selected = name } } as never)
    try { expect(await test.run()).toMatchObject({ code: 0 }) }
    finally { await test.ctx.fiber.dispose() }
  })

  it('rejects an explicit approval policy without its service before reading stdin', async () => {
    const test = await bench({ afterPrompt() { throw new Error('must not run') } }, {
      approvalPolicy: 'never', useStdin: true, readStdin() { throw new Error('must not read stdin') },
    })
    try {
      const result = await test.run()
      expect(result.code).toBe(1)
      expect(result.err).toContain('requires the approval service')
    } finally { await test.ctx.fiber.dispose() }
  })

  it('keeps an equal explicit approval override without appending another policy event', async () => {
    let before = 0
    const test = await bench({
      before(session) { setApprovalPolicy(session, 'never'); before = session.seq },
      afterPrompt(session, message) {
        expect(session.seq).toBe(before)
        appendTurn(session, 1, message, 'done', true)
      },
    }, { approvalPolicy: 'never' })
    await test.ctx.use(ApprovalService, { policy: 'ask' })
    try { expect(await test.run()).toMatchObject({ code: 0 }) }
    finally { await test.ctx.fiber.dispose() }
  })

  it.each([false, true])('applies Auto and approval policy before submitting a user task (resume=%s)', async (resume) => {
    let selected = resume ? 'auto' : 'workspace-write'
    const test = await bench({ afterPrompt(session, message) {
      expect(selected).toBe('auto')
      expect(test.ctx.approval.overrideOf(session)).toBe('never')
      expect(message.source).toEqual({ kind: 'user' })
      appendTurn(session, 1, message, 'done', true)
    } }, {
      approvalPolicy: resume ? 'never' : 'ask',
      ...resume ? {} : { startupApprovalPolicy: 'never' },
      ...resume ? {
        sessionId: 'session-exact',
        observe: async () => ({ header: { cwd: process.cwd() }, events: [], [Symbol.dispose]() {} }),
      } : { permissionMode: 'auto' },
    })
    await test.ctx.use(ApprovalService, { policy: 'ask' })
    if (resume) await createLiveSession(test.ctx, { id: brandString<SessionId>('session-exact'), meta: { cwd: process.cwd() } })
    test.ctx.provide('permissionPresets', {
      resolve() {},
      set(session: Session, preset: string) {
        selected = preset
        setApprovalPolicy(session, 'ask')
      },
    } as never)
    try { expect(await test.run()).toMatchObject({ code: 0 }) }
    finally { await test.ctx.fiber.dispose() }
  })

  it('refuses CLI directory grants omitted by an overriding policy composition', async () => {
    const test = await bench({ afterPrompt() { throw new Error('must not run') } }, { additionalWritableRoots: ['/extra'] })
    try {
      const result = await test.run()
      expect(result.code).toBe(1)
      expect(result.err).toContain('requires the sandbox-policy row')
    }
    finally { await test.ctx.fiber.dispose() }
  })

  it.each([true, false])('requires the composed policy to contain each requested directory (included=%s)', async (included) => {
    const test = await bench({ afterPrompt(session, message) { appendTurn(session, 1, message, 'done', true) } }, { additionalWritableRoots: ['/extra'] })
    await test.ctx.use(SandboxPolicyService, { additionalWritableRoots: included ? ['/extra'] : [] })
    try { expect((await test.run()).code).toBe(included ? 0 : 1) }
    finally { await test.ctx.fiber.dispose() }
  })
  it('waits for parent awakened between idle and child observation', async () => {
    const cleanup = Promise.withResolvers<undefined>()
    const cleaning = Promise.withResolvers<undefined>()
    const finalTurn = Promise.withResolvers<undefined>()
    const parentWait = Promise.withResolvers<undefined>()
    let turns = 0
    const test = await bench({
      async afterPrompt(session, message, parent) {
        turns += 1
        if (turns === 1) {
          await test.ctx.subagents.startActivation({
            provider: 'external', label: 'work', delivery: 'parent', signal: new AbortController().signal,
            parent, prompt: [],
          })
          await cleaning.promise
          appendTurn(session, 1, message, 'waiting for child', true)
        } else {
          await finalTurn.promise
          appendTurn(session, 2, message, 'child result incorporated', true)
        }
      },
    }, {
      afterIdle: () => { if (turns === 1) cleanup.resolve(undefined) },
      onWhenIdle: () => { if (turns === 2) parentWait.resolve(undefined) },
    })
    await test.ctx.use(SubagentRuntime)
    test.ctx.subagents.registerProvider({
      name: 'external', inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
      start: async () => ({
        id: brandString<SessionId>('settlement-child'),
        result: Promise.resolve({ output: [{ type: 'text' as const, text: 'child answer' }], stopReason: 'completed' as const }),
        dispose: () => { cleaning.resolve(undefined); return cleanup.promise },
      }),
    })
    try {
      const run = test.run()
      expect(await Promise.race([run.then(() => 'exited'), parentWait.promise.then(() => 'waiting')])).toBe('waiting')
      expect(test.output().out).toBe('')
      finalTurn.resolve(undefined)
      await expect(run).resolves.toMatchObject({ code: 0, out: 'child result incorporated\n' })
    } finally {
      cleanup.resolve(undefined)
      finalTurn.resolve(undefined)
      await test.ctx.fiber.dispose()
    }
  })

  it('waits for later child batches started after settlement wakes the parent', async () => {
    const waiting = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
    const released = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
    let turns = 0
    let checks = 0
    const test = await bench({
      afterPrompt(session, message) {
        turns += 1
        appendTurn(session, turns, message, turns === 3 ? 'all children complete' : 'waiting for children', true)
      },
    })
    test.ctx.provide('subagents', {
      async waitForTreeWork(parent: Agent) {
        expect(test.ctx.agents.get(parent.id)).toBe(parent)
        const batch = checks++
        if (batch === 2) return false
        waiting[batch]!.resolve(undefined)
        await released[batch]!.promise
        parent.followup(createUserMessage({ content: [{ type: 'text', text: `child batch ${batch + 1} complete` }], source: { kind: 'user' } }))
        return true
      },
    } as never)
    const run = test.run()
    try {
      await waiting[0]!.promise
      expect(test.output().out).toBe('')
      released[0]!.resolve(undefined)
      await waiting[1]!.promise
      expect(turns).toBe(2)
      expect(test.output().order).not.toContain('exit')
      released[1]!.resolve(undefined)
      await expect(run).resolves.toMatchObject({ code: 0, out: 'all children complete\n' })
      expect(checks).toBe(3)
    } finally {
      for (const release of released) release.resolve(undefined)
      await run
      await test.ctx.fiber.dispose()
    }
  })

  it('rechecks children after a parent turn completes during the child wait', async () => {
    let turns = 0
    let checks = 0
    const test = await bench({
      afterPrompt(session, message) {
        turns += 1
        appendTurn(session, turns, message, turns === 3 ? 'all batches complete' : 'waiting for batch', true)
      },
    })
    test.ctx.provide('subagents', {
      async waitForTreeWork(parent: Agent) {
        const check = checks++
        if (check === 2) return false
        parent.followup(createUserMessage({ content: [{ type: 'text', text: 'batch complete' }], source: { kind: 'user' } }))
        await parent.whenIdle()
        // The first observation missed a released child; its parent started another batch.
        return check !== 0
      },
    } as never)
    try {
      await expect(test.run()).resolves.toMatchObject({ code: 0, out: 'all batches complete\n' })
    } finally {
      await test.ctx.fiber.dispose()
    }
  })

  it('records a fresh Session in the filesystem provider working directory', async () => {
    const cwd = '/remote/workspace'
    const test = await bench({
      before(session) { expect(session.header.cwd).toBe(cwd) },
      afterPrompt(session, message) { appendTurn(session, 1, message, 'remote answer', true) },
    }, { filesystemCwd: cwd })
    try { expect(await test.run()).toMatchObject({ code: 0, out: 'remote answer\n' }) }
    finally { await test.ctx.fiber.dispose() }
  })

  it('reports the provider cwd in its opening JSON event', async () => {
    const cwd = '/remote/workspace'
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'remote answer', true) },
    }, { filesystemCwd: cwd, json: true })
    try {
      const result = await test.run()
      expect(result.code).toBe(0)
      expect(JSON.parse(result.out.split('\n')[0] as string)).toMatchObject({ type: 'session', cwd })
    } finally { await test.ctx.fiber.dispose() }
  })

  it('resumes against the provider cwd instead of the host launch directory', async () => {
    const cwd = '/remote/workspace'
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'remote resumed', true) },
    }, {
      filesystemCwd: cwd, sessionId: 'session-exact',
      observe: async () => ({ header: { cwd, origin: 'user' }, events: [], [Symbol.dispose]() {} }),
    })
    await createLiveSession(test.ctx, { id: brandString<SessionId>('session-exact'), meta: { cwd } })
    try { expect(await test.run()).toMatchObject({ code: 0, out: 'remote resumed\n' }) }
    finally { await test.ctx.fiber.dispose() }
  })

  it('aggregates the final text across the complete idle-to-idle interval and flushes before exit', async () => {
    const test = await bench({
      before(session) {
        const setupMessage = {
          role: 'user', content: [{ type: 'text', text: 'setup' }], source: { kind: 'user' }, id: brandString<MessageId>('setup'),
        } satisfies UserMessage
        appendTurn(session, 0, setupMessage, 'pre-task noise', true)
      },
      async afterPrompt(session, message) {
        await Promise.resolve()
        appendTurn(session, 1, message, '', true)
        appendTurn(session, 2, message, 'final answer', true)
      },
    })
    const result = await test.run()
    expect(result).toEqual({
      code: 0,
      out: 'final answer\n',
      err: '',
      order: ['flush', 'exit'],
    })
    await test.ctx.fiber.dispose()
  })

  it('ignores durable inbox events before the first owned turn', async () => {
    const test = await bench({
      afterPrompt(session, message) {
        session.append('agent/inbox/spliced', {
          target: 'next-turn',
          start: 0,
          inserted: [message],
        })
        appendTurn(session, 1, message, 'answer after inbox activity', true)
      },
    })
    expect(await test.run()).toMatchObject({
      code: 0,
      out: 'answer after inbox activity\n',
      err: '',
    })
    await test.ctx.fiber.dispose()
  })

  it('waits for asynchronously appended events instead of racing Agent idleness', async () => {
    const test = await bench({
      afterPrompt: async (session, message) => {
        await new Promise(resolve => setTimeout(resolve, 5))
        appendTurn(session, 1, message, 'race-free answer', true)
      },
    })
    expect(await test.run()).toMatchObject({ code: 0, out: 'race-free answer\n', err: '' })
    await test.ctx.fiber.dispose()
  })

  it('streams reasoning before the Agent becomes idle and terminates its stderr line', async () => {
    const reasoningAppended = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const test = await bench({
      async afterPrompt(session, message, agent) {
        session.append('turn/start', { turn: 1 })
        session.append('step/start', { turn: 1, step: 1 })
        session.append('user/message', message, { surfaceOp: 'append' })
        startFrames(agent)
        emitChunk(agent, { type: 'block-start', index: 0, blockType: 'reasoning' })
        emitChunk(agent, { type: 'reasoning-delta', index: 0, text: '' })
        emitChunk(agent, { type: 'reasoning-delta', index: 0, text: 'checking the workspace' })
        emitChunk(agent, { type: 'reasoning-delta', index: 0, text: ' safely\n' })
        emitChunk(agent, { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'checking the workspace safely\n' } })
        emitChunk(agent, { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, reasoningTokens: 2 } })
        emitChunk(agent, { type: 'block-start', index: 1, blockType: 'reasoning' })
        emitChunk(agent, { type: 'reasoning-delta', index: 1, text: 'second pass\n' })
        reasoningAppended.resolve(undefined)
        await release.promise
        emitChunk(agent, { type: 'block-start', index: 2, blockType: 'text' })
        emitChunk(agent, { type: 'text-delta', index: 2, text: 'done' })
        emitChunk(agent, { type: 'block-end', index: 2, block: { type: 'text', text: 'done' } })
        session.append('assistant/message', {
          stream: [],
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'done' }],
            source: { provider: 'test-provider', model: 'test-model' },
          }),
        }, { surfaceOp: 'append' })
        session.append('step/end', { turn: 1, step: 1 })
        session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      },
    })
    const running = test.run()
    await reasoningAppended.promise
    const other = await createLiveSession(test.ctx, { id: brandString<SessionId>('headless-reasoning-other-session') })
    other.append('turn/start', { turn: 1 })
    other.append('step/start', { turn: 1, step: 1 })
    test.ctx.emit('agent/assistant-stream', {
      agent: { session: other } as Agent,
      frame: {
        type: 'chunk', attemptId: brandString<LlmAttemptId>('other'), revision: 1,
        index: 0, time: Date.now(), chunk: { type: 'reasoning-delta', index: 0, text: 'other session' },
      },
    })
    const streamed = test.output()
    release.resolve(undefined)
    const result = await running
    expect(streamed).toEqual({
      out: '',
      err: 'dsh: reasoning:\nchecking the workspace safely\nsecond pass\n',
      order: [],
    })
    expect(result).toEqual({
      code: 0,
      out: 'done\n',
      err: 'dsh: reasoning:\nchecking the workspace safely\nsecond pass\n',
      order: ['flush', 'exit'],
    })
    await test.ctx.fiber.dispose()
  })

  it('closes an unterminated reasoning line as soon as the attempt ends', async () => {
    const reasoningAppended = Promise.withResolvers<undefined>()
    const releaseEnd = Promise.withResolvers<undefined>()
    const ended = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()
    const test = await bench({
      async afterPrompt(session, message, agent) {
        session.append('turn/start', { turn: 1 })
        session.append('step/start', { turn: 1, step: 1 })
        session.append('user/message', message, { surfaceOp: 'append' })
        startFrames(agent)
        emitChunk(agent, { type: 'reasoning-delta', index: 0, text: 'unfinished reasoning' })
        reasoningAppended.resolve(undefined)
        await releaseEnd.promise
        const state = frameStates.get(agent)
        if (state === undefined) throw new Error('test Assistant frames have not started')
        agent.ctx.emit('agent/assistant-stream', {
          agent,
          frame: {
            type: 'end', attemptId: state.attemptId, revision: ++state.revision,
            index: state.index, outcome: { kind: 'abandoned' },
          },
        })
        ended.resolve(undefined)
        await finish.promise
        session.append('step/end', { turn: 1, step: 1 })
        session.append('turn/end', {
          turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } },
        })
      },
    })
    const running = test.run()
    await reasoningAppended.promise
    expect(test.output().err).toBe('dsh: reasoning:\nunfinished reasoning')

    releaseEnd.resolve(undefined)
    await ended.promise
    expect(test.output().err).toBe('dsh: reasoning:\nunfinished reasoning\n')

    finish.resolve(undefined)
    await expect(running).resolves.toMatchObject({ code: 1 })
    await test.ctx.fiber.dispose()
  })

  it('exits 1 when the final turn does not complete', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, undefined, false) },
    })
    expect(await test.run()).toMatchObject({ code: 1, out: '\n', err: '' })
    await test.ctx.fiber.dispose()
  })

  it('prints the durable model failure when the final turn ends in error', async () => {
    const test = await bench({
      afterPrompt(session, message) {
        session.append('turn/start', { turn: 1 })
        session.append('step/start', { turn: 1, step: 1 })
        session.append('user/message', message, { surfaceOp: 'append' })
        session.append('step/end', { turn: 1, step: 1 })
        session.append('turn/end', {
          turn: 1,
          reason: { kind: 'error', error: { code: 'SERVER', message: 'provider unavailable' } },
        })
      },
    })
    expect(await test.run()).toMatchObject({
      code: 1,
      out: '\n',
      err: 'dsh: SERVER: provider unavailable\n',
    })
    await test.ctx.fiber.dispose()
  })

  it('separates an unterminated reasoning prefix from the terminal model failure', async () => {
    const test = await bench({
      afterPrompt(session, message, agent) {
        session.append('turn/start', { turn: 1 })
        session.append('step/start', { turn: 1, step: 1 })
        session.append('user/message', message, { surfaceOp: 'append' })
        startFrames(agent)
        emitChunk(agent, { type: 'reasoning-delta', index: 0, text: 'trying recovery' })
        session.append('step/end', { turn: 1, step: 1 })
        session.append('turn/end', {
          turn: 1,
          reason: { kind: 'error', error: { code: 'SERVER', message: 'provider unavailable' } },
        })
      },
    })
    expect(await test.run()).toMatchObject({
      code: 1,
      out: '\n',
      err: 'dsh: reasoning:\ntrying recovery\ndsh: SERVER: provider unavailable\n',
    })
    await test.ctx.fiber.dispose()
  })

  it('exits 1 when the owned interval contains no turn', async () => {
    const test = await bench({ afterPrompt: () => {} })
    expect(await test.run()).toMatchObject({ code: 1, out: '\n', err: '' })
    await test.ctx.fiber.dispose()
  })

  it('counts only events at or after the offset captured before the task is submitted', async () => {
    let captured = false
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'answer below the offset', true) },
    }, {
      onWhenIdle(agent) {
        if (captured) return
        captured = true
        // The runner reads its first offset next, so the whole turn falls below it.
        vi.spyOn(agent.session, 'seq', 'get').mockReturnValueOnce(SessionLogOffset(1_000))
      },
    })
    expect(await test.run()).toMatchObject({ code: 1, out: '\n', err: '' })
    await test.ctx.fiber.dispose()
  })

  it('fails with the error that folding an interval event threw', async () => {
    const test = await bench({
      afterPrompt(session, message) {
        session.append('turn/start', { turn: 1 })
        session.append('assistant/message', {
          stream: [], turn: 1, step: 1,
          message: { ...createAssistantMessage({ content: [], source: { provider: 'test-provider', model: 'test-model' } }), content: [null] },
        } as never, { surfaceOp: 'append' })
        appendTurn(session, 2, message, 'later answer', true)
      },
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.out).toBe('')
    expect(result.err).toMatch(/^dsh: Cannot read properties of null/)
    await test.ctx.fiber.dispose()
  })

  it('reads the task from stdin when the invocation omits one', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'stdin answer', true) },
    }, {
      useStdin: true,
      readStdin: () => Promise.resolve('task from stdin'),
    })
    expect(await test.run()).toMatchObject({ code: 0, out: 'stdin answer\n', err: '' })
    await test.ctx.fiber.dispose()
  })

  it('rejects an empty stdin task', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      useStdin: true,
      readStdin: () => Promise.resolve('   \n'),
    })
    expect(await test.run()).toMatchObject({
      code: 1,
      err: 'dsh: a task is required, for example: dsh --profile headless "run the tests"\n',
    })
    await test.ctx.fiber.dispose()
  })

  it('reads the default process stdin when no override is installed', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'stdin')
    Object.defineProperty(process, 'stdin', {
      value: Readable.from([Buffer.from('piped'), Buffer.from(' task')]),
      configurable: true,
    })
    try {
      await expect(originalInternals.readStdin()).resolves.toBe('piped task')
    } finally {
      if (original !== undefined) Object.defineProperty(process, 'stdin', original)
    }
  })

  it('treats a bare dash positional as the stdin marker', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'dash answer', true) },
    }, {
      task: '-',
      readStdin: () => Promise.resolve('piped dash task'),
    })
    expect(await test.run()).toMatchObject({ code: 0, out: 'dash answer\n', err: '' })
    await test.ctx.fiber.dispose()
  })

  it('rejects --session-id when the query reports the id missing', async () => {
    const seen: string[] = []
    const test = await bench({
      afterPrompt(session, message) {
        seen.push(session.id)
        appendTurn(session, 1, message, 'created', true)
      },
    }, {
      sessionId: 'session-exact',
      observe: () => Promise.reject(new SessionQueryError('missing', 'SESSION_QUERY_SESSION_NOT_FOUND')),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('session "session-exact" does not exist; omit --session-id to start a new Session')
    expect(result.out).toBe('')
    expect(seen).toEqual([])
    await test.ctx.fiber.dispose()
  })

  it('rejects --session-id when persistence is not mounted', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'created', true) },
    }, {
      sessionId: 'session-exact',
      observe: () => Promise.reject(new SessionQueryError('missing', 'SESSION_QUERY_SESSION_NOT_FOUND')),
      omitPersistence: true,
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('requires the sessionPersistence service')
    expect(result.out).toBe('')
    await test.ctx.fiber.dispose()
  })

  it('rejects adopting a live Session when persistence is not mounted', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'live', true) },
    }, {
      sessionId: 'session-exact',
      prelive: true,
      omitPersistence: true,
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('requires the sessionPersistence service')
    expect(result.out).toBe('')
    await test.ctx.fiber.dispose()
  })

  it('resumes the persisted Session when the query finds it', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'resumed answer', true) },
    }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd(), origin: 'user' },
        events: [],
        [Symbol.dispose]() {},
      }),
    })
    const session = await createLiveSession(test.ctx, { id: brandString<SessionId>('session-exact'), meta: { cwd: process.cwd() } })
    const history = {
      role: 'user', content: [{ type: 'text', text: 'earlier' }], source: { kind: 'user' }, id: brandString<MessageId>('history'),
    } satisfies UserMessage
    appendTurn(session, 0, history, 'earlier answer', true)
    const before = session.seq
    expect(await test.run()).toMatchObject({ code: 0, out: 'resumed answer\n', err: '' })
    expect(session.seq).toBeGreaterThan(before)
    await test.ctx.fiber.dispose()
  })

  it.each(['test-model', 'other-model'])('restores explicit effort only for the declared route (%s)', async (savedModel) => {
    const test = await bench({
      afterPrompt(session, message, agent) {
        expect(agent.model.current()).toEqual({
          provider: 'test-provider', model: 'test-model',
          ...savedModel === 'test-model' ? { reasoningEffort: 'high' } : {},
        })
        appendTurn(session, 1, message, 'resumed answer', true)
      },
    }, {
      sessionId: 'session-effort',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd(), origin: 'user' },
        events: [],
        [Symbol.dispose]() {},
      }),
    })
    try {
      const session = await createLiveSession(test.ctx, { id: brandString<SessionId>('session-effort'), meta: { cwd: process.cwd() } })
      session.append('model/selection', { provider: 'test-provider', model: savedModel, reasoningEffort: brandString<ReasoningEffortId>('high') })
      expect(await test.run()).toMatchObject({ code: 0, out: 'resumed answer\n', err: '' })
    } finally {
      await test.ctx.fiber.dispose()
    }
  })

  it('rejects a persisted Session recorded in another working directory', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: '/somewhere/else', origin: 'user' },
        events: [],
        [Symbol.dispose]() {},
      }),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('was recorded in "/somewhere/else"')
    await test.ctx.fiber.dispose()
  })

  it('rejects a persisted Session created under an agent preset', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd(), agentPreset: 'minimal' },
        events: [],
        [Symbol.dispose]() {},
      }),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('runs under agent preset "minimal"')
    await test.ctx.fiber.dispose()
  })

  it('rejects a persisted Session that switched to an agent preset after creation', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd() },
        events: [{ type: 'agent-preset/selected', data: { agentPreset: 'minimal' } }],
        [Symbol.dispose]() {},
      }),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('runs under agent preset "minimal"')
    await test.ctx.fiber.dispose()
  })

  it('rejects a persisted Session observed without its agent preset projection', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd() },
        events: [],
        projections: undefined,
        [Symbol.dispose]() {},
      }),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('was observed without its agent preset projection')
    await test.ctx.fiber.dispose()
  })

  it('rejects --session-id when the agent preset registry is not mounted', async () => {
    const test = await bench({ afterPrompt: () => {} }, { sessionId: 'session-exact', omitPresets: true })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('requires the agentPresets service')
    await test.ctx.fiber.dispose()
  })

  it('rejects a persisted Session that recorded no working directory', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: {},
        events: [],
        [Symbol.dispose]() {},
      }),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('recorded no working directory')
    await test.ctx.fiber.dispose()
  })

  it('rejects a persisted Session owned by a subagent', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd(), origin: 'subagent' },
        events: [],
        [Symbol.dispose]() {},
      }),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('is a subagent session')
    await test.ctx.fiber.dispose()
  })

  it('requires the Session query service for an exact Session identity', async () => {
    const test = await bench({ afterPrompt: () => {} }, { sessionId: 'session-exact', omitSessionQuery: true })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('requires the sessionQuery service')
    await test.ctx.fiber.dispose()
  })

  it('requires the Session query service even when a live Agent holds the identity', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'live', true) },
    }, {
      sessionId: 'session-exact',
      prelive: true,
      omitSessionQuery: true,
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('requires the sessionQuery service')
    expect(result.out).toBe('')
    await test.ctx.fiber.dispose()
  })

  it('rejects a whitespace-only session identity from configuration', async () => {
    const test = await bench({ afterPrompt: () => {} }, { sessionId: '   ' })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('sessionId must not be blank')
    expect(result.out).toBe('')
    await test.ctx.fiber.dispose()
  })

  it('refuses a live Agent identity it cannot own exclusively', async () => {
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'live answer', true) },
    }, {
      sessionId: 'session-exact',
      prelive: true,
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('is live in this process, so the one-shot runner cannot own an exclusive run interval')
    expect(result.out).toBe('')
    await test.ctx.fiber.dispose()
  })

  it('rejects a live Agent recorded in another working directory', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      preliveMeta: { cwd: '/somewhere/else' },
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('was recorded in "/somewhere/else"')
    await test.ctx.fiber.dispose()
  })

  it('rejects a live Agent owned by a subagent', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      preliveMeta: { origin: 'subagent' },
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('is a subagent session')
    await test.ctx.fiber.dispose()
  })

  it('rejects a live Agent created under an agent preset', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      preliveMeta: { agentPreset: 'minimal' },
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('runs under agent preset "minimal"')
    await test.ctx.fiber.dispose()
  })

  it('rejects a live Agent that switched to an agent preset while blank', async () => {
    const test = await bench({
      before(session) {
        const history = {
          role: 'user', content: [{ type: 'text', text: 'earlier' }], source: { kind: 'user' }, id: brandString<MessageId>('history'),
        } satisfies UserMessage
        appendTurn(session, 0, history, 'earlier answer', true)
        selectPreset(session, 'minimal')
      },
      afterPrompt: () => {},
    }, {
      sessionId: 'session-exact',
      prelive: true,
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('runs under agent preset "minimal"')
    await test.ctx.fiber.dispose()
  })

  it('rejects a preset appended after the observation snapshot was taken', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd() },
        events: [],
        [Symbol.dispose]() {},
      }),
    })
    const session = await createLiveSession(test.ctx, { id: brandString<SessionId>('session-exact'), meta: { cwd: process.cwd() } })
    selectPreset(session, 'minimal')
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('runs under agent preset "minimal"')
    await test.ctx.fiber.dispose()
  })

  it('rejects a preset an overlay appends while the runner awaits idle', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({
        header: { cwd: process.cwd() },
        events: [],
        [Symbol.dispose]() {},
      }),
      onWhenIdle: (agent) => { selectPreset(agent.session, 'minimal') },
    })
    await createLiveSession(test.ctx, { id: brandString<SessionId>('session-exact'), meta: { cwd: process.cwd() } })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toContain('runs under agent preset "minimal"')
    expect(result.out).toBe('')
    await test.ctx.fiber.dispose()
  })

  it('bounds the error event message in --json mode', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      json: true,
      observe: () => Promise.reject(new SessionQueryError('x'.repeat(9 * 1024), 'SESSION_QUERY_CORRUPT_SESSION')),
    })
    const result = await test.run()
    const event = JSON.parse(result.out.trim()) as { message: string; truncated?: boolean }
    expect(event.truncated).toBe(true)
    expect(event.message.length).toBe(8 * 1024)
    await test.ctx.fiber.dispose()
  })

  it.each([false, true])('resumes an ordinary fork with historical parent metadata: %s', async (legacy) => {
    const header = { cwd: process.cwd(), ...(legacy ? { parentSession: brandString<SessionId>('parent-1') } : {}) }
    const test = await bench({
      afterPrompt(session, message) { appendTurn(session, 1, message, 'fork resumed', true) },
    }, {
      sessionId: 'session-exact',
      observe: () => Promise.resolve({ header, events: [], [Symbol.dispose]() {} }),
    })
    try {
      const session = await createLiveSession(test.ctx, {
        id: brandString<SessionId>('session-exact'),
        seed: [], inheritedEventCount: SessionLogOffset(0), meta: { ...header, isSeeded: true },
      })
      expect(await test.run()).toMatchObject({ code: 0, out: 'fork resumed\n', err: '' })
      expect(session.header.parentSession).toBe(header.parentSession)
    } finally {
      await test.ctx.fiber.dispose()
    }
  })

  it('propagates a Session query failure that is not a missing log', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      sessionId: 'session-exact',
      observe: () => Promise.reject(new SessionQueryError('log is corrupt', 'SESSION_QUERY_CORRUPT_SESSION')),
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(result.err).toBe('dsh: log is corrupt\n')
    await test.ctx.fiber.dispose()
  })

  it('projects the run as ordered newline-delimited events in --json mode', async () => {
    const test = await bench({
      afterPrompt(session, message, agent) {
        session.append('turn/start', { turn: 1 })
        session.append('step/start', { turn: 1, step: 1 })
        session.append('user/message', message, { surfaceOp: 'append' })
        startFrames(agent)
        // A live attempt that never commits must not reach the projection.
        emitChunk(agent, { type: 'reasoning-delta', index: 0, text: 'discarded attempt' })
        emitChunk(agent, { type: 'text-delta', index: 0, text: 'discarded answer' })
        session.append('assistant/message', {
          stream: [],
          turn: 1,
          step: 1,
          usage: { inputTokens: 3, outputTokens: 4 },
          message: createAssistantMessage({
            content: [
              { type: 'reasoning', text: 'thinking hard' },
              { type: 'text', text: 'answer' },
              { type: 'tool-call', id: brandString<ToolCallId>('call-1'), name: 'bash', arguments: '{"command":"ls"}' },
            ],
            source: { provider: 'test-provider', model: 'test-model' },
          }),
        }, { surfaceOp: 'append' })
        session.append('tool/call', {
          turn: 1, step: 1, callId: brandString<ToolCallId>('call-1'), name: 'bash', arguments: '{"command":"ls"}',
        })
        session.append('tool/result', {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            callId: brandString<ToolCallId>('call-1'),
            content: [{ type: 'text', text: 'a.txt' }],
            isError: false,
          }),
        }, { surfaceOp: 'append' })
        session.append('step/end', { turn: 1, step: 1 })
        session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      },
    }, { json: true })
    const result = await test.run()
    const events = result.out.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    expect(events.map(event => event.type)).toEqual([
      'session', 'status', 'status', 'thinking', 'text',
      'tool_call', 'tool_result', 'status', 'status', 'final',
    ])
    expect(events[0]).toMatchObject({ type: 'session', cwd: process.cwd() })
    expect(typeof events[0]?.sessionId).toBe('string')
    expect(events[1]).toMatchObject({ type: 'status', phase: 'turn_start', turn: 1 })
    expect(events[3]).toMatchObject({ type: 'thinking', text: 'thinking hard' })
    expect(events[4]).toMatchObject({ type: 'text', text: 'answer' })
    expect(result.out).not.toContain('discarded')
    expect(events[5]).toMatchObject({ type: 'tool_call', callId: 'call-1', tool: 'bash', input: { command: 'ls' } })
    expect(events[6]).toMatchObject({ type: 'tool_result', callId: 'call-1', status: 'completed', result: 'a.txt' })
    expect(events[7]).toMatchObject({ type: 'status', phase: 'step_end', usage: { inputTokens: 3, outputTokens: 4 } })
    expect(events[8]).toMatchObject({ type: 'status', phase: 'turn_end', reason: { kind: 'completed' } })
    expect(events[9]).toMatchObject({ type: 'final', text: 'answer' })
    expect(result.err).toBe('')
    expect(result.code).toBe(0)
    await test.ctx.fiber.dispose()
  })

  it('reports a direct failure as an error event in --json mode', async () => {
    const test = await bench({ afterPrompt: () => {} }, {
      useStdin: true,
      readStdin: () => Promise.resolve(''),
      json: true,
    })
    const result = await test.run()
    expect(result.code).toBe(1)
    expect(JSON.parse(result.out.trim())).toMatchObject({ type: 'error' })
    expect(result.err).toContain('a task is required')
    await test.ctx.fiber.dispose()
  })

  it('reports a direct Agent creation failure', async () => {
    const ctx = new Context()
    let err = ''
    internals.stdout = { write: () => true }
    internals.stderr = { write: (chunk: string) => { err += chunk; return true } }
    const exited = new Promise<number>((resolve) => {
      ctx.provide('appExit', resolve)
    })
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'p', model: 'm' }) } as never)
    ctx.provide('sessions', { flush: () => Promise.resolve(true) } as never)
    ctx.provide('agents', { create: () => Promise.reject(new Error('factory exploded')) } as never)
    apply(ctx, { task: 't' })
    expect(await exited).toBe(1)
    expect(err).toBe('dsh: factory exploded\n')
    await ctx.fiber.dispose()
  })

  it('stringifies a non-Error Agent creation failure', async () => {
    const ctx = new Context()
    let err = ''
    internals.stdout = { write: () => true }
    internals.stderr = { write: (chunk: string) => { err += chunk; return true } }
    const exited = new Promise<number>((resolve) => {
      ctx.provide('appExit', resolve)
    })
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'p', model: 'm' }) } as never)
    ctx.provide('sessions', { flush: () => Promise.resolve(true) } as never)
    const rejected = {
      then(_resolve: (value: never) => void, reject: (reason: unknown) => void): void {
        reject('factory exploded')
      },
    }
    ctx.provide('agents', { create: () => rejected } as never)
    apply(ctx, { task: 't' })
    expect(await exited).toBe(1)
    expect(err).toBe('dsh: factory exploded\n')
    await ctx.fiber.dispose()
  })

  it.each(['unloading', 'disposed'])('abandons a run when the tree is %s during Loader settlement', async (state) => {
    const ctx = new Context()
    const exit = vi.fn()
    const create = vi.fn()
    const currentSelection = vi.fn(() => ({ provider: 'p', model: 'm' }))
    internals.stdout = { write: () => true }
    internals.stderr = { write: () => true }
    ctx.provide('appExit', exit)
    const settlement = Promise.withResolvers<undefined>()
    const wait = vi.fn(() => settlement.promise)
    ctx.provide('loader', { await: wait } as never)
    await ctx.use(async (group: Context) => {
      await group.use((child: Context) => {
        child.provide('agentDefaultModel', { currentSelection } as never)
        child.provide('sessions', {} as never)
        child.provide('agents', { create } as never)
      })
      await group.use({ apply, inject, Config }, { task: 't' })
    })
    expect(wait).toHaveBeenCalledOnce()
    const disposing = ctx.fiber.dispose()
    if (state === 'disposed') await disposing
    settlement.resolve(undefined)
    await disposing
    expect(currentSelection).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })

  it('abandons a run whose dependency unloads in the tick that settles the Loader', async () => {
    const ctx = new Context()
    const exit = vi.fn()
    const create = vi.fn()
    const currentSelection = vi.fn(() => ({ provider: 'p', model: 'm' }))
    internals.stdout = { write: () => true }
    internals.stderr = { write: () => true }
    ctx.provide('appExit', exit)
    const settlement = Promise.withResolvers<undefined>()
    ctx.provide('loader', { await: () => settlement.promise } as never)
    ctx.provide('sessions', {} as never)
    ctx.provide('agents', { create } as never)
    const model = ctx.use((child: Context) => { child.provide('agentDefaultModel', { currentSelection } as never) })
    await model
    const runner = ctx.use({ apply, inject, Config }, { task: 't' })
    await runner
    settlement.resolve(undefined)
    const disposing = model.dispose()
    await disposing
    await runner.dispose()
    expect(currentSelection).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })

  it.each(['stdin', 'resolve', 'create', 'observeSession', 'resume', 'whenIdle'])(
    'stops startup when the tree unloads during %s', async (stage) => {
      const ctx = new Context()
      const entered = Promise.withResolvers<undefined>()
      const release = Promise.withResolvers<undefined>()
      const calls: string[] = []
      function step<T>(name: string, value: T): Promise<T> {
        calls.push(name)
        if (stage !== name) return Promise.resolve(value)
        entered.resolve(undefined)
        return release.promise.then(() => value)
      }
      const cwd = process.cwd()
      const header = { cwd }
      const close = vi.fn()
      const agent = {
        ctx, session: { header, seq: 0 },
        whenIdle: () => step('whenIdle', undefined),
        followup: () => calls.push('followup'),
      }
      const adopting = stage === 'observeSession' || stage === 'resume'
      internals.readStdin = () => step('stdin', 'task')
      internals.stderr = { write: (message: string) => calls.push(message) }
      ctx.provide('appExit', () => { calls.push('exit') })
      ctx.provide('agentDefaultModel', {
        currentSelection() { calls.push('currentSelection'); return { provider: 'p', model: 'm' } },
      } as never)
      ctx.provide('sessions', {} as never)
      ctx.provide('fs', { resolve: () => step('resolve', cwd), processPath: () => cwd } as never)
      ctx.provide('permissionPresets', { resolve() {}, set() { calls.push('set') } } as never)
      ctx.provide('agents', {
        get: () => undefined,
        create: () => step('create', { agent }),
        resume: () => step('resume', { agent }),
      } as never)
      ctx.provide('sessionPersistence', {} as never)
      ctx.provide('sessionQuery', {
        observeSession: () => step('observeSession', {
          header, projections: { values: { agentPreset: null } }, [Symbol.dispose]: close,
        }),
      } as never)
      ctx.provide('agentPresets', {
        presetForSession: () => { calls.push('presetForSession'); return null },
      } as never)
      await ctx.use({ apply, inject, Config }, {
        permissionMode: 'workspace-write',
        ...adopting ? { sessionId: 'session-exact' } : {},
      })
      await entered.promise
      const before = [...calls]
      const disposing = ctx.fiber.dispose()
      release.resolve(undefined)
      await disposing
      expect(calls).toEqual(before)
      expect(close).toHaveBeenCalledTimes(adopting ? 1 : 0)
    },
  )

  it.each(['create', 'resume'])('stays silent when Agent %s rejects because the tree unloads', async (stage) => {
    const ctx = new Context()
    const entered = Promise.withResolvers<undefined>()
    const settled = Promise.withResolvers<never>()
    const calls: string[] = []
    const cwd = process.cwd()
    const header = { cwd }
    const setup = (): Promise<never> => { entered.resolve(undefined); return settled.promise }
    internals.readStdin = () => Promise.resolve('task')
    internals.stdout = { write: (message: string) => calls.push(message) }
    internals.stderr = { write: (message: string) => calls.push(message) }
    ctx.provide('appExit', () => { calls.push('exit') })
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'p', model: 'm' }) } as never)
    ctx.provide('sessions', {} as never)
    ctx.provide('permissionPresets', { resolve() {}, set() {} } as never)
    ctx.provide('agents', { get: () => undefined, create: setup, resume: setup } as never)
    ctx.provide('sessionPersistence', {} as never)
    ctx.provide('sessionQuery', {
      observeSession: () => Promise.resolve({
        header, projections: { values: { agentPreset: null } }, [Symbol.dispose]: () => {},
      }),
    } as never)
    ctx.provide('agentPresets', { presetForSession: () => null } as never)
    await ctx.use({ apply, inject, Config }, {
      permissionMode: 'workspace-write',
      ...stage === 'resume' ? { sessionId: 'session-exact' } : {},
    })
    await entered.promise
    const disposing = ctx.fiber.dispose()
    settled.reject(new Error('setup aborted'))
    await disposing
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(calls).toEqual([])
  })

  it('does not submit a task when applying its permission preset starts shutdown', async () => {
    const afterPrompt = vi.fn()
    const { ctx } = await bench({ afterPrompt })
    const exit = vi.fn()
    ctx.provide('appExit', exit)
    const disposed = Promise.withResolvers<undefined>()
    ctx.provide('permissionPresets', {
      resolve() {},
      set() { void ctx.fiber.dispose().then(() => { disposed.resolve(undefined) }, disposed.reject) },
    } as never)
    apply(ctx, { task: 'task', permissionMode: 'workspace-write' })
    await disposed.promise
    expect(afterPrompt).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })

  it('fails loud without the launcher-provided exit request', () => {
    const ctx = new Context()
    expect(() => { apply(ctx, { task: 't' }) }).toThrow('must provide ctx.appExit')
  })

  it('validates config: the task and run options are optional', () => {
    expect(new Config({})).toEqual({})
    expect(new Config({ task: 'x', sessionId: 'session-x', json: true }))
      .toEqual({ task: 'x', sessionId: 'session-x', json: true })
  })
})
