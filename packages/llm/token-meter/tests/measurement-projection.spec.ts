/** Recovery facts survive JSON checkpoints while positional prices are rebuilt independently. */
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, type Session as SessionInterface, type SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { measurementProjectionDefinition } from '../src/measurement-projection.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  MemorySessionDataService, checkpointRowsOf, createLiveSession, createUnpublishedSession, restoreCheckpoint,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import type { CheckpointRows, DecodedSessionLog } from '@deepseek-ai/dsh-agent-loop-testkit'

async function harness() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(TokenMeter)
  return ctx
}

/** The Session's complete log, as a checkpoint replay resumes it. */
function logOf(session: SessionInterface): DecodedSessionLog {
  return {
    header: session.header,
    events: session.snapshotEvents(),
    inheritedEventCount: session.inheritedEventCount,
    eventState: 'shared-frozen',
  }
}

/**
 * Replay `events` as an independent restored Session in `ctx` whose unit cells
 * resume from `rows`, as a read open seeds them from the projection cache.
 */
function restoredSession(ctx: Context, id: SessionId, events: readonly SessionEvent[], rows: CheckpointRows): SessionInterface {
  const provider = ctx.get('sessionData')
  if (!(provider instanceof MemorySessionDataService)) throw new Error('harness() mounts the Memory provider')
  const data = provider.replayDecodedLog({
    header: buildSessionHeader(id),
    events,
    inheritedEventCount: SessionLogOffset(0),
    eventState: 'shared-frozen',
  }, { checkpoint: rows })
  return Session.fromData(data, { mode: 'restore' })
}

async function prefix(ctx: Context): Promise<SessionInterface> {
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('measurement-checkpoint') })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'question' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', { reason: 'initial', header: { config: { provider: 'test', model: 'test' } } })
  return session
}

function answer(session: SessionInterface) {
  session.append('assistant/message', {
    turn: 1, step: 1, stream: [], usage: { inputTokens: 1000, outputTokens: 10 },
    message: createAssistantMessage({ content: [{ type: 'text', text: 'answer' }], source: { provider: 'test', model: 'test' } }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
}

describe('measurement recovery facts', () => {
  it('restores an open step from JSON and folds only the suffix; cold prices may read the prefix', async () => {
    const ctx = await harness()
    const session = await prefix(ctx)
    ctx.tokenMeter.measure(session)
    const checkpoint = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, session))) as CheckpointRows
    const cut = session.seq
    answer(session)
    const expected = ctx.tokenMeter.measure(session)
    const events = session.snapshotEvents()
    const apply = vi.spyOn(measurementProjectionDefinition, 'apply')
    onTestFinished(() => { apply.mockRestore() })
    const restored = restoredSession(ctx, session.id, events, checkpoint)
    // Seeding the cells folds the suffix after the cut to the log end at open; the first read folds only the resume marker.
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual(events.slice(cut).map(event => event.seq))
    const read = vi.spyOn(restored, 'eventAt')
    onTestFinished(() => { read.mockRestore() })
    expect(ctx.tokenMeter.measure(restored)).toEqual({ ...expected, logRevision: restored.seq })
    expect(read).toHaveBeenCalledWith(0)
    expect(apply.mock.calls.map(([, event]) => event.seq)).toEqual(restored.snapshotEvents(cut).map(event => event.seq))
    expect(apply.mock.calls.map(([, event]) => event.type)).toEqual([...events.slice(cut).map(event => event.type), 'session/end-seed'])
    read.mockClear()
    apply.mockClear()
    expect(ctx.tokenMeter.measure(restored)).toEqual({ ...expected, logRevision: restored.seq })
    expect(read).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    expect(ctx.sessionProjections.getProjections(restored).values).not.toHaveProperty('tokenMeasurement')
  })

  it('keeps unrelated projections and checkpoints available for invalid measurement history', async () => {
    const ctx = await harness()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('measurement-invalid-history') })
    const changed: string[] = []
    ctx.sessionProjections.onChanged((_session, key) => { changed.push(key) })
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [], usage: { inputTokens: 1000, outputTokens: 10 },
      message: createAssistantMessage({ content: [{ type: 'text', text: 'answer' }], source: { provider: 'test', model: 'test' } }),
    }, { surfaceOp: 'append' })
    expect(changed).toContain('tokenUsage')
    expect(() => ctx.sessionProjections.getProjections(session)).not.toThrow()
    const checkpoint = checkpointRowsOf(ctx, session)
    expect(() => restoreCheckpoint(ctx, JSON.parse(JSON.stringify(checkpoint)) as CheckpointRows, logOf(session))).not.toThrow()
    expect(() => ctx.tokenMeter.measure(session)).toThrow('no matching step/start event')
    session.append('step/start', { turn: 2, step: 1 })
    expect(() => checkpointRowsOf(ctx, session)).not.toThrow()
    expect(() => ctx.tokenMeter.measure(session)).toThrow('no matching step/start event')
  })

  it('round-trips provider usage without imposing new value or field restrictions', async () => {
    const ctx = await harness()
    const session = await prefix(ctx)
    const usage = { inputTokens: 1000, outputTokens: -1, providerDetail: { total: 7 } }
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [], usage,
      message: createAssistantMessage({ content: [], source: { provider: 'test', model: 'test' } }),
    }, { surfaceOp: 'append' })
    const state = session.snapshotEvents().reduce(
      (value, event) => measurementProjectionDefinition.apply(value, event),
      measurementProjectionDefinition.init(),
    )
    expect(measurementProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(state.anchor?.usage).toEqual(usage)
  })

  it('keeps stream decode errors local to measurement with their original error type', async () => {
    const ctx = await harness()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('measurement-decode-error') })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'test', model: 'test' } } })
    const data: unknown = {
      turn: 1, step: 1, usage: { inputTokens: 1000, outputTokens: 10 },
      stream: [{ type: 'unsupported' }],
      message: createAssistantMessage({ content: [], source: { provider: 'test', model: 'test' } }),
    }
    // Durable malformed streams were accepted at this existing append boundary.
    session.append('assistant/message', data as SessionEvent<'assistant/message'>['data'], { surfaceOp: 'append' })
    expect(() => ctx.sessionProjections.getProjections(session)).not.toThrow()
    expect(() => checkpointRowsOf(ctx, session)).not.toThrow()
    expect(() => ctx.tokenMeter.measure(session)).toThrow(Error)
    expect(() => ctx.tokenMeter.measure(session)).toThrow('unreachable variant in assembleAssistantStream')
  })

  it('retains only the step coordinates from diagnostic event fields', async () => {
    const ctx = await harness()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('measurement-step-diagnostics') })
    const data = { turn: -1.5, step: 0.5, diagnostic: 'not measurement state' }
    session.append('step/start', data)
    const state = measurementProjectionDefinition.apply(measurementProjectionDefinition.init(), session.snapshotEvents()[0]!)
    expect(state.stepStart).toEqual({ turn: -1.5, step: 0.5 })
    expect(measurementProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
  })

  it('rebuilds distinct current and successful-call headers after JSON recovery', async () => {
    const ctx = await harness()
    const session = await prefix(ctx)
    answer(session)
    const anchorHeader = { config: { provider: 'test', model: 'test' } }
    session.append('request/header', {
      reason: 'change', header: { config: { provider: 'test', model: 'next' } },
    })
    const expected = ctx.tokenMeter.measure(session)
    const anchored = ctx.tokenMeter.measure(session, anchorHeader)
    const checkpoint = JSON.parse(JSON.stringify(checkpointRowsOf(ctx, session))) as CheckpointRows
    const events = session.snapshotEvents()
    const recovered = await harness()
    // The rows sit at the log end: the recovered meter reads them without folding the log.
    const restored = restoredSession(recovered, session.id, events, checkpoint)
    expect(recovered.tokenMeter.measure(restored)).toEqual({ ...expected, logRevision: restored.seq })
    expect(recovered.tokenMeter.measure(restored, anchorHeader)).toEqual({ ...anchored, logRevision: restored.seq })
    const read = vi.spyOn(restored, 'eventAt')
    onTestFinished(() => { read.mockRestore() })
    recovered.tokenMeter.measure(restored)
    recovered.tokenMeter.measure(restored, anchorHeader)
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps checkpoint fields independent of message count', async () => {
    const ctx = await harness()
    const session = await prefix(ctx)
    answer(session)
    const initial = checkpointRowsOf(ctx, session).tokenMeasurement!.val
    for (let n = 0; n < 300; n++) {
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'message'.repeat(n + 1) }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    }
    const state = checkpointRowsOf(ctx, session).tokenMeasurement!.val
    expect(state).toEqual(initial)
    expect(measurementProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(JSON.stringify(state).length).toBeLessThan(200)
    expect(state).toEqual({
      headerSeq: 2, stepStart: null, invalidSeq: null,
      anchor: { headerSeq: 2, assistantTokens: 0, usage: { inputTokens: 1000, outputTokens: 10 } },
    })
  })

  it('preserves immediate synchronous reads before activation', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const meter = new TokenMeter(ctx)
    const session = await prefix(ctx)
    answer(session)
    const immediate = meter.measure(session)
    const ready = await harness()
    expect(ready.tokenMeter.measure(session)).toEqual(immediate)
  })

  it('rejects caches and invalid references in persisted measurement state', () => {
    const init = measurementProjectionDefinition.init()
    expect(measurementProjectionDefinition.stateSchema.safeParse({ ...init, surface: [] }).success).toBe(false)
    expect(measurementProjectionDefinition.stateSchema.safeParse({ ...init, headerSeq: -1 }).success).toBe(false)
    const usage = { inputTokens: 10, outputTokens: 2, totalTokens: 12, cacheReadTokens: 3, cacheWriteTokens: 4, reasoningTokens: 1 }
    const state = { ...init, anchor: { headerSeq: null, assistantTokens: 0, usage } }
    expect(measurementProjectionDefinition.stateSchema.parse(state)).toEqual(state)
  })

  it.each([
    ['current', 'missing'], ['anchor', 'missing'],
    ['current', 'other'], ['anchor', 'other'],
    ['current', 'absent'], ['anchor', 'absent'],
  ] as const)('rebuilds measurement for a %s header reference that is %s', async (target, replacement) => {
    const ctx = await harness()
    const session = await prefix(ctx)
    answer(session)
    session.append('request/header', { reason: 'change', header: { config: { provider: 'test', model: 'next' } } })
    const checkpoint = checkpointRowsOf(ctx, session)
    const expected = ctx.tokenMeter.measure(session)
    const state = measurementProjectionDefinition.stateSchema.parse(checkpoint.tokenMeasurement!.val)
    const seq = replacement === 'missing' ? 999
      : replacement === 'absent' ? null
        : target === 'current' ? state.anchor!.headerSeq : state.headerSeq
    checkpoint.tokenMeasurement!.val = target === 'current'
      ? { ...state, headerSeq: seq }
      : { ...state, anchor: { ...state.anchor!, headerSeq: seq } }
    const restored = await harness()
    // The damaged row passes the schema and seeds the recovered Session's cell;
    // the meter detects the reference mismatch and rebuilds from the log.
    const cold = restoredSession(restored, session.id, session.snapshotEvents(), checkpoint)
    expect(checkpointRowsOf(restored, cold).tokenMeasurement?.val).toEqual(checkpoint.tokenMeasurement!.val)
    expect(restored.tokenMeter.measure(cold)).toEqual({ ...expected, logRevision: cold.seq })
    expect(restored.tokenMeter.measure(cold)).toEqual({ ...expected, logRevision: cold.seq })
  })
})
