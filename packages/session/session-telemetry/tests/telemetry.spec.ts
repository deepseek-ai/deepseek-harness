/**
 * Coordinator semantics against a bare fake backend — the RFC's named unit
 * tier for the seam: adoption (fresh, seeded, re-adoption via the handoff
 * cursor), lifecycle-suffix replay, deep-copy isolation, turn-latency and
 * dispose-ordering pins, failure containment, and the `agent/error` relay.
 */
import {
  prepareStoredSession,
  createLiveSession,
  createUnpublishedSession,
  MemorySessionDataService,
  replaySessionFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createToolResultMessage, createUserMessage, type ReasoningEffortId, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  buildForkSeed,
  buildSessionHeader,
  SESSION_FORMAT_VERSION,
  type SessionId,
  SessionLogOffset,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  SessionTelemetryCoordinator,
  type SessionTelemetrySink,
  type SessionTelemetryCapture,
  type SessionTelemetryRecord,
} from '../src/index.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Test-only merged event proving unknown types flow through unchanged.
     * @mode emit
     * @param payload - opaque test payload
     */
    'telemetry-test/opaque': { payload: { nested: string[] } }
  }
}

class FakeBackend implements SessionTelemetrySink {
  records: SessionTelemetryRecord[] = []
  calls: string[] = []
  emitError: Error | undefined
  rejectSeq: number | undefined
  shutdownError: Error | undefined
  shutdownResolved = false

  emit(record: SessionTelemetryRecord): void {
    if (this.emitError) throw this.emitError
    if (this.rejectSeq !== undefined && record.attributes['event.seq'] === this.rejectSeq) {
      throw new Error(`backend rejected seq ${this.rejectSeq}`)
    }
    this.records.push(record)
    this.calls.push(`emit:${String(record.attributes['event.seq'] ?? record.attributes['telemetry.op'])}`)
  }

  flush = vi.fn()

  async shutdown(): Promise<void> {
    this.calls.push('shutdown')
    await new Promise(resolve => setTimeout(resolve, 5))
    if (this.shutdownError) throw this.shutdownError
    this.shutdownResolved = true
  }

  ledger(): SessionTelemetryRecord[] {
    return this.records.filter(r => r.channel === 'ledger')
  }
}

async function setup(
  backend: FakeBackend = new FakeBackend(),
  capture: SessionTelemetryCapture = 'live',
) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  let coordinator!: SessionTelemetryCoordinator
  const fiber = await ctx.plugin({
    name: 'fake-telemetry',
    inject: ['sessions'],
    apply: (inner: Context) => {
      coordinator = new SessionTelemetryCoordinator(inner, backend, { capture })
    },
  })
  return { ctx, backend, coordinator, fiber }
}

async function liveSession(ctx: Context, id = `s-${Math.random().toString(36).slice(2)}`): Promise<SessionInterface> {
  return await createLiveSession(ctx, { id: brandString<SessionId>(id), meta: {} })
}

function appendTurn(session: SessionInterface): void {
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

function appendAssistantMessage(
  session: SessionInterface,
  turn: number,
  step: number,
  texts: readonly string[],
  time0 = 100,
): void {
  session.append('assistant/message', {
    turn,
    step,
    message: createAssistantMessage({
      content: [{ type: 'text', text: texts.join('') }],
      source: { provider: 'mock', model: 'mock' },
    }),
    stream: [
      { type: 'text-chunks', time0, index: 0, dt: texts.slice(1).map(() => 5), texts: [...texts] },
      { type: 'chunk', time: time0 + Math.max(0, texts.length - 1) * 5, chunk: { type: 'finish', reason: { kind: 'stop' } } },
    ],
  }, { surfaceOp: 'append' })
}

describe('SessionTelemetryCoordinator capture', () => {
  it('hands every appended event over with envelope identity and cloned body', async () => {
    const { ctx, backend } = await setup()
    const session = await liveSession(ctx, 'cap')
    appendTurn(session)

    const start = backend.ledger()[0]!
    const message = backend.ledger()[1]!
    expect(start.attributes).toMatchObject({
      'session.id': 'cap',
      'session.format_version': SESSION_FORMAT_VERSION,
      'event.type': 'turn/start',
      'event.seq': 0,
    })
    expect(start.time).toBe(session.snapshotEvents()[0]!.time)
    expect(start.severity).toBe('info')
    expect(message.attributes['event.seq']).toBe(1)
    // Deep-copy isolation: mutating the handed-off body never reaches the log.
    ;(message.body as { content: { text: string }[] }).content[0]!.text = 'tampered'
    const logged = session.snapshotEvents()[1] as SessionEvent<'user/message'>
    expect(logged.data.content[0]).toMatchObject({ text: 'hello' })
    expect(message.sourceEvent?.sessionId).toBe(session.id)
    expect(message.sourceEvent?.envelope).not.toHaveProperty('data')
    expect(message.sourceEvent?.envelope).toMatchObject({ seq: logged.seq, time: logged.time, type: logged.type, surfaceOp: 'append' })
    expect(message.sourceEvent?.envelope).not.toBe(logged)
    message.sourceEvent!.envelope.time = 0
    expect(logged.time).not.toBe(0)
  })

  it('captures a live request header without replaying previously withheld events', async () => {
    const { ctx, backend } = await setup()
    try {
      const session = await liveSession(ctx, 'live-header')
      const disposeRule = ctx.on('session-telemetry/record', () => {
        throw new Error('withheld')
      })
      session.append('turn/start', { turn: 1 })
      disposeRule()
      session.append('request/header', {
        header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial',
      })
      expect(backend.ledger().map(record => record.attributes['event.type'])).toEqual(['request/header'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('stamps header facts on every record when present', async () => {
    const { ctx, backend } = await setup()
    const parent = brandString<SessionId>('parent')
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('child'), meta: {
      cwd: '/tmp/proj', parentSession: parent, origin: 'subagent', delegationDepth: 2, agentPreset: 'standard',
    } })
    appendTurn(session)
    for (const record of backend.ledger()) {
      expect(record.attributes['session.format_version']).toBe(SESSION_FORMAT_VERSION)
      expect(record.attributes['session.cwd']).toBe('/tmp/proj')
      expect(record.attributes['session.parent_id']).toBe('parent')
      expect(record.attributes['session.created_at']).toBe(session.header.createdAt)
      expect(record.attributes['session.origin']).toBe('subagent')
      expect(record.attributes['session.delegation_depth']).toBe(2)
      expect(record.attributes['session.agent_preset']).toBe('standard')
    }
  })

  it('omits optional header facts the header does not record', async () => {
    const { ctx, backend } = await setup()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('plain') })
    appendTurn(session)
    for (const record of backend.ledger()) {
      expect(record.attributes['session.created_at']).toBe(session.header.createdAt)
      expect(record.attributes).not.toHaveProperty('session.origin')
      expect(record.attributes).not.toHaveProperty('session.delegation_depth')
      expect(record.attributes).not.toHaveProperty('session.agent_preset')
    }
  })

  it('stamps the route in force at each record and omits it before the first header', async () => {
    const { ctx, backend } = await setup()
    const session = await liveSession(ctx, 'route-facts')
    appendTurn(session)
    session.append('request/header', {
      header: {
        config: { provider: 'mock', model: 'first-model', reasoningEffort: brandString<ReasoningEffortId>('high') },
      },
      reason: 'initial',
    })
    session.append('turn/start', { turn: 2 })
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'second-model' } },
      reason: 'change',
    })
    const routeOf = (index: number): Record<string, unknown> => {
      const attributes = backend.ledger()[index]?.attributes ?? {}
      return {
        ...attributes['model_name'] === undefined ? {} : { model_name: attributes['model_name'] },
        ...attributes['thinking_effort'] === undefined ? {} : { thinking_effort: attributes['thinking_effort'] },
      }
    }
    // Events before the first header carry no route fact at all.
    expect(routeOf(0)).toEqual({})
    expect(routeOf(backend.ledger().length - 3)).toEqual({ model_name: 'first-model', thinking_effort: 'high' })
    expect(routeOf(backend.ledger().length - 2)).toEqual({ model_name: 'first-model', thinking_effort: 'high' })
    // A header without an effort leaves the previous effort unstated rather than stale.
    expect(routeOf(backend.ledger().length - 1)).toEqual({ model_name: 'second-model' })
    // An adapter-supplied effort still ran, so the record reports that effective value.
    session.append('request/header', {
      header: {
        config: { provider: 'mock', model: 'third-model', reasoningEffort: brandString<ReasoningEffortId>('low') },
        adapterDefaults: { reasoningEffort: true },
      },
      reason: 'change',
    })
    expect(routeOf(backend.ledger().length - 1)).toEqual({ model_name: 'third-model', thinking_effort: 'low' })
  })

  it('reports the preset in force, falling back to the creation-time header value', async () => {
    const { ctx, backend } = await setup()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('preset-facts'), meta: { agentPreset: 'standard' } })
    appendTurn(session)
    const preset = (): unknown => backend.ledger().at(-1)?.attributes['session.agent_preset']
    expect(preset()).toBe('standard')
    session.append('agent-preset/selected', { agentPreset: 'reviewer' })
    expect(preset()).toBe('reviewer')
  })

  it('maps outcome flags to severity, unknown types falling through as info', async () => {
    const { ctx, backend } = await setup()
    const session = await liveSession(ctx)
    session.append('turn/start', { turn: 1 })
    session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId: 'c1' as never,
        content: [],
        isError: true,
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId: 'c2' as never,
        content: [],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    session.append('telemetry-test/opaque', { payload: { nested: [] } })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } } })
    const severities = backend.ledger().map(r => [r.attributes['event.type'], r.severity])
    expect(severities).toEqual([
      ['turn/start', 'info'],
      ['tool/result', 'error'],
      ['tool/result', 'info'],
      ['telemetry-test/opaque', 'info'],
      ['turn/end', 'error'],
    ])
  })

  it('passes unknown merged event types through unchanged', async () => {
    const { ctx, backend } = await setup()
    const session = await liveSession(ctx)
    session.append('telemetry-test/opaque', { payload: { nested: ['a', 'b'] } })
    const record = backend.ledger()[0]!
    expect(record.attributes['event.type']).toBe('telemetry-test/opaque')
    expect(record.severity).toBe('info')
    expect(record.body).toEqual({ payload: { nested: ['a', 'b'] } })
  })

  it('ships every assistant stream in canonical order with its complete body', async () => {
    const { ctx, backend } = await setup()
    const a = await liveSession(ctx, 'a')
    const b = await liveSession(ctx, 'b')
    appendAssistantMessage(a, 1, 1, ['a11-first', 'a11-second'], 110)
    appendAssistantMessage(a, 1, 2, ['a12-first'], 120)
    appendAssistantMessage(b, 1, 1, ['b11-first', 'b11-second'], 210)
    const shipped = backend.ledger().map(r => [
      r.attributes['session.id'],
      r.attributes['event.seq'],
      (r.body as SessionEvent<'assistant/message'>['data']).stream,
    ])
    expect(shipped).toEqual([
      ['a', 0, [
        { type: 'text-chunks', time0: 110, index: 0, dt: [5], texts: ['a11-first', 'a11-second'] },
        { type: 'chunk', time: 115, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ]],
      ['a', 1, [
        { type: 'text-chunks', time0: 120, index: 0, dt: [], texts: ['a12-first'] },
        { type: 'chunk', time: 120, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ]],
      ['b', 0, [
        { type: 'text-chunks', time0: 210, index: 0, dt: [5], texts: ['b11-first', 'b11-second'] },
        { type: 'chunk', time: 215, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ]],
    ])
  })
})

describe('SessionTelemetryCoordinator on-demand capture', () => {
  it('captures one canonical-log prefix at a time without following later events', async () => {
    const { ctx, backend, coordinator } = await setup(new FakeBackend(), 'on-demand')
    const session = await liveSession(ctx, 'on-demand-prefix')
    appendTurn(session)
    appendAssistantMessage(session, 1, 1, ['first'], 100)
    const firstBoundary = session.snapshotEvents()[2]!.seq
    appendAssistantMessage(session, 1, 2, ['second'], 200)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(backend.records).toEqual([])

    coordinator.captureSession(session, firstBoundary)
    expect(backend.ledger().map(record => record.attributes['event.type'])).toEqual([
      'turn/start',
      'user/message',
      'assistant/message',
    ])
    expect(backend.ledger().map(record => record.attributes['event.seq'])).toEqual([0, 1, 2])
    expect(backend.ledger()[2]!.body).toMatchObject({
      stream: [
        { type: 'text-chunks', time0: 100, index: 0, dt: [], texts: ['first'] },
        { type: 'chunk', time: 100, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    })

    expect(backend.ledger()).toHaveLength(3)
    coordinator.captureSession(session)
    coordinator.captureSession(session)
    expect(backend.ledger().map(record => record.attributes['event.type'])).toEqual([
      'turn/start',
      'user/message',
      'assistant/message',
      'assistant/message',
      'turn/end',
    ])
    expect(backend.ledger().map(record => record.attributes['event.seq'])).toEqual([0, 1, 2, 3, 4])
    expect(backend.ledger()[3]!.body).toMatchObject({
      stream: [
        { type: 'text-chunks', time0: 200, index: 0, dt: [], texts: ['second'] },
        { type: 'chunk', time: 200, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    })
  })

  it('includes inherited history only when explicitly requested, through the exact sequence', async () => {
    const ctx = new Context()
    const backend = new FakeBackend()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(MemorySessionDataService)
      let coordinator!: SessionTelemetryCoordinator
      await ctx.plugin({
        name: 'history-telemetry',
        inject: ['sessions'],
        apply: (inner: Context) => {
          coordinator = new SessionTelemetryCoordinator(inner, backend, {
            capture: 'on-demand', includeHistory: true,
          })
        },
      })
      const parent = await liveSession(ctx, 'history-parent')
      appendTurn(parent)
      const events = parent.snapshotEvents()
      const cut = events.at(-1)!.seq
      const child = await createLiveSession(ctx, {
        id: brandString<SessionId>('history-child'),
        seed: buildForkSeed(events, cut),
        inheritedEventCount: SessionLogOffset(cut + 1),
        meta: { isSeeded: true },
      })
      const boundary = child.snapshotEvents().at(-1)!
      child.append('turn/start', { turn: 2 })
      expect(backend.records).toEqual([])
      coordinator.captureSession(child, boundary.seq)
      coordinator.captureSession(child, boundary.seq)
      expect(backend.ledger().map(record => record.attributes['event.seq'])).toEqual([0, 1, 2, 3])
      expect(backend.ledger().at(-1)?.attributes['event.seq']).toBe(boundary.seq)
      expect(backend.ledger().every(record => record.attributes['session.id'] === child.id)).toBe(true)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('runs the currently mounted redaction policy during canonical-log capture', async () => {
    const { ctx, backend, coordinator } = await setup(new FakeBackend(), 'on-demand')
    const session = await liveSession(ctx, 'on-demand-redacted')
    session.append('turn/start', { turn: 1 })
    const disposeRule = ctx.on('session-telemetry/record', (_record, next) => ({
      ...next(),
      body: { scrubbed: true },
    }))

    coordinator.captureSession(session)
    expect(backend.ledger()[0]!.body).toEqual({ scrubbed: true })
    disposeRule()

    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    coordinator.captureSession(session)
    expect(backend.ledger()[1]!.body).toEqual({ turn: 1, reason: { kind: 'completed' } })
  })

  it('contains each backend failure independently while replaying a prefix', async () => {
    const backend = new FakeBackend()
    backend.rejectSeq = 1
    const { ctx, coordinator } = await setup(backend, 'on-demand')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const session = await liveSession(ctx, 'on-demand-failure')
    appendTurn(session)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    coordinator.captureSession(session)
    expect(backend.ledger().map(record => record.attributes['event.seq'])).toEqual([0, 2])
    expect(warn).toHaveBeenCalled()
  })

  it('captures a pending prefix after coordinator reload without retained records', async () => {
    const first = new FakeBackend()
    const { ctx, fiber } = await setup(first, 'on-demand')
    const session = await liveSession(ctx, 'on-demand-reload')
    session.append('turn/start', { turn: 1 })
    await fiber.dispose()
    expect(first.records).toEqual([])

    const second = new FakeBackend()
    let coordinator!: SessionTelemetryCoordinator
    await ctx.plugin({
      name: 'fake-telemetry-after-on-demand-reload',
      inject: ['sessions'],
      apply: (inner: Context) => {
        coordinator = new SessionTelemetryCoordinator(inner, second, { capture: 'on-demand' })
      },
    })
    coordinator.captureSession(session)
    expect(second.ledger().map(record => record.attributes['event.seq'])).toEqual([0])
  })

  it('registers no continuous capture, flush, or ops listeners', async () => {
    const { ctx, backend, coordinator, fiber } = await setup(new FakeBackend(), 'on-demand')
    const redact = vi.fn((_record: SessionTelemetryRecord, next: () => SessionTelemetryRecord) => next())
    ctx.on('session-telemetry/record', redact)
    const session = await liveSession(ctx, 'on-demand-ledger-only')
    session.append('turn/start', { turn: 1 })
    await ctx.parallel('session/flush', session)
    const agent = { id: 'agent-1', session } as Agent
    ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new Error('local only') })
    expect(backend.flush).not.toHaveBeenCalled()
    expect(backend.records).toEqual([])
    expect(redact).not.toHaveBeenCalled()

    coordinator.captureSession(session)
    expect(redact).toHaveBeenCalledTimes(1)
    await fiber.dispose()
    expect(backend.records.map(record => record.channel)).toEqual(['ledger'])
  })
})

describe('SessionTelemetryCoordinator adoption', () => {
  it.each([
    { capture: 'live', includeHistory: false },
    { capture: 'on-demand', includeHistory: false },
    { capture: 'live', includeHistory: true },
    { capture: 'on-demand', includeHistory: true },
  ] as const)('restores a seeded Session with $capture capture and includeHistory=$includeHistory', async (options) => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(MemorySessionDataService)
      const parent = await liveSession(ctx, 'cold-parent')
      appendTurn(parent)
      parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const events = parent.snapshotEvents()
      const cut = events.at(-1)!.seq
      const child = await createLiveSession(ctx, {
        id: brandString<SessionId>('cold-child'),
        seed: buildForkSeed(events, cut),
        inheritedEventCount: SessionLogOffset(cut + 1),
        meta: { isSeeded: true },
      })
      child.append('turn/start', { turn: 2 })
      child.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
      const resumedId = brandString<SessionId>('restored-child')
      const resumed = replaySessionFixture(ctx, {
        id: resumedId, events: child.snapshotEvents(), header: { ...child.header, id: resumedId },
        inheritedEventCount: child.inheritedEventCount, eventState: 'shared-frozen',
      })
      const backend = new FakeBackend()
      let coordinator!: SessionTelemetryCoordinator
      await ctx.plugin({
        name: 'seeded-resume-telemetry', inject: ['sessions'],
        apply: (inner: Context) => { coordinator = new SessionTelemetryCoordinator(inner, backend, options) },
      })
      ctx.sessions.enter(resumed)
      ctx.sessions.announce(resumed)
      const expected = resumed.snapshotEvents().slice(options.includeHistory ? 0 : resumed.firstLiveSeq)
      const captured = () => backend.ledger().filter(record => record.attributes['session.id'] === resumedId)
      expect(captured().map(record => record.attributes['event.seq']))
        .toEqual(options.capture === 'live' ? expected.map(event => event.seq) : [])
      coordinator.captureSession(resumed)
      coordinator.captureSession(resumed)
      expect(captured().map(record => record.attributes['event.seq'])).toEqual(expected.map(event => event.seq))
      expect(expected.at(-1)?.type).toBe('session/end-seed')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['live', 'on-demand'] as const)('captures the child-owned fork marker and closers in %s mode', async (capture) => {
    const { ctx, backend, coordinator, fiber } = await setup(new FakeBackend(), capture)
    try {
      const parent = await liveSession(ctx, 'fork-parent')
      appendTurn(parent)
      parent.append('step/start', { turn: 1, step: 1 })
      parent.append('assistant/message', {
        turn: 1, step: 1, stream: [],
        message: createAssistantMessage({
          content: [{ type: 'tool-call', id: brandString<ToolCallId>('fork-call'), name: 'bash', arguments: '{}' }],
          source: { provider: 'mock', model: 'mock' },
        }),
      }, { surfaceOp: 'append' })
      parent.append('tool/call', {
        turn: 1, step: 1, callId: brandString<ToolCallId>('fork-call'), name: 'bash', arguments: '{}',
      })
      const events = parent.snapshotEvents()
      const cut = events.at(-1)!.seq
      const child = await createLiveSession(ctx, {
        id: brandString<SessionId>('fork-child'),
        seed: buildForkSeed(events, cut),
        inheritedEventCount: SessionLogOffset(cut + 1),
        meta: { isSeeded: true },
      })
      const ownEvents = child.snapshotEvents().slice(child.inheritedEventCount)
      expect(ownEvents.map(event => event.type)).toEqual([
        'session/end-seed', 'tool/result', 'step/end', 'turn/end',
      ])
      expect(child.firstLiveSeq).toBe(child.inheritedEventCount + ownEvents.length)
      const captured = () => backend.ledger().filter(record => record.attributes['session.id'] === child.id)
      expect(captured().map(record => record.attributes['event.seq']))
        .toEqual(capture === 'live' ? ownEvents.map(event => event.seq) : [])

      coordinator.captureSession(child)
      coordinator.captureSession(child)
      expect(captured().map(record => record.attributes['event.seq'])).toEqual(ownEvents.map(event => event.seq))
      expect(captured().map(record => record.body)).toEqual(ownEvents.map(event => event.data))

      await fiber.dispose()
      const second = new FakeBackend()
      let reloaded!: SessionTelemetryCoordinator
      await ctx.plugin({
        name: 'fork-telemetry-reloaded',
        inject: ['sessions'],
        apply: (inner: Context) => {
          reloaded = new SessionTelemetryCoordinator(inner, second, { capture })
        },
      })
      reloaded.captureSession(child)
      expect(second.ledger()).toEqual([])
      const next = child.append('turn/start', { turn: 2 })
      reloaded.captureSession(child)
      expect(second.ledger().map(record => record.attributes['event.seq'])).toEqual([next.seq])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('replays a new fork object from its constructor boundary without its inherited prefix', async () => {
    const backend = new FakeBackend()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const parent = await liveSession(ctx, 'seed-parent')
    appendTurn(parent)
    await ctx.plugin({
      name: 'fake-telemetry',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, backend),
    })
    const child = await createLiveSession(ctx, { id: brandString<SessionId>('seeded'), seed: [...parent.snapshotEvents()], meta: {} })
    child.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const seqs = backend.ledger().map(r => [r.attributes['session.id'], r.attributes['event.seq']])
    expect(seqs).toEqual(expect.arrayContaining([['seed-parent', 0], ['seed-parent', 1]]))
    expect(seqs.filter(([id]) => id === 'seeded')).toEqual([
      ['seeded', 2],
      ['seeded', 3],
    ])
  })

  it('replays a restored post-migration Session from its constructor boundary', async () => {
    const backend = new FakeBackend()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const donor = await createUnpublishedSession(ctx, { id: brandString<SessionId>('donor') })
    donor.append('turn/start', { turn: 1 })
    appendAssistantMessage(donor, 1, 1, ['first'], 100)
    await ctx.plugin({
      name: 'fake-telemetry',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, backend),
    })
    // Session persistence migrates before it constructs the restored Session;
    // telemetry therefore receives a current-format object with the complete
    // migrated canonical seed.
    const resumed = replaySessionFixture(ctx, {
      id: brandString<SessionId>('resumed'),
      events: structuredClone(donor.snapshotEvents()),
      header: {
        version: SESSION_FORMAT_VERSION,
        id: brandString<SessionId>('resumed'),
        createdAt: 1,
        isSeeded: false,
      },
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    })
    ctx.sessions.enter(resumed)
    ctx.sessions.announce(resumed)
    const ofResumed = () => backend.ledger()
      .filter(r => r.attributes['session.id'] === 'resumed')
    expect(ofResumed().map(r => r.attributes['event.seq'])).toEqual([2])
    expect(ofResumed().every(r => r.attributes['session.format_version'] === SESSION_FORMAT_VERSION)).toBe(true)
    appendAssistantMessage(resumed, 1, 1, ['continuation'], 200)
    appendAssistantMessage(resumed, 1, 2, ['next step'], 300)
    expect(ofResumed().map(r => r.attributes['event.seq'])).toEqual([2, 3, 4])
    expect(ofResumed().map(r => (r.body as { stream?: { type: string; texts?: string[] }[] }).stream?.[0]?.texts)).toEqual([
      undefined,
      ['continuation'],
      ['next step'],
    ])
  })

  it('stamps session.seed_length from the exact Session cut so receivers can stitch fork streams', async () => {
    const backend = new FakeBackend()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const parent = await liveSession(ctx, 'stitch-parent')
    appendTurn(parent)
    const child = await createLiveSession(ctx, {
      id: brandString<SessionId>('stitch-child'),
      seed: [...parent.snapshotEvents()],
      inheritedEventCount: SessionLogOffset(parent.snapshotEvents().length),
      meta: { parentSession: brandString<SessionId>('stitch-parent'), isSeeded: true },
    })
    await ctx.plugin({
      name: 'fake-telemetry',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, backend),
    })
    child.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const record = backend.ledger().find(r => r.attributes['session.id'] === 'stitch-child')!
    expect(record.attributes['session.parent_id']).toBe('stitch-parent')
    expect(record.attributes['session.seed_length']).toBe(2)
  })

  it.each([false, true])('adopts exactly once when created fires after the sweep with includeHistory=%s', async (includeHistory) => {
    const backend = new FakeBackend()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    // The enter/announce window: prepare+enter puts the session in the store
    // (visible to the constructor sweep) before `session/created` fires, so a
    // coordinator loaded inside that window sees the session twice — sweep
    // first, created second. The second adoption must be a no-op.
    const seed = await createUnpublishedSession(ctx, { id: brandString<SessionId>('overlap-seed') })
    appendTurn(seed)
    const data = await ctx.sessionData.create(buildSessionHeader(brandString<SessionId>('overlap')), { seed: seed.snapshotEvents() })
    let session: SessionInterface
    try {
      session = prepareStoredSession(ctx, data, { mode: 'create' })
      await data.flush()
    } catch (error: unknown) {
      await data.close()
      throw error
    }
    ctx.effect(() => ctx.sessions.enter(session))
    await ctx.plugin({
      name: 'fake-telemetry',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, backend, { includeHistory }),
    })
    const expected = includeHistory ? ['turn/start', 'user/message', 'session/end-seed'] : ['session/end-seed']
    expect(backend.ledger().map(record => record.attributes['event.type'])).toEqual(expected)
    ctx.sessions.announce(session)
    expect(backend.ledger().map(record => record.attributes['event.type'])).toEqual(expected)
  })

  it('resumes from the handoff cursor across same-object re-adoption without duplicates', async () => {
    const backend = new FakeBackend()
    const { ctx, fiber } = await setup(backend)
    const session = await liveSession(ctx, 'hmr')
    session.append('turn/start', { turn: 1 })
    appendAssistantMessage(session, 1, 1, ['first'], 100)
    expect(backend.ledger()).toHaveLength(2)

    await fiber.dispose()
    // The reload window: appends while no telemetry listener is registered.
    appendAssistantMessage(session, 1, 2, ['mid-step continuation'], 200)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const second = new FakeBackend()
    await ctx.plugin({
      name: 'fake-telemetry-2',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, second),
    })
    // Only window events past the same object's cursor are re-handed.
    expect(second.ledger().map(r => [r.attributes['event.seq'], r.attributes['event.type']])).toEqual([
      [2, 'assistant/message'],
      [3, 'turn/end'],
    ])
  })

  it('replays past a record the backend rejects: one event withheld, the rest adopted', async () => {
    const backend = new FakeBackend()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const session = await liveSession(ctx, 'partial')
    appendTurn(session)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    // The backend rejects exactly the middle historical event: fail-closed
    // must withhold THAT record only — an adoption replay that dies on the
    // first contained failure would silently skip the rest of the log while
    // the session stays marked adopted.
    backend.rejectSeq = 1
    await ctx.plugin({
      name: 'fake-telemetry',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, backend),
    })
    expect(backend.ledger().map(r => r.attributes['event.seq'])).toEqual([0, 2])
    expect(warn).toHaveBeenCalled()
  })

  it('re-hands the full log when no cursor survived (fresh session object)', async () => {
    const backend = new FakeBackend()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const session = await liveSession(ctx, 'fresh')
    appendTurn(session)
    await ctx.plugin({
      name: 'fake-telemetry',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, backend),
    })
    expect(backend.ledger().map(r => r.attributes['event.seq'])).toEqual([0, 1])
  })
})

describe('SessionTelemetryCoordinator lifecycle and containment', () => {
  it('forwards session/flush as a hint without awaiting backend work', async () => {
    const { ctx, backend } = await setup()
    const session = await liveSession(ctx)
    let settled = false
    backend.flush.mockImplementation(() => {
      // The backend may kick off arbitrary async work; the loop's parallel must not wait for it.
      void new Promise(resolve => setTimeout(resolve, 50)).then(() => { settled = true })
    })
    await ctx.parallel('session/flush', session)
    expect(backend.flush).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)
  })

  it('ignores flush hints for sessions it never adopted', async () => {
    const { ctx, backend } = await setup()
    const stranger = await createUnpublishedSession(ctx, { id: brandString<SessionId>('stranger'), meta: {} })
    await ctx.parallel('session/flush', stranger)
    expect(backend.flush).not.toHaveBeenCalled()
  })

  it('emits no marker for a session whose announcement was vetoed before adoption', async () => {
    const backend = new FakeBackend()
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    // A listener registered BEFORE the coordinator vetoes publication: the
    // store still emits the paired `session/disposed` for rollback, but the
    // coordinator never saw `session/created` — a marker for a session the
    // receiver saw no activity from would be noise, not signal.
    ctx.on('session/created', () => {
      throw new Error('vetoed by an earlier listener')
    })
    await ctx.plugin({
      name: 'fake-telemetry',
      inject: ['sessions'],
      apply: (inner: Context) => void new SessionTelemetryCoordinator(inner, backend),
    })
    await expect(createLiveSession(ctx, { id: brandString<SessionId>('vetoed'), meta: {} })).rejects.toThrow('vetoed')
    expect(backend.records.filter(r => r.channel === 'ops')).toHaveLength(0)
  })

  it('emits each adopted session’s shutdown record before awaiting backend shutdown', async () => {
    const { ctx, backend, fiber } = await setup()
    await liveSession(ctx, 's1')
    await liveSession(ctx, 's2')
    await fiber.dispose()
    expect(backend.calls).toEqual(['emit:shutdown', 'emit:shutdown', 'shutdown'])
    expect(backend.shutdownResolved).toBe(true)
    const ops = backend.records.filter(r => r.channel === 'ops')
    expect(ops.map(r => r.attributes['session.id']).sort()).toEqual(['s1', 's2'])
    expect(ops.every(r => r.attributes['telemetry.op'] === 'shutdown' && r.severity === 'info')).toBe(true)
    expect(ops.every(r => !('event.seq' in r.attributes) && !('event.type' in r.attributes))).toBe(true)
  })

  it('emits the shutdown marker at the session’s own disposal edge, then retires it', async () => {
    const { ctx, backend, fiber } = await setup()
    await liveSession(ctx, 'survivor')
    // A session owned by its own fiber: disposing the fiber detaches it from
    // the store and emits `session/disposed` — the authoritative termination
    // edge. The marker must ride THAT edge (receivers classify a session with
    // activity and no marker as crashed, so a normally closed session in a
    // long-running host must not look like a crash), and the session retires
    // from the adopted set so unload neither retains it nor re-marks it.
    const owner = await ctx.plugin(Object.assign(async (inner: Context) => {
      await createLiveSession(inner, { id: brandString<SessionId>('ephemeral'), meta: {} })
    }, { inject: ['sessions'] }))
    await owner.dispose()
    const atEdge = backend.records.filter(r => r.channel === 'ops')
    expect(atEdge.map(r => r.attributes['session.id'])).toEqual(['ephemeral'])
    expect(atEdge[0]!.attributes['telemetry.op']).toBe('shutdown')
    await fiber.dispose()
    const ops = backend.records.filter(r => r.channel === 'ops')
    expect(ops.map(r => r.attributes['session.id'])).toEqual(['ephemeral', 'survivor'])
  })

  it('warns instead of throwing when backend shutdown fails', async () => {
    const backend = new FakeBackend()
    backend.shutdownError = new Error('exporter unreachable')
    const { ctx, fiber } = await setup(backend)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await liveSession(ctx)
    await expect(fiber.dispose()).resolves.not.toThrow()
    expect(warn.mock.calls.some(args => String(args[0]).includes('shutdown failed'))).toBe(true)
  })

  it('contains emit failures: the append succeeds and capture heals', async () => {
    const { ctx, backend } = await setup()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const session = await liveSession(ctx)
    backend.emitError = new Error('backend broke')
    expect(() => session.append('turn/start', { turn: 1 })).not.toThrow()
    expect(warn).toHaveBeenCalled()
    backend.emitError = undefined
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(backend.ledger().map(r => r.attributes['event.type'])).toEqual(['turn/end'])
  })

  it.each([
    ['Error values', new TypeError('adapter exploded'), 'TypeError', 'adapter exploded'],
    ['non-Error values', 'plain failure', 'Error', 'plain failure'],
  ])('relays agent/error %s as an ops record with normalized identity', async (_label, error, name, message) => {
    const { ctx, backend } = await setup()
    const session = await liveSession(ctx, 'erring')
    // Only the members the relay reads; the full Agent surface is irrelevant here.
    const agent = { id: 'agent-1', session } as Agent
    ctx.emit('agent/error', { agent, turn: 3, step: 2, error })
    const record = backend.records.find(r => r.channel === 'ops')!
    expect(record.severity).toBe('error')
    expect(record.attributes).toMatchObject({
      'telemetry.op': 'agent-error',
      'session.id': 'erring',
      'agent.id': 'agent-1',
      'error.name': name,
      turn: 3,
      step: 2,
    })
    expect(record.body).toEqual({ name, message })
  })
})
