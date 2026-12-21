/**
 * `resolveForkBoundary`: each cut kind resolves over the stored events to the
 * inclusive seq its child inherits through, or to nothing when no stored event
 * satisfies it.
 */
// Type-only: the `runtime-context` member of MessageSourceMap.
import type {} from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type MessageId, type MessageSource } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId, SurfaceOp } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { forkUnavailableMessage, resolveForkBoundary, type ForkCut } from '../src/fork-cut.ts'

const sessionId = brandString<SessionId>('source')
const mid = (id: string): MessageId => brandString<MessageId>(id)

/** One event of a log under construction; `log` assigns the seq and time. */
type Draft = { readonly [K in SessionEvent['type']]: Omit<SessionEvent<K>, 'seq' | 'time'> }[SessionEvent['type']]

const message = (id: string, source: MessageSource = { kind: 'user' }) =>
  ({ ...createUserMessage({ content: [{ type: 'text', text: id }], source }), id: mid(id) })
const turnStart = (turn: number): Draft => ({ type: 'turn/start', data: { turn } })
const turnEnd = (turn: number): Draft => ({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
const stepStart = (turn: number, step: number): Draft => ({ type: 'step/start', data: { turn, step } })
const stepEnd = (turn: number, step: number): Draft => ({ type: 'step/end', data: { turn, step } })
const title = (text: string): Draft => ({ type: 'session/title', data: { title: text, messageSeqs: [], source: { kind: 'user' } } })
const queued = (id: string): Draft => ({ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [message(id)] } })
const userMessage = (id: string, source?: MessageSource, surfaceOp: SurfaceOp = 'append'): Draft =>
  ({ type: 'user/message', surfaceOp, data: message(id, source) })
/** The runtime-context snapshot a step appends after its input. */
const snapshot = (id: string): Draft => userMessage(id, { kind: 'runtime-context', form: 'snapshot', sections: [] })

function log(...drafts: readonly Draft[]): SessionEvent[] {
  return drafts.map((draft, seq): SessionEvent => ({ ...draft, seq: SessionSeq(seq), time: seq }))
}

/** Seq of the first event of `type`, counting from occurrence `nth`. */
function seqOf(events: readonly SessionEvent[], type: string, nth = 0): SessionSeq {
  return events.filter(event => event.type === type)[nth]!.seq
}

describe('exact', () => {
  const events = log(turnStart(1), userMessage('m1'), turnEnd(1))

  it.each([0, 1, 2])('resolves the stored event %i to itself', (seq) => {
    expect(resolveForkBoundary(events, { kind: 'exact', seq: SessionSeq(seq) })).toBe(seq)
  })

  it('resolves no event beyond the stored log or in an empty log', () => {
    expect(resolveForkBoundary(events, { kind: 'exact', seq: SessionSeq(3) })).toBeUndefined()
    expect(resolveForkBoundary([], { kind: 'exact', seq: SessionSeq(0) })).toBeUndefined()
  })
})

describe('latest-completed-turn', () => {
  const cut: ForkCut = { kind: 'latest-completed-turn' }

  it('resolves the last turn/end', () => {
    expect(resolveForkBoundary(log(turnStart(1), turnEnd(1), turnStart(2), turnEnd(2)), cut)).toBe(3)
  })

  it('extends over the standalone events after the last turn/end', () => {
    expect(resolveForkBoundary(log(turnStart(1), turnEnd(1), title('a'), title('b')), cut)).toBe(3)
  })

  it.each([
    ['the next turn/start', turnStart(2)],
    ['queued input', queued('later')],
    ['an appended user/message', userMessage('summary')],
  ])('stops before %s', (_name, next) => {
    expect(resolveForkBoundary(log(turnStart(1), turnEnd(1), title('a'), next, title('b')), cut)).toBe(2)
  })

  it('keeps a replacing user/message in the standalone tail', () => {
    const replacing = userMessage('replaced', undefined, { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) })
    expect(resolveForkBoundary(log(turnStart(1), turnEnd(1), replacing), cut)).toBe(2)
  })

  it('resolves no event before any turn ends', () => {
    expect(resolveForkBoundary(log(turnStart(1), userMessage('m1')), cut)).toBeUndefined()
    expect(resolveForkBoundary([], cut)).toBeUndefined()
  })
})

describe('latest-started', () => {
  const cut: ForkCut = { kind: 'latest-started' }

  it('resolves the last stored event of a completed or a running turn', () => {
    expect(resolveForkBoundary(log(turnStart(1), turnEnd(1), title('a')), cut)).toBe(2)
    expect(resolveForkBoundary(log(turnStart(1), stepStart(1, 1), userMessage('m1')), cut)).toBe(2)
  })

  it('resolves no event before the first turn starts', () => {
    expect(resolveForkBoundary(log(title('only metadata'), queued('m1')), cut)).toBeUndefined()
    expect(resolveForkBoundary([], cut)).toBeUndefined()
  })
})

describe('message-before', () => {
  const before = (messageId: string): ForkCut => ({ kind: 'message-before', messageId: mid(messageId) })
  /** Two completed turns, then turn 3 with two steps; `steer` is the steering message that starts step 2. */
  const events = log(
    turnStart(1), stepStart(1, 1), userMessage('m1'), snapshot('ctx1'), stepEnd(1, 1), turnEnd(1),
    title('after turn 1'),
    queued('m2'),
    turnStart(2), stepStart(2, 1), userMessage('m2'), stepEnd(2, 1), turnEnd(2),
    turnStart(3), stepStart(3, 1), userMessage('m3'), userMessage('m3b'), snapshot('ctx3'), stepEnd(3, 1),
    title('between steps'),
    stepStart(3, 2), userMessage('steer'), snapshot('ctx3b'), userMessage('steer2'), stepEnd(3, 2), turnEnd(3),
    userMessage('summary'),
  )

  it('resolves the first message of a turn to the completed prefix before that turn', () => {
    // Turn 2's prefix is turn 1 through its standalone tail, before the input queued for turn 2.
    expect(resolveForkBoundary(events, before('m2'))).toBe(seqOf(events, 'session/title'))
    // Turn 3's prefix ends at turn 2's turn/end: turn 3's own turn/start and step/start are not inherited.
    expect(resolveForkBoundary(events, before('m3'))).toBe(seqOf(events, 'turn/end', 1))
  })

  it('resolves no event for the first message of the first turn', () => {
    expect(resolveForkBoundary(events, before('m1'))).toBeUndefined()
  })

  it('resolves the first message of a later step to the previous step end and its standalone tail', () => {
    const boundary = resolveForkBoundary(events, before('steer'))
    expect(boundary).toBe(seqOf(events, 'session/title', 1))
    // The completed first step of the turn is inherited; the steering step's step/start is not.
    expect(boundary).toBeGreaterThan(seqOf(events, 'step/end', 2))
    expect(boundary).toBeLessThan(seqOf(events, 'step/start', 3))
  })

  it('resolves a later message of the same step to the event before it, skipping context snapshots', () => {
    const at = (id: string): number => events.findIndex(event => event.type === 'user/message' && event.data.id === mid(id))
    // `m3b` directly follows `m3`.
    expect(resolveForkBoundary(events, before('m3b'))).toBe(at('m3'))
    // `steer2` follows a context snapshot, which the cut leaves out.
    expect(resolveForkBoundary(events, before('steer2'))).toBe(at('steer'))
  })

  it.each([
    ['an unknown message', 'missing'],
    ['a message appended after its turn ended', 'summary'],
  ])('resolves no event for %s', (_name, id) => {
    expect(resolveForkBoundary(events, before(id))).toBeUndefined()
  })

  it('resolves no event for a message that is only queued, or that precedes any step', () => {
    expect(resolveForkBoundary(log(turnStart(1), turnEnd(1), queued('pending')), before('pending'))).toBeUndefined()
    expect(resolveForkBoundary(log(turnStart(1), turnEnd(1), turnStart(2), userMessage('early')), before('early'))).toBeUndefined()
    expect(resolveForkBoundary(log(userMessage('seeded'), turnStart(1)), before('seeded'))).toBeUndefined()
  })
})

describe('forkUnavailableMessage', () => {
  const events = log(turnStart(1), userMessage('m1'))

  it.each<[ForkCut, string]>([
    [{ kind: 'exact', seq: SessionSeq(9) }, 'event 9 does not exist in session "source" (last seq: 1)'],
    [{ kind: 'latest-completed-turn' }, 'session "source" has no completed turn to fork from'],
    [{ kind: 'latest-started' }, 'session "source" has no started turn to fork from'],
    [{ kind: 'message-before', messageId: mid('m1') }, 'session "source" has no stored cut before message "m1"'],
  ])('names the source and the unsatisfied $kind cut', (cut, message) => {
    expect(forkUnavailableMessage(sessionId, events, cut)).toBe(message)
  })

  it('reports an empty stored log', () => {
    expect(forkUnavailableMessage(sessionId, [], { kind: 'exact', seq: SessionSeq(0) }))
      .toBe('event 0 does not exist in session "source" (last seq: none)')
  })
})
