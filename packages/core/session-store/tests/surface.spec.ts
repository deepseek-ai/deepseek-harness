import { memoryContext } from './context.ts'
import type { Context } from '@deepseek-ai/cordis'
import { fixtureRestored, fixtureSession } from './fixtures.ts'
import { describe, expect, it } from 'vitest'
import type { SessionEvent, SurfaceEvent, SurfaceEventType } from '@deepseek-ai/dsh-session'
import {
  type SessionId,
  SessionLogOffset,
  SessionSeq,
  snapshotSessionEvent,
  isAppendSurfaceEvent,
  isReplacementSurfaceEvent,
  isSurfaceEligibleType,
  isSurfaceEvent,
} from '@deepseek-ai/dsh-session'
import { Session, foldSurface } from '@deepseek-ai/dsh-session-store'
import { SurfaceManager } from '../src/surface.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  type MessageId,
  type ToolCallId,
  createMessage,
  createDeveloperMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  freezeMessage,
} from '@deepseek-ai/dsh-llm'
import type { ContextFormed, MessageSource } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
    'watcher': { kind: 'watcher' } & ContextFormed
  }
}

type TestSurfaceOp = 'append' | { op: 'replace'; startSeq: number; endSeq: number }
type CheckpointSource = Extract<MessageSource, { readonly kind: 'compact-checkpoint' }>

/** Build a typed checkpoint source for a surface replacement fixture. */
function checkpointSource(compactionId: string): CheckpointSource {
  return { kind: 'compact-checkpoint', compactionId: compactionId as CheckpointSource['compactionId'] }
}

function surfaceOp(value: TestSurfaceOp): SurfaceEvent['surfaceOp'] {
  return value === 'append'
    ? value
    : { op: 'replace', startSeq: SessionSeq(value.startSeq), endSeq: SessionSeq(value.endSeq) }
}

function replacementMessage(text: string) {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'test' },
  })
}

function sourceSeqs(...values: number[]) {
  return values.map(SessionSeq)
}

/** Build a minimal session with turn boundaries and a single user message. */
async function surfaceSession(ctx: Context): Promise<Session> {
  const s = (await fixtureSession(ctx, brandString<SessionId>('ss')))
  s.append('turn/start', { turn: 1 })
  s.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  s.append('assistant/message', {
    stream: [],
    turn: 1, step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      source: {
        kind: 'model',
        ...{ provider: 'mock', model: 'mock' },
      },
    }),
  }, { surfaceOp: 'append' })
  s.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return s
}

function sourceEventReferenceEvent(seq: SessionSeq, sourceEventSeqs: unknown): SessionEvent {
  return {
    type: 'user/message',
    seq,
    time: seq,
    data: createUserMessage({
      content: [], source: { kind: 'user' },
    }),
    surfaceOp: 'append',
    ...sourceEventSeqs === undefined ? {} : { sourceEventSeqs },
  } as unknown as SessionEvent
}

function toolResultEvent(
  seq: SessionSeq,
  callId: string,
  op: TestSurfaceOp = 'append',
  sourceEventSeqs?: number[],
): SessionEvent {
  return {
    type: 'tool/result',
    seq,
    time: seq,
    data: {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: brandString<ToolCallId>(callId),
        content: [{ type: 'text', text: `result ${seq}` }],
        isError: false,
      }),
    },
    surfaceOp: surfaceOp(op),
    ...sourceEventSeqs === undefined ? {} : { sourceEventSeqs: sourceSeqs(...sourceEventSeqs) },
  }
}

describe('foldSurface source-event references', () => {
  it('accepts absent or valid source-event references and complete replacement coverage', () => {
    const events = [
      sourceEventReferenceEvent(SessionSeq(0), undefined),
      sourceEventReferenceEvent(SessionSeq(1), undefined),
      {
        ...sourceEventReferenceEvent(SessionSeq(2), [0, 1]),
        surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 1 }),
      },
    ] as SessionEvent[]
    expect(() => foldSurface(events)).not.toThrow()
  })

  it('rejects source-event references on a non-surface event', () => {
    const event = {
      type: 'turn/start',
      seq: SessionSeq(0),
      time: 1,
      data: { turn: 1 },
      sourceEventSeqs: sourceSeqs(0),
    } as unknown as SessionEvent
    expect(() => foldSurface([event])).toThrow(/cannot carry sourceEventSeqs/)
  })

  it('rejects obsolete Assistant chunk references on an assistant message', () => {
    const event = {
      type: 'assistant/message',
      seq: SessionSeq(0),
      time: 0,
      data: {
        turn: 1,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [],
          source: {
            kind: 'model',
            ...{ provider: 'mock', model: 'mock' },
          },
        }),
        stream: [],
      },
      surfaceOp: 'append',
      sourceEventSeqs: [],
    } as unknown as SessionEvent
    expect(() => foldSurface([event])).toThrow(/embeds its source stream/)
  })

  it.each([
    ['a non-array', [{ ...sourceEventReferenceEvent(SessionSeq(0), undefined), sourceEventSeqs: 'invalid' }], /must be an array/],
    ['an empty array', [sourceEventReferenceEvent(SessionSeq(0), [])], /must not be empty/],
    ['duplicates', [sourceEventReferenceEvent(SessionSeq(0), undefined), sourceEventReferenceEvent(SessionSeq(1), [0, 0])], /must not contain duplicates/],
    ['a sparse array', [sourceEventReferenceEvent(SessionSeq(0), Array<number>(1))], /densely contain/],
    ['a non-number', [{ ...sourceEventReferenceEvent(SessionSeq(0), undefined), sourceEventSeqs: ['0'] }], /non-negative safe integers/],
    ['a fractional number', [sourceEventReferenceEvent(SessionSeq(0), [0.5])], /non-negative safe integers/],
    ['a negative number', [sourceEventReferenceEvent(SessionSeq(0), [-1])], /non-negative safe integers/],
    ['a self reference', [sourceEventReferenceEvent(SessionSeq(0), [0])], /must reference earlier events/],
    ['a non-contiguous event seq', [sourceEventReferenceEvent(SessionSeq(0), undefined), sourceEventReferenceEvent(SessionSeq(2), [1])], /seq 2 is not contiguous; expected 1/],
    ['incomplete replacement coverage', [
      sourceEventReferenceEvent(SessionSeq(0), undefined),
      sourceEventReferenceEvent(SessionSeq(1), undefined),
      { ...sourceEventReferenceEvent(SessionSeq(2), [0]), surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 } },
    ], /missing 1/],
  ] as const)(
    'rejects %s',
    (_name, events, expected) => {
      expect(() => foldSurface(events as unknown as SessionEvent[])).toThrow(expected)
    },
  )
})

describe('foldSurface tool-result rewrites', () => {
  it('rejects a replacement spanning multiple current nodes', () => {
    const events = [
      sourceEventReferenceEvent(SessionSeq(0), undefined),
      sourceEventReferenceEvent(SessionSeq(1), undefined),
      toolResultEvent(SessionSeq(2), 'rewrite', { op: 'replace', startSeq: 0, endSeq: 1 }, [0, 1]),
    ]
    expect(() => foldSurface(events)).toThrow(/must rewrite exactly one current node/)
  })

  it('rejects a replacement targeting a non-result node', () => {
    const events = [
      sourceEventReferenceEvent(SessionSeq(0), undefined),
      toolResultEvent(SessionSeq(1), 'rewrite', { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ]
    expect(() => foldSurface(events)).toThrow(/must target a current tool\/result/)
  })

  it('rejects changes outside tool-result content', () => {
    const events = [
      toolResultEvent(SessionSeq(0), 'original'),
      toolResultEvent(SessionSeq(1), 'changed', { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ]
    expect(() => foldSurface(events)).toThrow(/may change only content/)
  })

  it.each([
    ['toolCallId', { toolCallId: brandString<ToolCallId>('changed') }],
    ['isError', { isError: true }],
  ] as const)('rejects a replacement that changes the result block %s', (_field, patch) => {
    const original = toolResultEvent(SessionSeq(0), 'original')
    const data = original.data as Extract<SessionEvent, { type: 'tool/result' }>['data']
    const replacement = {
      ...original,
      seq: SessionSeq(1),
      time: 1,
      data: {
        ...data,
        message: freezeMessage({
          ...data.message,
          ...patch,
        }),
      },
      surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 0 }),
      sourceEventSeqs: sourceSeqs(0),
    } as SessionEvent
    expect(() => foldSurface([original, replacement])).toThrow(/may change only content/)
  })

  it('compares array-valued rest fields structurally (meta arrays: equal accepted, drifted rejected)', () => {
    const withMeta = (seq: SessionSeq, meta: unknown, op: TestSurfaceOp = 'append', sourceEventSeqs?: number[]): SessionEvent => {
      const event = toolResultEvent(SessionSeq(seq), 'c-meta', op, sourceEventSeqs)
      const data = event.data as Extract<SessionEvent, { type: 'tool/result' }>['data']
      return {
        ...event,
        data: {
          ...data,
          message: freezeMessage({ ...data.message, id: brandString<MessageId>('meta-message') }),
          meta,
        },
      } as SessionEvent
    }
    // Structurally equal arrays (fresh references) pass the rest-field equality.
    expect(() => foldSurface([
      withMeta(SessionSeq(0), { tags: ['a', { n: 1 }] }),
      withMeta(SessionSeq(1), { tags: ['a', { n: 1 }] }, { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ])).not.toThrow()
    // Same length, drifted element: the array branch must reject.
    expect(() => foldSurface([
      withMeta(SessionSeq(0), { tags: ['a'] }),
      withMeta(SessionSeq(1), { tags: ['b'] }, { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ])).toThrow(/may change only content/)
    // Array vs non-array on one side: the mixed-shape guard rejects.
    expect(() => foldSurface([
      withMeta(SessionSeq(0), { tags: ['a'] }),
      withMeta(SessionSeq(1), { tags: 'a' }, { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ])).toThrow(/may change only content/)
    // Same key count, different key names: the hasOwn branch rejects.
    expect(() => foldSurface([
      withMeta(SessionSeq(0), { left: 1 }),
      withMeta(SessionSeq(1), { right: 1 }, { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ])).toThrow(/may change only content/)
    // Different key counts: the key-length branch rejects.
    expect(() => foldSurface([
      withMeta(SessionSeq(0), { one: 1 }),
      withMeta(SessionSeq(1), { one: 1, two: 2 }, { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ])).toThrow(/may change only content/)
  })
})

describe('SurfaceManager', () => {
  it('folds a contiguous window without materializing earlier event sequences', () => {
    const baseSeq = 400_000
    const events = [
      sourceEventReferenceEvent(SessionSeq(baseSeq), undefined),
      sourceEventReferenceEvent(SessionSeq(baseSeq + 1), undefined),
      {
        ...sourceEventReferenceEvent(SessionSeq(baseSeq + 2), [baseSeq]),
        surfaceOp: surfaceOp({ op: 'replace', startSeq: baseSeq, endSeq: baseSeq }),
      },
    ] as SessionEvent[]

    const surface = new SurfaceManager(events, SessionLogOffset(baseSeq))
    expect(surface.nodes).toEqual([baseSeq + 2, baseSeq + 1])
    expect(surface.replaceGeneration).toBe(1)
  })

  it('validates tool-result rewrites against a nonzero window offset', () => {
    const baseSeq = 400_000
    const original = toolResultEvent(SessionSeq(baseSeq), 'call')
    const events: SessionEvent[] = [
      original,
      {
        ...original,
        seq: SessionSeq(baseSeq + 1),
        time: baseSeq + 1,
        surfaceOp: surfaceOp({ op: 'replace', startSeq: baseSeq, endSeq: baseSeq }),
        sourceEventSeqs: sourceSeqs(baseSeq),
      } as SessionEvent,
    ]

    expect(new SurfaceManager(events, SessionLogOffset(baseSeq)).nodes).toEqual([baseSeq + 1])
  })

  it('rejects a replacement that crosses a loaded window head', () => {
    const baseSeq = 400_000
    const events = [
      sourceEventReferenceEvent(SessionSeq(baseSeq), undefined),
      {
        ...sourceEventReferenceEvent(SessionSeq(baseSeq + 1), [baseSeq - 1, baseSeq]),
        surfaceOp: surfaceOp({ op: 'replace', startSeq: baseSeq - 1, endSeq: baseSeq }),
      },
    ] as SessionEvent[]

    expect(() => new SurfaceManager(events, SessionLogOffset(baseSeq)).nodes)
      .toThrow(`surface replace: start seq ${baseSeq - 1} not found in surface`)
  })

  it('shares ordered entries and nested replacement ranges with foldSurface', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('shared-fold')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'b' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    s.append('user/message', replacementMessage('summary'), {
      surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 0 }),
      sourceEventSeqs: sourceSeqs(0),
    })
    s.append('user/message', replacementMessage('summary 2'), {
      surfaceOp: surfaceOp({ op: 'replace', startSeq: 2, endSeq: 1 }),
      sourceEventSeqs: sourceSeqs(2, 1),
    })

    const folded = foldSurface(s.snapshotEvents())
    expect(folded.nodes).toEqual(s.surface.nodes)
    expect(folded.replacements).toEqual([
      { seq: 2, start: 0, end: 0, shadowedSeqs: [0] },
      { seq: 3, start: 2, end: 1, shadowedSeqs: [2, 1] },
    ])
    folded.nodes[0] = SessionSeq(99)
    folded.replacements[0]!.shadowedSeqs.push(SessionSeq(99))
    expect(s.surface.nodes).toEqual([3])
    expect(foldSurface(s.snapshotEvents()).nodes).toEqual([3])
    expect(foldSurface(s.snapshotEvents()).replacements[0]!.shadowedSeqs).toEqual([0])
  })

  it('does not retain fold-only replacement history in incremental state', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('incremental-state')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    s.append('user/message', replacementMessage('b'), {
      surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 0 }),
      sourceEventSeqs: sourceSeqs(0),
    })

    expect(s.surface.nodes).toEqual([1])
    const manager = s.surface as unknown as { _state: object }
    expect(Object.hasOwn(manager._state, 'replacements')).toBe(false)
    expect(foldSurface(s.snapshotEvents()).replacements).toEqual([
      { seq: 1, start: 0, end: 0, shadowedSeqs: [0] },
    ])
  })

  it('foldSurface reports the same invalid replacement failures as the incremental manager', async () => {
    const ctx = await memoryContext()
    const events = [
      sourceEventReferenceEvent(SessionSeq(0), undefined),
      { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } },
      { ...sourceEventReferenceEvent(SessionSeq(2), [0]), surfaceOp: { op: 'replace', startSeq: 1, endSeq: 0 } },
    ] as SessionEvent[]

    expect(() => foldSurface(events)).toThrow(/start seq 1 not found/)
    await expect(fixtureSession(ctx, brandString<SessionId>('shared-fold-invalid'), events)).rejects.toThrow(/start seq 1 not found/)
  })

  it('rejects negative-zero replacement event sequences', () => {
    const event = {
      ...sourceEventReferenceEvent(SessionSeq(0), [0]),
      surfaceOp: { op: 'replace', startSeq: -0, endSeq: -0 },
    } as SessionEvent

    expect(() => foldSurface([event])).toThrow(/invalid replace surfaceOp/)
  })

  it('leaves incremental state unchanged when candidate validation fails', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('atomic-validation')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const surface = s.surface
    const nodes = surface.nodes

    expect(nodes).toEqual(foldSurface(s.snapshotEvents()).nodes)
    expect(surface.replaceGeneration).toBe(0)

    expect(() => s.append(
      'assistant/message',
      {
        stream: [],
        turn: 1, step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 'invalid' }],
          source: {
            kind: 'model',
            ...{ provider: 'mock', model: 'mock' },
          },
        }),
      },
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 0 }) },
    )).toThrow(/missing 0/)

    expect(s.snapshotEvents()).toHaveLength(1)
    expect(s.surface).toBe(surface)
    expect(surface.nodes).toEqual([0])
    expect(surface.replaceGeneration).toBe(0)
    expect(surface.nodes).toEqual(foldSurface(s.snapshotEvents()).nodes)

    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'b' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(surface.nodes).toBe(nodes)
    expect(surface.nodes).toEqual([0, 1])
    expect(surface.replaceGeneration).toBe(0)
    expect(surface.nodes).toEqual(foldSurface(s.snapshotEvents()).nodes)
  })

  it('foldSurface rejects a surface-eligible event without its mandatory marker', () => {
    const malformed = {
      type: 'user/message',
      seq: SessionSeq(0),
      time: 1,
      data: createUserMessage({
        content: [{ type: 'text', text: 'hidden' }], source: { kind: 'user' },
      }),
    } as unknown as SessionEvent

    expect(() => foldSurface([malformed]))
      .toThrow(/surface-eligible and requires a surfaceOp marker/)
  })

  it('foldSurface rejects surfaceOp on a non-surface event', () => {
    const malformed = {
      type: 'turn/start',
      seq: SessionSeq(0),
      time: 1,
      data: { turn: 1 },
      surfaceOp: 'append',
    } as unknown as SessionEvent

    expect(() => foldSurface([malformed]))
      .toThrow(/not surface-eligible and cannot carry surfaceOp/)
  })

  it('folds an ordered sequence list from surfaceOp: append markers', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    const nodes = s.surface.nodes
    // Only the user/message and assistant/message carry surfaceOp: 'append'.
    // The turn boundaries do not have surface markers.
    expect(nodes).toEqual([1, 2])
  })

  it('empty surface yields empty nodes', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('empty')))
    s.append('turn/start', { turn: 1 })
    s.append('step/start', { turn: 1, step: 1 })
    s.append('step/end', { turn: 1, step: 1 })
    s.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(s.surface.nodes.length).toBe(0)
    expect(s.deriveMessages()).toEqual([])
  })

  it('picks up new events incrementally (delta processing)', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    expect(s.surface.nodes.length).toBe(2)
    s.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId: brandString<ToolCallId>('c1'),
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    expect(s.surface.nodes.length).toBe(3)
    expect(s.surface.nodes[2]!).toBe(4) // seq 4: after turn/end at seq 3
  })

  it('replays identically from a seeded log with surface markers', async () => {
    const ctx = await memoryContext()
    const original = (await surfaceSession(ctx))
    original.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId: brandString<ToolCallId>('c1'),
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    const replayed = (await fixtureSession(ctx, brandString<SessionId>('replay'), original.snapshotEvents()))
    expect(replayed.surface.nodes).toEqual([1, 2, 4])
    expect(replayed.deriveMessages()).toEqual(original.deriveMessages())
  })

  it('rebuild with replace operation splices out shadowed nodes', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    s.append('user/message',
      replacementMessage('summary'),
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 1, endSeq: 2 }), sourceEventSeqs: sourceSeqs(1, 2) },
    )
    expect(s.surface.nodes).toEqual([4])
  })

  it('replace with both ends at real nodes splices only the range', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('range')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 0
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'b' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 1
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'c' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 2
    // Replace seq 0 through 1 inclusive: shadow a and b, keep c.
    s.append('user/message',
      replacementMessage('summary'),
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 1 }), sourceEventSeqs: sourceSeqs(0, 1) },
    ) // seq 3
    expect(s.surface.nodes).toEqual([3, 2])
  })

  it('single-node replacement (start === end)', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('single')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 0
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'b' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 1
    // Replace only seq 1 (single node).
    s.append('user/message',
      replacementMessage('x'),
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 1, endSeq: 1 }), sourceEventSeqs: sourceSeqs(1) },
    ) // seq 2
    expect(s.surface.nodes).toEqual([0, 2])
  })

  it('throws when replace start is not found', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('bad-start')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 0
    s.append('turn/start', { turn: 1 })
    expect(() => s.append('user/message',
      replacementMessage('y'),
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 1, endSeq: 0 }), sourceEventSeqs: sourceSeqs(0) },
    )).toThrow(/surface replace: start seq 1 not found/)
  })

  it('throws when replace end is not found', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('bad-end')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 0
    s.append('turn/start', { turn: 1 })
    expect(() => s.append('user/message',
      replacementMessage('y'),
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 1 }), sourceEventSeqs: sourceSeqs(0) },
    )).toThrow(/surface replace: end seq 1 not found/)
  })

  it('throws when start is after end', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('reversed')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 0
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'b' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 1
    // start=1, end=0 would be reversed order.
    expect(() => s.append('user/message',
      replacementMessage('y'),
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 1, endSeq: 0 }), sourceEventSeqs: sourceSeqs(1, 0) },
    )).toThrow(/start seq 1.*after end seq 0/)
  })

  it('sourceEventSeqs is snapshot so caller mutation does not affect logged event', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('immutable')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'source' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const sources = sourceSeqs(0)
    s.append('user/message', replacementMessage('h'), {
      surfaceOp: 'append',
      sourceEventSeqs: sources,
    })
    // Mutate caller's array after append.
    sources.push(SessionSeq(1))
    sources[0] = SessionSeq(99)
    const logged = s.snapshotEvents()[1]! as SurfaceEvent
    expect(logged.sourceEventSeqs).toEqual([0])
  })

  it('replace starting at non-head position preserves surrounding order', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('mid-replace')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 0
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'b' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 1
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'c' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }) // seq 2
    // Replace the middle node (seq 1) only, keeping seq 0 and seq 2.
    s.append('user/message',
      replacementMessage('x'),
      { surfaceOp: surfaceOp({ op: 'replace', startSeq: 1, endSeq: 1 }), sourceEventSeqs: sourceSeqs(1) },
    ) // seq 3
    expect(s.surface.nodes).toEqual([0, 3, 2])
  })

  it('surfaceOp replace object is snapshot so caller mutation is isolated', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('immutable-op')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'a' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const op = { op: 'replace' as const, startSeq: SessionSeq(0), endSeq: SessionSeq(0) }
    s.append('user/message', replacementMessage('s'), {
      surfaceOp: op,
      sourceEventSeqs: sourceSeqs(0),
    })
    // Mutate caller's object after append.
    op.startSeq = SessionSeq(99)
    const logged = s.snapshotEvents()[1]! as SurfaceEvent
    expect(logged.surfaceOp).toEqual({ op: 'replace', startSeq: 0, endSeq: 0 })
  })
})

describe('deriveMessages with surface', () => {
  it('uses the surface path when surface markers are present', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    const messages = s.deriveMessages()
    expect(messages).toHaveLength(2)
    expect(messages[0]!.role).toBe('user')
    expect(messages[0]!.content[0]).toMatchObject({ type: 'text', text: 'hello' })
    expect(messages[1]!.role).toBe('assistant')
    expect(messages[1]!.content[0]).toMatchObject({ type: 'text', text: 'hi' })
  })

  it('surface path skips non-surface events (attempts, boundaries)', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('filter')))
    s.append('turn/start', { turn: 1 })
    s.append('assistant/attempt', {
      turn: 1, step: 1,
      stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [1], texts: ['h', 'i'] }],
    })
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    s.append('assistant/message', {
      stream: [],
      turn: 1, step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'mock' },
        },
      }),
    }, { surfaceOp: 'append' })
    s.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    // Attempts and boundaries are NOT in the surface, so only 2 messages.
    expect(s.deriveMessages()).toHaveLength(2)
  })

  it('deriveMessages via surface respects replace (shadowed nodes are excluded)', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('compacted')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'original' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    s.append('user/message', replacementMessage('compacted'), {
      surfaceOp: surfaceOp({ op: 'replace', startSeq: 0, endSeq: 0 }),
      sourceEventSeqs: sourceSeqs(0),
    })
    // Only the compaction node is visible.
    const messages = s.deriveMessages()
    expect(messages).toHaveLength(1)
    expect(messages[0]!.content[0]).toMatchObject({ type: 'text', text: 'compacted' })
  })

  it('injected-context and user messages appear on surface', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('ctx')))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'file changed' }], source: { kind: 'watcher' },
    }), { surfaceOp: 'append' })
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'focus' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const messages = s.deriveMessages()
    expect(messages).toHaveLength(2)
    expect(messages[0]!.content).toEqual([{ type: 'text', text: 'file changed' }])
    expect(messages[1]!.content).toEqual([{ type: 'text', text: 'focus' }])
  })
})

describe('Session.append surface opts', () => {
  it('records sourceEventSeqs and surfaceOp on a source-derived event', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('opts')))
    s.append('turn/start', { turn: 1 })
    s.append('step/start', { turn: 1, step: 1 })
    const event = s.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'h' }],
        source: { kind: 'test' },
      }),
      { surfaceOp: 'append', sourceEventSeqs: sourceSeqs(0, 1) },
    )
    expect(event.sourceEventSeqs).toEqual([0, 1])
    expect(event.surfaceOp).toBe('append')
    // The logged event matches the returned event.
    expect((s.snapshotEvents()[2]! as SurfaceEvent).sourceEventSeqs).toEqual([0, 1])
    expect((s.snapshotEvents()[2]! as SurfaceEvent).surfaceOp).toBe('append')
  })

  it('deriveMessages skips a surface node that derives to null (empty assistant/message)', async () => {
    const ctx = await memoryContext()
    // An empty-content assistant/message is surface-eligible (it can host usage)
    // but _deriveOneMessage returns null for it, so the surface derivation path's
    // null-check is exercised — the node is on the surface yet produces no message.
    const seed: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'step/start', seq: SessionSeq(1), time: 2, data: { turn: 1, step: 1 } },
      { type: 'assistant/message', seq: SessionSeq(2), time: 3, data: {
        stream: [],
        turn: 1, step: 1,
        message: createMessage({
          role: 'assistant',
          content: [],
          source: {
            kind: 'model',
            ...{ provider: 'mock', model: 'mock' },
          },
        }),
      }, surfaceOp: 'append' },
      { type: 'step/end', seq: SessionSeq(3), time: 4, data: { turn: 1, step: 1 } },
      { type: 'turn/end', seq: SessionSeq(4), time: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    const s = (await fixtureSession(ctx, brandString<SessionId>('nomessage'), seed))
    // The empty assistant/message is on the surface but _deriveOneMessage returns null for it.
    expect(s.deriveMessages()).toHaveLength(0)
  })

  it('a non-surface event carries no surface fields', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('noopts')))
    s.append('turn/start', { turn: 1 })
    expect((s.snapshotEvents()[0] as SessionEvent<SurfaceEventType>).sourceEventSeqs).toBeUndefined()
    expect((s.snapshotEvents()[0] as SessionEvent<SurfaceEventType>).surfaceOp).toBeUndefined()
  })

  it('surfaceOp primitives are not cloned (they are immutable)', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('prim')))
    const event = s.append('assistant/message', {
      stream: [],
      turn: 1, step: 1,
      message: createMessage({
        role: 'assistant',
        content: [],
        source: {
          kind: 'model',
          ...{ provider: 'mock', model: 'mock' },
        },
      }),
    }, { surfaceOp: 'append' })
    // The string 'append' is a primitive — identity-preserving is fine.
    expect(event.surfaceOp).toBe('append')
  })

  it('isSurfaceEvent rejects a surface-eligible type missing its surfaceOp marker', () => {
    // A raw event (not built via append, which mandates the marker) of a
    // surface-eligible type but with no surfaceOp must NOT narrow to a
    // SurfaceEvent — it would otherwise be silently dropped from the surface.
    const noMarker = {
      type: 'user/message', seq: SessionSeq(0), time: 1,
      data: createUserMessage({
        content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' },
      }),
    } as unknown as SessionEvent
    expect(isSurfaceEvent(noMarker)).toBe(false)
    // A non-surface type is rejected too (the type gate).
    const boundary: SessionEvent = { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } }
    expect(isSurfaceEvent(boundary)).toBe(false)
    // A properly-marked surface event narrows.
    const marked = { ...noMarker, surfaceOp: 'append' } as SurfaceEvent
    expect(isSurfaceEvent(marked)).toBe(true)
  })
})

describe('surface type guards', () => {
  it('isSurfaceEligibleType is true only for message-producing types', () => {
    expect(isSurfaceEligibleType('user/message')).toBe(true)
    expect(isSurfaceEligibleType('assistant/message')).toBe(true)
    expect(isSurfaceEligibleType('tool/result')).toBe(true)
    expect(isSurfaceEligibleType('turn/start')).toBe(false)
    expect(isSurfaceEligibleType('assistant/attempt')).toBe(false)
  })

  it('isSurfaceEvent narrows a fully-formed surface event', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    const userMessage = s.snapshotEvents().find(e => e.type === 'user/message')!
    expect(isSurfaceEvent(userMessage)).toBe(true)
  })

  it('isSurfaceEvent rejects a non-surface-eligible type', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    const turnStart = s.snapshotEvents().find(e => e.type === 'turn/start')!
    expect(isSurfaceEvent(turnStart)).toBe(false)
  })

  it('isSurfaceEvent rejects a surface-eligible type missing its surfaceOp marker', () => {
    // A seed/load record may lack its required marker before validation.
    const markerless = {
      type: 'user/message',
      seq: SessionSeq(0),
      time: 0,
      data: createUserMessage({
        content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' },
      }),
    } as unknown as SessionEvent
    expect(isSurfaceEligibleType(markerless.type)).toBe(true)
    expect(isSurfaceEvent(markerless)).toBe(false)
  })

  it('splits surface events into append-origin and replacement by their marker', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'checkpoint' }], source: checkpointSource('surface-compaction-1'),
    }), { surfaceOp: surfaceOp({ op: 'replace', startSeq: 1, endSeq: 2 }), sourceEventSeqs: sourceSeqs(1, 2) })
    const appended = s.snapshotEvents().find(e => e.type === 'user/message')!
    const replacement = s.snapshotEvents().at(-1)!

    expect(isAppendSurfaceEvent(appended)).toBe(true)
    expect(isReplacementSurfaceEvent(appended)).toBe(false)
    expect(isAppendSurfaceEvent(replacement)).toBe(false)
    expect(isReplacementSurfaceEvent(replacement)).toBe(true)
  })

  it('rejects log-only and markerless events from both marker guards', async () => {
    const ctx = await memoryContext()
    const s = (await surfaceSession(ctx))
    const turnStart = s.snapshotEvents().find(e => e.type === 'turn/start')!
    // A surface-eligible type whose mandatory marker is absent has no origin at
    // all: it never entered the surface.
    const markerless = {
      type: 'user/message',
      seq: SessionSeq(0),
      time: 0,
      data: createUserMessage({
        content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' },
      }),
    } as unknown as SessionEvent

    expect(isAppendSurfaceEvent(turnStart)).toBe(false)
    expect(isReplacementSurfaceEvent(turnStart)).toBe(false)
    expect(isAppendSurfaceEvent(markerless)).toBe(false)
    expect(isReplacementSurfaceEvent(markerless)).toBe(false)
  })
})

describe('SurfaceManager.replaceGeneration', () => {
  it('folds the pending log delta on access and counts replaces', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('gen')))
    s.append('turn/start', { turn: 1 })
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'one' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'two' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    // Read the generation FIRST — before nodes — so the getter itself folds
    // the pending delta rather than piggybacking on a nodes read.
    expect(s.surface.replaceGeneration).toBe(0)

    const nodes = s.surface.nodes
    s.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'summary' }], source: checkpointSource('surface-compaction-2'),
    }), { surfaceOp: { op: 'replace', startSeq: nodes[0]!, endSeq: nodes[1]! }, sourceEventSeqs: [nodes[0]!, nodes[1]!] })
    expect(s.surface.replaceGeneration).toBe(1)
  })
})

describe('system/message surface node', () => {
  // Narrow return types: spreading the full SessionEvent union makes every fixture an
  // anonymous union, and the `as SessionEvent` casts the rejection cases need then
  // compare union against union.
  type SystemMessageEvent = SessionEvent<'system/message'>
  type UserMessageEvent = SessionEvent<'user/message'>

  function systemEvent(seq: number, text: string, op: TestSurfaceOp = 'append', sources?: number[]): SystemMessageEvent {
    return {
      type: 'system/message',
      seq: SessionSeq(seq),
      time: seq,
      data: { turn: 1, step: 1, message: createSystemMessage(text) },
      surfaceOp: surfaceOp(op),
      ...sources === undefined ? {} : { sourceEventSeqs: sourceSeqs(...sources) },
    }
  }
  function userEvent(seq: number, op: TestSurfaceOp = 'append', sources?: number[]): UserMessageEvent {
    return {
      type: 'user/message',
      seq: SessionSeq(seq),
      time: seq,
      data: createUserMessage({ content: [{ type: 'text', text: `u${seq}` }], source: { kind: 'user' } }),
      surfaceOp: surfaceOp(op),
      ...sources === undefined ? {} : { sourceEventSeqs: sourceSeqs(...sources) },
    }
  }

  it('projects a system node as the leading system-role message and an empty one as no message', async () => {
    const ctx = await memoryContext()
    const s = (await fixtureSession(ctx, brandString<SessionId>('sys')))
    s.append('turn/start', { turn: 1 })
    s.append('step/start', { turn: 1, step: 1 })
    s.append('system/message', { turn: 1, step: 1, message: createSystemMessage('be brief') }, { surfaceOp: 'append' })
    s.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    expect(s.deriveMessages().map(message => message.role)).toEqual(['system', 'user'])
    expect(s.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'be brief' }])

    const head = s.surface.nodes[0] as SessionSeq
    s.append('system/message', { turn: 1, step: 1, message: createSystemMessage('') }, {
      surfaceOp: { op: 'replace', startSeq: head, endSeq: head },
      sourceEventSeqs: [head],
    })
    expect(s.deriveMessages().map(message => message.role)).toEqual(['user'])
    expect(s.surface.nodes).toHaveLength(2)
  })

  it('replaces node 0 with a new system node and rejects other rewrites of the head', () => {
    const replaced = foldSurface([
      systemEvent(0, 'v1'), userEvent(1), systemEvent(2, 'v2', { op: 'replace', startSeq: 0, endSeq: 0 }, [0]),
    ])
    expect(replaced.nodes).toEqual(sourceSeqs(2, 1))

    expect(() => foldSurface([
      systemEvent(0, 'v1'), userEvent(1),
      userEvent(2, { op: 'replace', startSeq: 0, endSeq: 1 }, [0, 1]),
    ])).toThrow(/node 0 holds the system prompt/)
    expect(() => foldSurface([
      systemEvent(0, 'v1'), userEvent(1), systemEvent(2, 'v2', { op: 'replace', startSeq: 0, endSeq: 1 }, [0, 1]),
    ])).toThrow(/node 0 holds the system prompt/)
  })

  it('leaves later system nodes and a non-system head unprotected', () => {
    const later = foldSurface([
      systemEvent(0, 'v1'), userEvent(1), systemEvent(2, 'v2'), userEvent(3),
      userEvent(4, { op: 'replace', startSeq: 1, endSeq: 3 }, [1, 2, 3]),
    ])
    expect(later.nodes).toEqual(sourceSeqs(0, 4))
    const plainHead = foldSurface([
      userEvent(0), userEvent(1),
      userEvent(2, { op: 'replace', startSeq: 0, endSeq: 1 }, [0, 1]),
    ])
    expect(plainHead.nodes).toEqual(sourceSeqs(2))
  })

  it('orders system nodes by position and keeps them isolated until a batch commits', () => {
    const log: SessionEvent[] = [systemEvent(0, 'Head.'), userEvent(1), systemEvent(2, 'Tail.')]
    const surface = new SurfaceManager(log)
    expect(surface.systemNodes.map(node => node.seq)).toEqual(sourceSeqs(0, 2))
    const inserted = systemEvent(3, 'Inserted.', { op: 'replace', startSeq: 1, endSeq: 1 }, [0, 1, 2])
    const reset = systemEvent(4, '', { op: 'replace', startSeq: 0, endSeq: 0 }, [0, 2, 3])
    reset.data.message = { ...reset.data.message, content: [], source: { kind: 'system-prompt', reset: true, sections: [] } }
    const commit = surface.prepareBatch([inserted, reset])
    expect(surface.systemNodes.map(node => node.seq)).toEqual(sourceSeqs(0, 2))
    log.push(inserted, reset)
    commit()
    expect(surface.systemNodes).toEqual([
      { seq: SessionSeq(4), isEmpty: true },
      { seq: SessionSeq(3), isEmpty: false },
      { seq: SessionSeq(2), isEmpty: false },
    ])
    const replay = new SurfaceManager(log)
    expect(replay.systemNodes).toEqual(surface.systemNodes)
  })

  it('rejects a seeded system/message with a non-system role or non-system-prompt source', async () => {
    const ctx = await memoryContext()
    const good = systemEvent(0, 'v1')
    const badRole = { ...good, data: { ...good.data, message: { ...good.data.message, role: 'user' } } }
    await expect(fixtureSession(ctx, brandString<SessionId>('bad-role'), [badRole as SessionEvent])).rejects.toThrow(/role "system"/)
    const badSource = { ...good, data: { ...good.data, message: { ...good.data.message, source: { kind: 'user' } } } }
    await expect(fixtureSession(ctx, brandString<SessionId>('bad-source'), [badSource as SessionEvent])).rejects.toThrow(/system-prompt source/)
  })
})


describe('developer message history', () => {
  it.each(['user/message', 'developer/message'] as const)('rejects a mismatched developer role in %s at event admission', (type) => {
    const message = createDeveloperMessage({ source: { kind: 'test' }, content: [] })
    const event = {
      type, seq: SessionSeq(0), time: 0, surfaceOp: 'append',
      data: type === 'user/message' ? message : { turn: 1, step: 1, message: { ...message, role: 'user' } },
    } as unknown as SessionEvent
    expect(() => snapshotSessionEvent(event)).toThrow('must occur together')
  })

  it('retains an empty developer node while projecting no message', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('empty-developer')))
    const message = createDeveloperMessage({ source: { kind: 'test' }, content: [] })
    const event = session.append('developer/message', { turn: 1, step: 1, message }, { surfaceOp: 'append' })
    expect(session.snapshotEvents()).toContain(event)
    expect(session.deriveMessages()).toEqual([])
    const restored = fixtureRestored(ctx, session.id, session.snapshotEvents(), session.header, SessionLogOffset(0), 'shared-frozen')
    expect(restored.deriveMessages()).toEqual([])
  })

  it.each(['tool-addition', 'tool-removal'] as const)('rejects %s in user messages at Session admission', async (type) => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('invalid-tool-change')))
    const message = createUserMessage({ source: { kind: 'test' }, content: [{ type, toolName: 'search' }] })
    expect(() => session.append('user/message', message, { surfaceOp: 'append' })).toThrow('developer role')
  })

  it('retains developer blocks through append, replacement, and restoration', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('developer')))
    const message = createDeveloperMessage({ source: { kind: 'test' }, content: [{ type: 'tool-addition', toolName: 'search' }] })
    const headerSeq = session.append('request/header', { reason: 'initial', header: { config: { provider: 'test', model: 'test' }, tools: [{ name: 'search', description: 'Search', parameters: {} }] } }).seq
    const first = session.append('developer/message', { turn: 1, step: 1, headerSeq, message }, { surfaceOp: 'append' })
    expect(session.deriveMessages()).toEqual([message])
    const replacement = createDeveloperMessage({ source: { kind: 'test' }, content: [{ type: 'tool-removal', toolName: 'search' }] })
    session.append('developer/message', { turn: 1, step: 1, message: replacement }, {
      surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: first.seq }, sourceEventSeqs: [first.seq],
    })
    expect(session.deriveMessages()).toEqual([replacement])
    expect(isSurfaceEligibleType('developer/message')).toBe(true)
    const restored = fixtureRestored(ctx, session.id, session.snapshotEvents(), session.header, SessionLogOffset(0), 'shared-frozen')
    expect(restored.deriveMessages()).toEqual([replacement])
  })
})
