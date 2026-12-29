import { describe, expect, expectTypeOf, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { AssistantStreamAccumulator, createAssistantMessage, createUserMessage, createSystemMessage, type ToolCallId, createMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, Message, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { type SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore, { type Session, canonicalHeader } from '@deepseek-ai/dsh-session-store'
import type { EpochHeader, SessionEvent, SessionSeq as SessionSeqType } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import type { TokenMeasurement, TokenMeterConfig } from '@deepseek-ai/dsh-token-meter'
import { checkpointRowsOf, createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

function header(model: string, extras: Omit<EpochHeader, 'config'> = {}): EpochHeader {
  return canonicalHeader({ config: { provider: 'mock', model }, ...extras })
}

function textMessage(text: string, role: 'user' | 'assistant' = 'user'): Message {
  return role === 'assistant'
    ? createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'mock', model: 'mock' } })
    : createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function appendHeader(session: Session, value: EpochHeader): void {
  session.append('request/header', { header: value, reason: 'initial' })
}

/** Append the rendered system prompt as surface node 0, the way the loop does. */
function appendSystem(session: Session, text: string): SessionSeqType {
  return session.append('system/message', {
    turn: 1,
    step: 1,
    message: createSystemMessage(text),
  }, { surfaceOp: 'append' }).seq
}

/** Replace the system node in place, the way the loop does when the rendered prompt changes. */
function replaceSystem(session: Session, node: SessionSeqType, text: string): SessionSeqType {
  return session.append('system/message', {
    turn: 1,
    step: 1,
    message: createSystemMessage(text),
  }, { surfaceOp: { op: 'replace', startSeq: node, endSeq: node }, sourceEventSeqs: [node] }).seq
}

const READ_TOOL = { name: 'read', description: 'read', parameters: { type: 'object' as const } }

/** Inject malformed persisted history after the live append boundary for defensive replay tests. */
function appendUnchecked(session: Session, event: SessionEvent): void {
  const log = Reflect.get(Reflect.get(session, 'data') as object, 'events') as SessionEvent[]
  log.push(event)
}

interface SuccessfulCallOptions {
  turn?: number
  step?: number
  providerText?: string
  durableText?: string
  usage?: TokenUsage
}

function appendSuccessfulCall(
  session: Session,
  value: EpochHeader,
  options: SuccessfulCallOptions = {},
): void {
  const turn = options.turn ?? 1
  const step = options.step ?? 1
  const providerText = options.providerText ?? 'provider answer'
  const durableText = options.durableText ?? providerText
  session.append('step/start', { turn, step })
  appendHeader(session, value)

  const chunks = [
    { type: 'block-start' as const, index: 0, blockType: 'text' as const },
    { type: 'text-delta' as const, index: 0, text: providerText },
    { type: 'block-end' as const, index: 0, block: { type: 'text' as const, text: providerText } },
    ...options.usage === undefined ? [] : [{ type: 'usage' as const, usage: options.usage }],
    { type: 'finish' as const, reason: { kind: 'stop' as const } },
  ]
  const accumulator = new AssistantStreamAccumulator()
  for (const [index, chunk] of chunks.entries()) accumulator.push({ time: index, chunk })
  session.append('assistant/message', {
    stream: [...accumulator.snapshot()],
    turn,
    step,
    message: createMessage({
      role: 'assistant',
      content: durableText.length === 0 ? [] : [{ type: 'text', text: durableText }],
      source: {
        kind: 'model',
        ...{
          provider: value.config.provider,
          model: value.config.model,
        },
      },
    }),
    ...options.usage === undefined ? {} : { usage: options.usage },
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step })
}

/** Minimal per-test Context: projection registry plus an explicit in-memory SessionData provider. */
function meterContext(): Context {
  const ctx = new Context()
  // Pure measurement tests use the service without mounting its projection contributions.
  new SessionProjectionRegistry(ctx)
  new MemorySessionDataService(ctx)
  return ctx
}

function meter(config: TokenMeterConfig = {}, ctx: Context = meterContext()): TokenMeter {
  return new TokenMeter(ctx, config)
}

function expectSurfaceTotal(measurement: TokenMeasurement): void {
  expect(measurement.nodes.reduce((total, node) => total + node.tokens, 0))
    .toBe(measurement.surfaceTokens)
}

describe('TokenMeter configuration and registration', () => {
  it('exposes an empty public configuration type', () => {
    expectTypeOf<{}>().toExtend<TokenMeterConfig>()
    expectTypeOf<{ contextWindow: number }>().not.toExtend<TokenMeterConfig>()
  })

  it.each(['models', 'contextWindow', 'contextWidow'])(
    'rejects stale or unknown top-level config key %s',
    (key) => {
      expect(() => meter({ [key]: {} } as TokenMeterConfig))
        .toThrow(`TokenMeterConfig: unknown key "${key}"`)
    },
  )

  it('registers and unregisters ctx.tokenMeter with its plugin fiber', async () => {
    const ctx = new Context()
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    const fiber = ctx.use(TokenMeter)
    await fiber
    expect(ctx.get('tokenMeter')).toBeInstanceOf(TokenMeter)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('token-meter-registration') })
    const rows = checkpointRowsOf(ctx, session)
    expect(Object.keys(rows).sort())
      .toEqual(['contextBreakdown', 'contextPressure', 'tokenMeasurement', 'tokenUsage'])
    await fiber.dispose()
    expect(ctx.get('tokenMeter')).toBeUndefined()
    session.append('turn/start', { turn: 1 })
    // The released units keep their last rows and fold no event after the unload.
    expect(checkpointRowsOf(ctx, session)).toEqual(rows)
    expect(checkpointRowsOf(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('token-meter-after-unload') }))).toEqual({})
    await ctx.fiber.dispose()
  })
})

describe('TokenMeter pricing', () => {
  it('prices every built-in content shape and merge-extended blocks with one fixed heuristic', () => {
    const service = meter()
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'abcd' },
      { type: 'reasoning', text: 'ab' },
      { type: 'tool-call', id: brandString<ToolCallId>('c'), name: 'read', arguments: '{"x":1}' },
      { type: 'text', text: 'xy' },
      { type: 'future-block', payload: 'abcd' } as unknown as ContentBlock,
    ]
    const estimated = service.estimateMessage(createMessage({
      role: 'assistant', content: blocks,
      source: { kind: 'model', provider: 'mock', model: 'mock' },
    }))
    expect(estimated).toBeGreaterThan(30)
    expect(service.estimateMessage(textMessage('abcd'))).toBe(9)
  })

  it('returns a detached deeply immutable empty measurement', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('empty') })
    const result = service.measure(session)
    expect(result).toEqual({
      logRevision: 0,
      baseline: { kind: 'none', tokens: 0 },
      surfaceDeltaTokens: 0,
      totalTokens: 0,
      surfaceTokens: 0,
      nodes: [],
    })
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result.baseline)).toBe(true)
    expect(Object.isFrozen(result.nodes)).toBe(true)
    expectSurfaceTotal(result)
    expect(() => {
      ;(result as { totalTokens: number }).totalTokens = 1
    }).toThrow(TypeError)
  })

  it('keeps an earlier unified snapshot detached from later replay', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('detached') })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'first' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const snapshot = service.measure(session)
    const snapshotCopy = structuredClone(snapshot)
    expect(Object.isFrozen(snapshot.nodes)).toBe(true)
    expect(Object.isFrozen(snapshot.nodes[0])).toBe(true)
    expectSurfaceTotal(snapshot)
    expect(() => {
      ;(snapshot.nodes as Array<{ seq: SessionSeqType; tokens: number; heuristicTokens: number }>)
        .push({ seq: SessionSeq(99), tokens: 1, heuristicTokens: 1 })
    }).toThrow(TypeError)
    expect(() => {
      ;(snapshot.nodes[0] as { seq: number; tokens: number }).tokens = 1
    }).toThrow(TypeError)

    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'second' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const advanced = service.measure(session)
    expect(advanced.logRevision).toBe(2)
    expect(advanced.nodes).toHaveLength(2)
    expectSurfaceTotal(advanced)
    expect(snapshot).toEqual(snapshotCopy)
    expect(snapshot.logRevision).toBe(1)
    expect(snapshot.nodes).toHaveLength(1)
  })

  it('prices tools, the system node, and the surface when no reusable usage exists', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('heuristic') })
    appendSystem(session, 'system')
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'question' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    appendHeader(session, header('deepseek-v4-flash', { tools: [READ_TOOL] }))
    const result = service.measure(session)
    expect(result.baseline.kind).toBe('estimated')
    expect(result.totalTokens).toBeGreaterThan(result.surfaceTokens)
    expect(result.logRevision).toBe(session.snapshotEvents().length)
    expectSurfaceTotal(result)
  })

  it('prices the system node as surface node 0 and follows its in-place replacement', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('system-node') })
    const first = appendSystem(session, 'You are terse.')
    const question = createUserMessage({
      content: [{ type: 'text', text: 'question' }],
      source: { kind: 'user' },
    })
    session.append('user/message', question, { surfaceOp: 'append' })
    const before = service.measure(session)
    // 'You are terse.' prices to 8 (4 text + 4 role) with no block overhead.
    expect(before.nodes[0]).toEqual({ seq: first, tokens: 8, heuristicTokens: 8 })
    expect(before.surfaceTokens).toBe(8 + service.estimateMessage(question))
    expectSurfaceTotal(before)

    const longer = 'You are terse and answer in one line.'
    const second = replaceSystem(session, first, longer)
    const replaced = service.measure(session)
    expect(replaced.nodes).toHaveLength(2)
    expect(replaced.nodes[0]).toEqual({
      seq: second,
      tokens: Math.ceil(longer.length / 4) + 4,
      heuristicTokens: Math.ceil(longer.length / 4) + 4,
    })
    expectSurfaceTotal(replaced)

    // An empty prompt keeps the head position at zero price.
    const cleared = replaceSystem(session, second, '')
    const emptied = service.measure(session)
    expect(emptied.nodes[0]).toEqual({ seq: cleared, tokens: 0, heuristicTokens: 0 })
    expect(emptied.surfaceTokens).toBe(service.estimateMessage(question))
  })

  it('keeps request-header overrides out of the returned surface', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('override-surface') })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'question' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })

    const logged = service.measure(session)
    const overridden = service.measure(session, header('another-model', {
      tools: [{ ...READ_TOOL, description: 'large override '.repeat(100) }],
    }))
    expect(overridden.totalTokens).toBeGreaterThan(logged.totalTokens)
    expect(overridden.surfaceTokens).toBe(logged.surfaceTokens)
    expect(overridden.nodes).toEqual(logged.nodes)
    expectSurfaceTotal(overridden)
  })
})

describe('replay anchors and surface folds', () => {
  const USAGE: TokenUsage = {
    inputTokens: 20,
    cacheReadTokens: 3,
    cacheWriteTokens: 4,
    outputTokens: 7,
    reasoningTokens: 6,
  }

  it('uses disjoint provider usage and signed durable-output rewrites', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('usage') })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'before' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    appendSuccessfulCall(session, header('deepseek-v4-flash'), {
      providerText: 'short',
      durableText: 'a much longer rewritten durable assistant answer',
      usage: USAGE,
    })
    const result = service.measure(session)
    expect(result.baseline).toMatchObject({ kind: 'usage', tokens: 34, usage: USAGE })
    expect(result.surfaceDeltaTokens).toBeGreaterThan(0)
    expect(result.totalTokens).toBe(34 + result.surfaceDeltaTokens)
    expect(() => {
      ;((result.baseline as { usage: { inputTokens: number } }).usage.inputTokens) = 1
    }).toThrow(TypeError)
  })

  it('selects a heuristic anchor when provider usage would undercut its scale', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('low-usage-anchor') })
    appendSystem(session, 'system context')
    appendSuccessfulCall(session, header('deepseek-v4-flash'), {
      providerText: 'abcd'.repeat(512),
      usage: { inputTokens: 20, outputTokens: 7 },
    })

    const anchored = service.measure(session)
    expect(anchored.baseline.kind).toBe('estimated')
    const assistant = anchored.nodes[1]!.seq
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'short' }],
      source: { kind: 'test' },
    }), {
      surfaceOp: { op: 'replace', startSeq: assistant, endSeq: assistant },
      sourceEventSeqs: [assistant],
    })

    const shrunken = service.measure(session)
    expect(27 + shrunken.surfaceDeltaTokens).toBeLessThan(0)
    expect(shrunken.totalTokens).toBeGreaterThan(0)
    expect(shrunken.totalTokens).toBe(service.measure(
      session,
      header('different-model'),
    ).totalTokens)
  })

  it('uses an estimated anchor when provider usage is absent', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('missing-usage') })
    appendSuccessfulCall(session, header('deepseek-v4-flash'), {
      providerText: 'provider',
      durableText: 'rewritten',
    })
    const anchored = service.measure(session)
    expect(anchored.baseline.kind).toBe('estimated')
    expect(anchored.surfaceDeltaTokens).toBe(0)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'later' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const advanced = service.measure(session)
    expect(advanced.surfaceDeltaTokens).toBeGreaterThan(0)
  })

  it('keeps only the latest successful request anchor across model switches', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('switch') })
    const alphaHeader = header('alpha', { tools: [READ_TOOL] })
    appendSuccessfulCall(session, alphaHeader, { usage: USAGE, providerText: 'alpha' })
    expect(service.measure(session).baseline).toMatchObject({ kind: 'usage', tokens: 34 })

    appendSuccessfulCall(session, header('beta'), {
      turn: 1,
      step: 2,
      usage: { inputTokens: 100, outputTokens: 50 },
      providerText: 'beta response',
    })
    expect(service.measure(session).baseline).toMatchObject({ kind: 'usage', tokens: 150 })

    appendHeader(session, alphaHeader)
    const switchedBack = service.measure(session)
    expect(switchedBack.baseline.kind).toBe('estimated')
    expect(switchedBack.surfaceDeltaTokens).toBe(0)
  })

  it('invalidates usage for any canonical envelope change or explicit override', async () => {
    const ctx = meterContext()
    const service = meter()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('envelope') })
    const anchoredHeader = header('deepseek-v4-flash')
    appendSuccessfulCall(session, anchoredHeader, { usage: USAGE })
    expect(service.measure(session, { ...anchoredHeader, tools: [] }).baseline.kind).toBe('usage')
    expect(service.measure(session, header('deepseek-v4-pro')).baseline.kind)
      .toBe('estimated')
    expect(service.measure(session, {
      ...anchoredHeader,
      config: { ...anchoredHeader.config, temperature: 0.2 },
    }).baseline.kind).toBe('estimated')
    expect(service.measure(session, { ...anchoredHeader, tools: [READ_TOOL] }).baseline.kind)
      .toBe('estimated')
  })

  it('folds the latest full header snapshot into the effective envelope', async () => {
    const ctx = meterContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('header-snapshot') })
    appendHeader(session, header('deepseek-v4-flash'))
    session.append('request/header', {
      header: header('deepseek-v4-pro'),
      reason: 'change',
    })
    const result = meter().measure(session)
    expect(result.baseline.kind).toBe('estimated')
    expect(result.logRevision).toBe(2)
  })

  it('replays seeded append and replace operations with signed deltas', async () => {
    const ctx = meterContext()
    const service = meter()
    const original = await createUnpublishedSession(ctx, { id: brandString<SessionId>('surface-original') })
    appendSuccessfulCall(original, header('deepseek-v4-flash'), {
      usage: USAGE,
      providerText: 'long provider answer '.repeat(100),
    })
    original.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'new tail' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const seeded = await createUnpublishedSession(ctx, { id: brandString<SessionId>('surface-seeded'), seed: original.snapshotEvents() })
    const before = service.measure(seeded)
    expect(before.nodes).toHaveLength(2)
    expect(before.surfaceDeltaTokens).toBeGreaterThan(0)
    expectSurfaceTotal(before)

    const first = seeded.surface.nodes[0]!
    seeded.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'replacement' }],
      source: { kind: 'test' },
    }), { surfaceOp: { op: 'replace', startSeq: first, endSeq: first }, sourceEventSeqs: [first] })
    const after = service.measure(seeded)
    expect(after.nodes).toHaveLength(2)
    expect(after.nodes[0]!.seq).toBe(seeded.snapshotEvents().length - 1)
    expect(after.logRevision).toBe(seeded.snapshotEvents().length)
    expect(Object.isFrozen(after.nodes)).toBe(true)
    expect(Object.isFrozen(after.nodes[0])).toBe(true)
    expect(after.surfaceDeltaTokens).toBeLessThan(0)
    expectSurfaceTotal(after)
    expect(before.nodes).toHaveLength(2)
    // The earlier snapshot still reports the log it measured: seed + boundary.
    expect(before.logRevision).toBe(original.snapshotEvents().length + 1)
    expect(before.surfaceDeltaTokens).toBeGreaterThan(0)
  })

  it('prices an empty assistant surface anchor as zero', async () => {
    const ctx = meterContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('empty-assistant') })
    appendSuccessfulCall(session, header('deepseek-v4-flash'), {
      providerText: '',
      durableText: '',
    })
    const measurement = meter().measure(session)
    const assistant = session.snapshotEvents().find(event => event.type === 'assistant/message')!
    expect(measurement.nodes).toEqual([{ seq: assistant.seq, tokens: 0, heuristicTokens: 0 }])
    expect(measurement.surfaceTokens).toBe(0)
    expectSurfaceTotal(measurement)
  })
})

describe('malformed replay and listener lifecycle', () => {
  function expectRepeatedFailure(service: TokenMeter, session: Session, pattern: RegExp): void {
    expect(() => service.measure(session)).toThrow(pattern)
    expect(() => service.measure(session)).toThrow(pattern)
  }

  it('rejects an assistant without its step boundary transactionally', async () => {
    const ctx = meterContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('bad-step') })
    appendHeader(session, header('deepseek-v4-flash'))
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'bad' }],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'deepseek-v4-flash' },
        },
      }),
    }, { surfaceOp: 'append' })
    expectRepeatedFailure(meter(), session, /no matching step\/start/)
  })

  it('leaves the priced surface uncommitted when a later validation step rejects the event', async () => {
    const ctx = meterContext()
    // A valid append plan whose anchor validation throws: only commit
    // ordering keeps the surface from double-counting across retries.
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('bad-step-surface') })
    appendHeader(session, header('deepseek-v4-flash'))
    session.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'planned but never committed' }],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'deepseek-v4-flash' },
        },
      }),
    }, { surfaceOp: 'append' })
    const service = meter()
    const states = (service as unknown as {
      states: WeakMap<Session, { surface: unknown[] }>
    }).states
    expectRepeatedFailure(service, session, /no matching step\/start/)
    const state = states.get(session)
    expect(state?.surface).toEqual([])
  })

  it('clears completed step boundaries and rejects overlapping or late step events', async () => {
    const ctx = meterContext()
    const overlapping = await createUnpublishedSession(ctx, { id: brandString<SessionId>('overlapping-step') })
    overlapping.append('step/start', { turn: 1, step: 1 })
    overlapping.append('step/start', { turn: 1, step: 2 })
    expectRepeatedFailure(
      meter(),
      overlapping,
      /arrived before turn 1\/step 1 ended/,
    )

    const late = await createUnpublishedSession(ctx, { id: brandString<SessionId>('late-assistant') })
    late.append('step/start', { turn: 1, step: 1 })
    appendHeader(late, header('deepseek-v4-flash'))
    late.append('step/end', { turn: 1, step: 1 })
    late.append('assistant/message', {
      stream: [],
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'deepseek-v4-flash' },
        },
      }),
    }, { surfaceOp: 'append' })
    expectRepeatedFailure(
      meter(),
      late,
      /no matching step\/start/,
    )

    const mismatchedEnd = await createUnpublishedSession(ctx, { id: brandString<SessionId>('mismatched-end') })
    mismatchedEnd.append('step/start', { turn: 1, step: 1 })
    mismatchedEnd.append('step/end', { turn: 1, step: 2 })
    expectRepeatedFailure(
      meter(),
      mismatchedEnd,
      /step\/end .* no matching step\/start/,
    )
  })

  it('does not partially apply a malformed assistant replacement', async () => {
    const ctx = meterContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('transactional-replace') })
    const head = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'head' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq
    appendHeader(session, header('deepseek-v4-flash'))
    appendUnchecked(session, {
      type: 'assistant/message',
      seq: SessionSeq(session.seq),
      time: 0,
      data: {
        stream: [],
        turn: 1,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 'replacement' }],
          source: {
            kind: 'model',
            ...{ provider: 'mock', model: 'deepseek-v4-flash' },
          },
        }),
      },
      surfaceOp: { op: 'replace', startSeq: head, endSeq: head },
    })
    expectRepeatedFailure(
      meter(),
      session,
      /no matching step\/start/,
    )
  })

  it('rejects corrupt replacement ranges without advancing the replay cursor', async () => {
    const ctx = meterContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('bad-replace') })
    const head = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'head' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' }).seq
    appendUnchecked(session, {
      type: 'user/message',
      seq: SessionSeq(session.seq),
      time: 0,
      data: createUserMessage({
        content: [{ type: 'text', text: 'bad' }],
        source: { kind: 'user' },
      }),
      surfaceOp: { op: 'replace', startSeq: SessionSeq(99), endSeq: SessionSeq(99) },
      sourceEventSeqs: [head],
    })
    expectRepeatedFailure(meter(), session, /invalid current range/)
  })

  it('handles earlier-reader catch-up, eager observation, and service reload', async () => {
    const ctx = new Context()
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    let activeMeter: TokenMeter | undefined
    const revisions: number[] = []
    ctx.on('session/event', (session) => {
      if (activeMeter !== undefined) revisions.push(activeMeter.measure(session).logRevision)
    })
    const firstFiber = ctx.use(TokenMeter)
    await firstFiber
    activeMeter = ctx.tokenMeter
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('listener-order'), seed: [{
      type: 'turn/start',
      seq: SessionSeq(0),
      time: 1,
      data: { turn: 1 },
    }] })
    activeMeter.measure(session)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'one' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    // Seed, end-seed, then one live append. Only the last event published:
    // end-seed predates store attachment, like the seed.
    expect(revisions).toEqual([3])
    expect(activeMeter.measure(session).logRevision).toBe(3)

    await firstFiber.dispose()
    const secondFiber = ctx.use(TokenMeter)
    await secondFiber
    activeMeter = ctx.tokenMeter
    expect(activeMeter.measure(session).logRevision).toBe(3)
    await secondFiber.dispose()
  })
})
