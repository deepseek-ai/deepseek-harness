import { fixtureLive, fixturePrepared, fixtureRestored, fixtureSession } from './fixtures.ts'
import { memoryContext } from './context.ts'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createMessage, createSystemMessage, createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import {
  adoptSessionEvent,
  SESSION_FORMAT_VERSION,
  type SessionId,
  SessionLogOffset,
  SessionSeq,
  snapshotSessionEvent,
  type SessionEvent,
  type SurfaceEvent,
  type SurfaceEventType,
  type SurfaceIntent,
  type SurfaceOp,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { brandString } from '@deepseek-ai/dsh-brand'

const id = brandString<SessionId>('canonical-envelopes')
const header = { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false } as const
const config = { provider: 'mock', model: 'mock', maxTokens: 1 }
const failure = { name: 'ToolError', code: 'FAILED' }

function requestEvent(data: unknown): SessionEvent {
  return { type: 'request/header', seq: SessionSeq(0), time: 1, data } as SessionEvent
}

function toolEvent(data: unknown): SessionEvent {
  return { type: 'tool/result', seq: SessionSeq(0), time: 1, data, surfaceOp: 'append' } as SessionEvent
}

function toolData(isError: boolean) {
  return {
    turn: 1, step: 1,
    message: createToolResultMessage({ callId: brandString<ToolCallId>('tool'), content: [], isError }),
  }
}

function appendEvent(session: SessionInterface, event: SessionEvent) {
  return Reflect.apply(session.append.bind(session), session, [event.type, event.data, {
    ...event.surfaceOp === undefined ? {} : { surfaceOp: event.surfaceOp },
    ...event.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: event.sourceEventSeqs },
  }]) as SessionEvent
}

const entryPaths: Record<string, (ctx: Context, event: SessionEvent) => Promise<unknown>> = {
  append: async (ctx, event) => appendEvent(await fixtureSession(ctx, id), event),
  batch: async (ctx, event) => {
    const session = await fixtureSession(ctx, id)
    return Reflect.apply(session.append.bind(session), session, [[[event.type, event.data, {
      ...event.surfaceOp === undefined ? {} : { surfaceOp: event.surfaceOp },
      ...event.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: event.sourceEventSeqs },
    }]]]) as readonly SessionEvent[]
  },
  seed: async (ctx, event) => await fixtureSession(ctx, id, [event]),
  restore: async (ctx, event) => fixtureRestored(ctx, id, [event], { ...header }, SessionLogOffset(0), 'detached'),
  adopt: async (_ctx, event) => adoptSessionEvent(event),
  snapshot: async (_ctx, event) => snapshotSessionEvent(event),
}

const invalidData = [
  ...[null, [], 1, 'invalid'].flatMap(data => [
    { name: 'request data is not an object', event: requestEvent(data), rule: /data must be an object/ },
    { name: 'request header is not an object', event: requestEvent({ header: data, reason: 'initial' }), rule: /header must be an object/ },
    { name: 'tool data is not an object', event: toolEvent(data), rule: /data must be an object/ },
  ]),
  { name: 'missing request header', event: requestEvent({ reason: 'initial' }), rule: /header must be an object/ },
  ...[{ tools: [] }, { adapterDefaults: {} }].map(optional => ({
    name: 'empty optional request field',
    event: requestEvent({ header: { config, ...optional }, reason: 'initial' }),
    rule: /must omit empty/,
  })),
  ...['', ' ', 'system', null, [], {}].map(system => ({
    name: 'obsolete request header system',
    event: requestEvent({ header: { config, system }, reason: 'initial' }),
    rule: /must omit header.system/,
  })),
  { name: 'successful tool has failure metadata', event: toolEvent({ ...toolData(false), error: failure }), rule: /error requires/ },
  ...[undefined, null, [], {}, { isError: 'true' }, { content: [{ isError: true }] }].map(message => ({
    name: 'malformed tool message with failure metadata',
    event: toolEvent({ turn: 1, step: 1, ...message === undefined ? {} : { message }, error: failure }),
    rule: /error requires/,
  })),
]

describe('canonical event payload acceptance', () => {
  it('restores system prompts only with system-prompt producer attribution', async () => {
    const ctx = await memoryContext()
    const message = createSystemMessage('prompt')
    const event: SessionEvent<'system/message'> = {
      type: 'system/message', seq: SessionSeq(0), time: 1, surfaceOp: 'append',
      data: { turn: 1, step: 1, message },
    }
    for (const accept of [entryPaths.seed!, entryPaths.restore!, entryPaths.adopt!, entryPaths.snapshot!]) {
      await expect(accept(ctx, structuredClone(event))).resolves.toBeDefined()
      for (const source of [{ kind: 'runtime-context' }, { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' }, { kind: 'user' }]) {
        const invalid = { ...event, data: { ...event.data, message: { ...message, source } } }
        await expect(accept(ctx, invalid as unknown as SessionEvent)).rejects.toThrow(/system-prompt source/)
      }
    }
  })

  it('validates canonical section text references through every persisted event entry path', async () => {
    const ctx = await memoryContext()
    const section = { name: 'policy', order: 0, state: 'active', contentIndex: 1, noticeIndex: [0] } as const
    const message = createMessage({ role: 'system', content: [
      { type: 'text', text: 'Replacement notice.\n\n' },
      { type: 'text', text: 'instructions' },
      { type: 'text', text: 'legacy instructions' },
    ], source: { kind: 'system-prompt', sections: [section] } })
    const event: SessionEvent<'system/message'> = {
      type: 'system/message', seq: SessionSeq(0), time: 1, surfaceOp: 'append',
      data: { turn: 1, step: 1, message },
    }
    const withSource = (source: object): SessionEvent => ({
      ...event, data: { ...event.data, message: { ...message, source } },
    }) as SessionEvent
    for (const accept of [entryPaths.seed!, entryPaths.restore!, entryPaths.adopt!, entryPaths.snapshot!]) {
      await expect(accept(ctx, structuredClone(event))).resolves.toBeDefined()
      const invalidEntries = [
        null, {}, { ...section, name: '' }, { ...section, order: '0' },
        { ...section, state: 'unknown' }, { ...section, contentIndex: -1 }, { ...section, contentIndex: 3 },
        { ...section, contentIndex: 0.5 }, { ...section, contentIndex: '1' }, { name: 'policy', order: 0, state: 'active' },
        { ...section, state: 'retired' },
        ...[null, 0, '0', [-1], [3], [0.5], ['0'], [0, 0], [1]].map(noticeIndex => ({ ...section, noticeIndex })),
      ]
      for (const sections of [null, ...invalidEntries.map(entry => [entry]), [section, section],
        [section, { ...section, name: 'second' }], [section, { ...section, name: 'second', contentIndex: 2 }]]) {
        await expect(accept(ctx, withSource({ kind: 'system-prompt', sections }))).rejects.toThrow(/section attribution/)
      }
      const nontext = { ...event, data: { ...event.data, message: { ...message,
        content: [{ type: 'reasoning', text: 'not instructions' }],
      } } }
      await expect(accept(ctx, nontext as SessionEvent)).rejects.toThrow(/section attribution/)
      for (const marker of ['complete', 'reset']) {
        await expect(accept(ctx, withSource({ ...message.source, [marker]: false }))).rejects.toThrow(/system prompt marker/)
      }
      for (const source of [
        { ...message.source, reset: true },
        { kind: 'system-prompt', reset: true, sections: [] },
        { kind: 'system-prompt', sections: [{ ...section, noticeIndex: [0, 2] }] },
        { kind: 'system-prompt', sections: [{ ...section, noticeIndex: [] }] },
        { kind: 'system-prompt', sections: [{ name: 'policy', state: 'retired', noticeIndex: [0] }] },
        { kind: 'system-prompt', sections: [{ name: 'policy', order: 0, state: 'retired' }] },
      ]) await expect(accept(ctx, withSource(source))).resolves.toBeDefined()
      for (const source of [
        { kind: 'system-prompt', reset: true },
      ]) await expect(accept(ctx, withSource(source))).rejects.toThrow(/section attribution/)
    }
  })

  for (const [path, accept] of Object.entries(entryPaths)) {
    describe(path, () => {
      it.each(invalidData)('rejects $name with a located error', async ({ event, rule }) => {
        const ctx = await memoryContext()
        const input = structuredClone(event)
        let caught: unknown
        try { await accept(ctx, input) } catch (error: unknown) { caught = error }
        expect(caught).toBeInstanceOf(Error)
        expect(caught).not.toBeInstanceOf(TypeError)
        expect((caught as Error).message).toMatch(rule)
        expect((caught as Error).message).toMatch(/(?:seq|index) 0/)
        expect(input).toEqual(event)
      })

      it('accepts absent optional fields, nonempty fields, and optional failure identity', async () => {
        const ctx = await memoryContext()
        const events = [
          requestEvent({ header: { config }, reason: 'initial' }),
          requestEvent({ header: { config, extension: { nested: true }, tools: [{ name: 'tool', description: '', parameters: {} }], adapterDefaults: { maxTokens: true } }, reason: 'initial' }),
          toolEvent(toolData(false)),
          toolEvent(toolData(true)),
          toolEvent({ ...toolData(true), error: failure }),
        ]
        for (const event of events) await expect(accept(ctx, structuredClone(event))).resolves.toBeDefined()
      })
    })
  }

  it('preserves nested header, source, and data extras without normalizing accepted events', async () => {
    const ctx = await memoryContext()
    const message = createSystemMessage('prompt')
    const events: SessionEvent[] = [
      requestEvent({ header: { config, extra: { nested: [true, null] } }, reason: 'initial', extra: ['retained'] }),
      { type: 'system/message', seq: SessionSeq(0), time: 1, surfaceOp: 'append', data: {
        turn: 1, step: 1, message: { ...message, source: { ...message.source, extra: { nested: true } } }, extra: ['retained'],
      } } as unknown as SessionEvent,
    ]
    for (const event of events) {
      for (const [path, accept] of Object.entries(entryPaths)) {
        const copy = structuredClone(event)
        await expect(accept(ctx, copy)).resolves.toBeDefined()
        expect(copy).toEqual(event)
        if (path === 'adopt' || path === 'snapshot') expect(await accept(ctx, copy)).toEqual(event)
      }
      expect((await fixtureSession(ctx, id, [event])).eventAt(SessionSeq(0))).toEqual(event)
    }
  })

  it('rejects any own header.system even when its value is undefined at adoption', () => {
    const event = requestEvent({ header: { config, system: undefined }, reason: 'initial' })
    expect(() => adoptSessionEvent(event)).toThrow(/must omit header.system/)
  })

  it('adopts an assistant message and freezes its identified message', () => {
    const event: SessionEvent<'assistant/message'> = {
      type: 'assistant/message', seq: SessionSeq(0), time: 1, surfaceOp: 'append',
      data: { turn: 1, step: 1, stream: [], message: createMessage({
        role: 'assistant', content: [{ type: 'text', text: 'answer' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }) },
    }
    const owned = structuredClone(event)
    expect(adoptSessionEvent(owned)).toBe(owned)
    expect(Object.isFrozen(owned.data.message)).toBe(true)
    expect(Object.isFrozen(owned.data.message.content)).toBe(true)
    expect(snapshotSessionEvent(event)).toEqual(event)
  })

  it.each([null, 'invalid'])('rejects a non-object restored request config (%j)', async (config) => {
    const ctx = await memoryContext()
    const event = requestEvent({ header: { config }, reason: 'initial' })
    await expect(fixtureSession(ctx, id, [event])).rejects.toThrow('lacks provider/model')
    expect(() => fixtureRestored(ctx, id, [event], { ...header }, SessionLogOffset(0), 'detached'))
      .toThrow('lacks provider/model')
  })

  it('updates the frozen request-header cache only for accepted snapshots', async () => {
    const ctx = await memoryContext()
    const session = await fixtureSession(ctx, id)
    session.append('request/header', { header: { config, tools: [{ name: 'tool', description: '', parameters: {} }] }, reason: 'initial' })
    const first = session.requestHeader()
    expect(first).toEqual({ config, tools: [{ name: 'tool', description: '', parameters: {} }] })
    expect(Object.isFrozen(first)).toBe(true)
    expect(session.requestHeader()).toBe(first)
    expect(() => appendEvent(session, requestEvent({ header: { config, system: '' }, reason: 'change' })))
      .toThrow(/must omit header.system/)
    expect(session.requestHeader()).toBe(first)
    session.append('request/header', { header: { config }, reason: 'change' })
    expect(session.requestHeader()).toEqual({ config })
    expect(first).toEqual({ config, tools: [{ name: 'tool', description: '', parameters: {} }] })
  })

  it.each(['detached', 'shared-frozen'] as const)('prepares owned restored events without publication (%s)', async (eventState) => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const fiber = ctx.plugin(SessionStore)
    await fiber
    await ctx.plugin(MemorySessionDataService)
    try {
      const event = requestEvent({ header: { config }, reason: 'initial' })
      const created = vi.fn()
      ctx.on('session/created', created)
      const prepared = await fixturePrepared(ctx, id, {
        seed: [event], meta: { ...header }, inheritedEventCount: SessionLogOffset(0), eventState,
      })
      expect(prepared.eventAt(SessionSeq(0))).toBe(event)
      expect(prepared.requestHeader()).toEqual({ config })
      expect(ctx.sessions.get(id)).toBeUndefined()
      expect(created).not.toHaveBeenCalled()
      const invalid = requestEvent({ header: { config, tools: [] }, reason: 'initial' })
      await expect(fixturePrepared(ctx, id, {
        seed: [invalid], meta: { ...header }, inheritedEventCount: SessionLogOffset(0), eventState,
      })).rejects.toThrow(/must omit empty tools/)
      expect(ctx.sessions.get(id)).toBeUndefined()
      expect(created).not.toHaveBeenCalled()
    } finally {
      await fiber.dispose()
    }
  })

  it('does not publish rejected appends or seeds or change derived state', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const fiber = ctx.plugin(SessionStore)
    await fiber
    await ctx.plugin(MemorySessionDataService)
    try {
      const session = await fixtureLive(ctx, id)
      const created = vi.fn()
      const published = vi.fn()
      ctx.on('session/created', created)
      ctx.on('session/event', published)
      const events = session.snapshotEvents()
      const messages = session.deriveMessages()
      for (const { event } of invalidData) {
        expect(() => appendEvent(session, event)).toThrow()
        await expect(fixtureLive(ctx, brandString<SessionId>('invalid-seed'), { seed: [event] })).rejects.toThrow()
        expect(ctx.sessions.get(brandString<SessionId>('invalid-seed'))).toBeUndefined()
        expect(session.seq).toBe(0)
        expect(session.snapshotEvents()).toBe(events)
        expect(session.surface.nodes).toEqual([])
        expect(session.surface.replaceGeneration).toBe(0)
        expect(session.deriveMessages()).toEqual(messages)
        expect(session.requestHeader()).toBeUndefined()
      }
      expect(created).not.toHaveBeenCalled()
      expect(published).not.toHaveBeenCalled()
    } finally {
      await fiber.dispose()
    }
  })

  it.each([null, [], 1, 'invalid'])('reports malformed restored event envelopes without TypeError (%j)', async (value) => {
    const ctx = await memoryContext()
    expect(() => fixtureRestored(ctx, id, [value] as never, { ...header }, SessionLogOffset(0), 'detached'))
      .toThrow('seed event at index 0 has an invalid event envelope')
  })
})

const invalidOps = [
  { op: 'replace', start: 0, end: 0 },
  { op: 'replace', start: 0, endSeq: 0 },
  { op: 'replace', startSeq: 0, end: 0 },
  { op: 'replace', startSeq: 0, endSeq: 0, start: 0 },
  { op: 'replace', startSeq: 0, endSeq: 0, end: 0 },
  { op: 'replace', startSeq: 0, endSeq: 0, extra: true },
  { op: 'replace', startSeq: -1, endSeq: 0 },
]

function userEvent(): SessionEvent<'user/message'> {
  return {
    type: 'user/message', seq: SessionSeq(0), time: 1,
    data: createUserMessage({ content: [], source: { kind: 'user' } }), surfaceOp: 'append',
  }
}

describe('canonical event-local surface metadata', () => {
  for (const [path, accept] of Object.entries(entryPaths)) {
    it.each(invalidOps)(path + ' rejects noncanonical replace keys (%j)', async (surfaceOp) => {
      const ctx = await memoryContext()
      await expect(accept(ctx, { ...userEvent(), surfaceOp } as unknown as SessionEvent)).rejects.toThrow(/invalid replace surfaceOp/)
    })

    it(path + ' requires markers and forbids non-surface and assistant source-event references', async () => {
      const ctx = await memoryContext()
      const { surfaceOp: _op, ...markerless } = userEvent()
      await expect(accept(ctx, markerless as SessionEvent)).rejects.toThrow(/requires a surfaceOp marker/)
      await expect(accept(ctx, { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 }, surfaceOp: 'append' } as never))
        .rejects.toThrow(/not surface-eligible/)
      await expect(accept(ctx, { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 }, sourceEventSeqs: [0] } as never))
        .rejects.toThrow(/not surface-eligible/)
      const assistant = {
        ...userEvent(), type: 'assistant/message', sourceEventSeqs: [0],
        data: { turn: 1, step: 1, stream: [], message: createMessage({
          role: 'assistant', content: [], source: { kind: 'model', provider: 'mock', model: 'mock' },
        }) },
      } as unknown as SessionEvent
      await expect(accept(ctx, assistant)).rejects.toThrow(/cannot carry sourceEventSeqs/)
    })
  }

  it.each(['extension/event', 'tool/code-dispatch', 'tool/code-dispatch-start'])('retains opaque ignorable %s metadata without deriving messages', async (type) => {
    const ctx = await memoryContext()
    const event = {
      type, seq: SessionSeq(0), time: 1, data: { nested: { retained: true } }, ignorable: true,
      surfaceOp: { opaque: ['not', 'placement'] }, sourceEventSeqs: { opaque: [null, true] },
    } as unknown as SessionEvent
    for (const [path, accept] of Object.entries(entryPaths)) {
      if (path === 'append' || path === 'batch') continue
      await expect(accept(ctx, structuredClone(event))).resolves.toBeDefined()
    }
    const session = await fixtureSession(ctx, id, [event])
    expect(session.eventAt(SessionSeq(0))).toEqual(event)
    expect(session.surface.nodes).toEqual([])
    expect(session.deriveMessages()).toEqual([])
  })

  it.each(['turn/start', 'assistant/attempt', 'request/context', 'session/title', 'tool/ptc-dispatch'])('rejects known log-only %s metadata even when ignorable', async (type) => {
    const ctx = await memoryContext()
    for (const metadata of [{ surfaceOp: 'append' }, { sourceEventSeqs: [0] }]) {
      const event = {
        type, seq: SessionSeq(0), time: 1, data: { turn: 1, step: 1, stream: [] }, ignorable: true, ...metadata,
      } as unknown as SessionEvent
      for (const accept of Object.values(entryPaths)) await expect(accept(ctx, event)).rejects.toThrow(/not surface-eligible/)
    }
  })

  it('requires system placement and preserves system data and source-event references on head replacements', async () => {
    const ctx = await memoryContext()
    const session = await fixtureSession(ctx, id)
    const data = { turn: 1, step: 1, message: createSystemMessage('head'), extra: { nested: true } }
    const head = session.append('system/message', data, { surfaceOp: 'append' })
    const next = session.append('system/message', { ...data, message: createSystemMessage('next') }, {
      surfaceOp: { op: 'replace', startSeq: head.seq, endSeq: head.seq }, sourceEventSeqs: [head.seq],
    })
    expect(next.data).toEqual({ ...data, message: next.data.message })
    expect(session.surface.nodes).toEqual([next.seq])
    expect(session.deriveMessages()).toEqual([next.data.message])
    const { surfaceOp: _op, ...markerless } = head
    for (const accept of Object.values(entryPaths)) {
      await expect(accept(ctx, markerless as SessionEvent)).rejects.toThrow(/requires a surfaceOp marker/)
    }
  })

  it.each([1, 2])('adoption rejects current or future replacement endpoints (%s)', (endpoint) => {
    const event = { ...userEvent(), seq: SessionSeq(1), surfaceOp: { op: 'replace', startSeq: SessionSeq(endpoint), endSeq: SessionSeq(0) } } as SessionEvent
    expect(() => adoptSessionEvent(event)).toThrow(/must reference earlier events/)
    expect(() => snapshotSessionEvent(event)).toThrow(/must reference earlier events/)
  })

  it('adoption validates only local metadata, not referenced history or endpoint order', () => {
    const event: SessionEvent<'user/message'> = { ...userEvent(), seq: SessionSeq(12), surfaceOp: { op: 'replace', startSeq: SessionSeq(11), endSeq: SessionSeq(4) }, sourceEventSeqs: [SessionSeq(11), SessionSeq(4)] }
    expect(adoptSessionEvent(event)).toBe(event)
    expect(snapshotSessionEvent(event)).toEqual(event)
  })

  it('requires surface intent on event variants and forbids assistant source-event references in types', () => {
    expectTypeOf<SurfaceEvent>().toEqualTypeOf<SessionEvent<SurfaceEventType>>()
    expectTypeOf<Omit<SessionEvent<'user/message'>, 'surfaceOp'>>().not.toExtend<SessionEvent<'user/message'>>()
    expectTypeOf<{ surfaceOp: 'append'; sourceEventSeqs: SessionSeq[] }>().not.toExtend<SurfaceIntent<'assistant/message'>>()
    expectTypeOf<{ op: 'replace'; start: SessionSeq; end: SessionSeq }>().not.toExtend<SurfaceOp>()
    expectTypeOf<SessionEvent<'system/message'>['surfaceOp']>().toEqualTypeOf<SurfaceOp>()
    expectTypeOf<SurfaceIntent<'system/message'>['sourceEventSeqs']>().toEqualTypeOf<SessionSeq[] | undefined>()
    expectTypeOf<SessionEvent<'user/message'>['surfaceOp']>().toEqualTypeOf<SurfaceOp>()
    expectTypeOf<SessionEvent<'assistant/message'>['sourceEventSeqs']>().toEqualTypeOf<undefined>()
    expectTypeOf<SessionEvent<'turn/start'>['surfaceOp']>().toEqualTypeOf<undefined>()
    expectTypeOf<SessionEvent<'turn/start'>['sourceEventSeqs']>().toEqualTypeOf<undefined>()
    expectTypeOf<SurfaceIntent<'assistant/message'>['sourceEventSeqs']>().toEqualTypeOf<undefined>()
    expectTypeOf<Extract<SurfaceOp, { op: 'replace' }>['startSeq']>().toEqualTypeOf<SessionSeq>()
    expectTypeOf<Extract<SurfaceOp, { op: 'replace' }>['endSeq']>().toEqualTypeOf<SessionSeq>()
  })
})
