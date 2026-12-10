/**
 * The message-feedback projection unit: pure folds over handcrafted events,
 * plus registration on the real Session projection registry over a real
 * Session lifecycle and the registry restore a cold list performs.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { buildSessionHeader, SessionLogOffset, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { checkpointRowsOf, createLiveSession, MemorySessionDataService, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { MessageFeedbackItem, MessageFeedbackVersion } from '../src/types.ts'
import { messageFeedbackProjection, type MessageFeedbackState } from '../src/message-feedback-projection.ts'

const OWNER = 'projection-owner'
const OTHER = 'projection-other'
const header = buildSessionHeader(brandString<SessionId>(OWNER))
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function item(id: string, n: number, rating: 'positive' | 'negative' = 'positive'): MessageFeedbackItem {
  return Object.freeze({
    messageId: id as MessageId,
    rating,
    note: `note ${id}`,
    version: UUID(n) as MessageFeedbackVersion,
    createdAt: 10,
    updatedAt: 20,
  })
}

function put(seq: number, owner: string, value: MessageFeedbackItem): SessionEvent {
  return { type: 'feedback/message-put', seq, time: 1, data: { sessionId: brandString<SessionId>(owner), item: value } } as SessionEvent
}

function del(seq: number, owner: string, messageId: string): SessionEvent {
  return { type: 'feedback/message-delete', seq, time: 1, data: { sessionId: brandString<SessionId>(owner), messageId: messageId as MessageId } } as SessionEvent
}

type AssistantMessage = ReturnType<typeof createAssistantMessage>

function assistantEvent(seq: number, text: string, surfaceOp: 'append' | 'replace' = 'append'): SessionEvent {
  const message = createAssistantMessage({ content: text === '' ? [] : [{ type: 'text', text }], source: { provider: 'test', model: 'test' } })
  return { type: 'assistant/message', seq, time: 1, surfaceOp, data: { message, stream: [], turn: 1, step: 1 } } as never
}

const INITIAL = messageFeedbackProjection.init(header, SessionLogOffset(0))
const apply = (state: MessageFeedbackState, event: SessionEvent) => messageFeedbackProjection.apply(state, event)

describe('messageFeedbackProjection', () => {
  it('starts empty for its owner and validates plain JSON state', () => {
    expect(INITIAL).toEqual({ owner: OWNER, items: [], targets: [] })
    const roundTripped: unknown = JSON.parse(JSON.stringify(INITIAL))
    expect(messageFeedbackProjection.stateSchema.parse(roundTripped)).toEqual(INITIAL)
    expect(messageFeedbackProjection.key).toBe('messageFeedback')
    expect(messageFeedbackProjection.stateVersion).toBe(1)
    const schema = messageFeedbackProjection.stateSchema
    expect(schema.safeParse({ owner: '', items: [], targets: [] }).success).toBe(false)
    expect(schema.safeParse({ owner: OWNER, items: [{ messageId: 'a' }], targets: [] }).success).toBe(false)
    expect(schema.safeParse({ owner: OWNER, items: [], targets: [1] }).success).toBe(false)
  })

  it('records ratable assistant messages from accepted surface appends only', () => {
    const first = assistantEvent(0, 'one')
    const afterFirst = apply(INITIAL, first)
    const firstId = (first.data as { message: AssistantMessage }).message.id
    expect(afterFirst.targets).toEqual([firstId])
    expect(apply(afterFirst, first)).toBe(afterFirst)
    expect(apply(afterFirst, assistantEvent(1, ''))).toBe(afterFirst)
    expect(apply(afterFirst, assistantEvent(2, 'replacement', 'replace'))).toBe(afterFirst)
    expect(apply(afterFirst, assistantEvent(3, 'two')).targets).toHaveLength(2)
  })

  it('adds items, replaces one in place, appends new ids, and deletes', () => {
    const a1 = item('a', 1)
    const b = item('b', 2, 'negative')
    const a2 = item('a', 3, 'negative')
    let state = INITIAL
    state = apply(state, put(0, OWNER, a1))
    const rated = apply(state, assistantEvent(1, 'one'))
    expect(rated.targets).toHaveLength(1)
    expect(rated.targets).toHaveLength(1)
    state = apply(state, put(1, OWNER, b))
    expect(state.items.map(entry => [entry.messageId, entry.version])).toEqual([['a', a1.version], ['b', b.version]])
    state = apply(state, put(2, OWNER, a2))
    expect(state.items.map(entry => entry.messageId)).toEqual(['a', 'b'])
    expect(state.items[0]).toMatchObject({ rating: 'negative', version: a2.version })
    state = apply(state, del(3, OWNER, 'a'))
    expect(state.items.map(entry => entry.messageId)).toEqual(['b'])
  })

  it('returns the identical state for no-op deletes, foreign-owner events, and unrelated events', () => {
    const state = apply(INITIAL, put(0, OWNER, item('a', 1)))
    expect(apply(state, del(1, OWNER, 'missing'))).toBe(state)
    expect(apply(state, put(1, OTHER, item('x', 4)))).toBe(state)
    expect(apply(state, del(1, OTHER, 'a'))).toBe(state)
    expect(apply(state, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } } as SessionEvent)).toBe(state)
  })

  it('rejects malformed put and delete payloads', () => {
    const malformedPut = { type: 'feedback/message-put', seq: 0, time: 1, data: { sessionId: OWNER, item: { messageId: 'a', rating: 'neutral' } } } as never
    const malformedDelete = { type: 'feedback/message-delete', seq: 0, time: 1, data: { sessionId: OWNER } } as never
    expect(() => apply(INITIAL, malformedPut)).toThrow()
    expect(() => apply(INITIAL, malformedDelete)).toThrow()
  })

  it('treats object-prototype names as ordinary message ids across a JSON round trip', () => {
    const prototypeName = assistantEvent(0, 'one')
    const message = (prototypeName.data as { message: AssistantMessage }).message
    const named = { ...prototypeName, data: { ...prototypeName.data, message: { ...message, id: '__proto__' as MessageId } } } as never
    let state = apply(INITIAL, named)
    state = apply(state, put(1, OWNER, item('__proto__', 1)))
    state = apply(state, put(2, OWNER, item('constructor', 2)))
    expect(state.targets).toEqual(['__proto__'])
    const parsed = messageFeedbackProjection.stateSchema.parse(JSON.parse(JSON.stringify(state)))
    expect(parsed).toEqual(state)
    expect(parsed.items.map(entry => entry.messageId)).toEqual(['__proto__', 'constructor'])
    expect(parsed.targets.includes('__proto__')).toBe(true)
    expect(Object.getPrototypeOf(parsed.items)).toBe(Array.prototype)
    expect(Object.getPrototypeOf(parsed.targets)).toBe(Array.prototype)
    const next = apply(parsed, put(3, OWNER, item('__proto__', 3, 'negative')))
    expect(next.items.map(entry => [entry.messageId, entry.version])).toEqual([['__proto__', UUID(3)], ['constructor', UUID(2)]])
    expect(apply(next, del(4, OWNER, '__proto__')).items.map(entry => entry.messageId)).toEqual(['constructor'])
  })

  it('reproduces the old full scan order and versions for a replayed log', () => {
    const events = [
      put(0, OWNER, item('a', 1)),
      put(1, OWNER, item('b', 2)),
      put(2, OWNER, item('a', 3, 'negative')),
      del(3, OWNER, 'missing'),
      put(4, OWNER, item('c', 4)),
      del(5, OWNER, 'b'),
    ]
    const state = events.reduce(apply, INITIAL)
    expect(state.items.map(entry => [entry.messageId, entry.version])).toEqual([['a', UUID(3)], ['c', UUID(4)]])
  })

  it('restores a checkpoint baseline and folds the suffix to the full value on the real registry', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      const handle = await ctx.sessionProjections.register(messageFeedbackProjection)
      const session = await createLiveSession(ctx, { id: brandString<SessionId>('projection-registry') })
      expect(handle.stateOf(session)).toEqual({ owner: session.id, items: [], targets: [] })
      session.append('turn/start', { turn: 1 })
      session.append('step/start', { turn: 1, step: 1 })
      const first = createAssistantMessage({ content: [{ type: 'text', text: 'First answer' }], source: { provider: 'test', model: 'test' } })
      session.append('assistant/message', { message: first, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
      const second = createAssistantMessage({ content: [{ type: 'text', text: 'Second answer' }], source: { provider: 'test', model: 'test' } })
      session.append('assistant/message', { message: second, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
      const empty = createAssistantMessage({ content: [], source: { provider: 'test', model: 'test' } })
      session.append('assistant/message', { message: empty, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
      const rate = (value: MessageFeedbackItem) => session.append('feedback/message-put', { sessionId: session.id, item: value })
      rate(item(first.id, 1))
      const liveAtCheckpoint = handle.stateOf(session)
      expect(liveAtCheckpoint.targets).toEqual([first.id, second.id])
      expect(liveAtCheckpoint.items.map(entry => entry.messageId)).toEqual([first.id])
      const checkpoint = checkpointRowsOf(ctx, session).messageFeedback
      if (checkpoint === undefined) throw new Error('projection checkpoint row is missing')
      expect(checkpoint.ver).toBe(1)
      expect(checkpoint.seq).toBe(session.seq - 1)
      const baseline = structuredClone(checkpoint.val) as MessageFeedbackState
      expect(baseline).toEqual(liveAtCheckpoint)

      rate(item(first.id, 3, 'negative'))
      rate(item(second.id, 2))
      session.append('feedback/message-delete', { sessionId: session.id, messageId: first.id })
      const full = handle.stateOf(session)
      expect(full.items.map(entry => [entry.messageId, entry.version])).toEqual([[second.id, UUID(2)]])
      const events = session.snapshotEvents()
      let replayed = baseline
      for (const event of events.slice(checkpoint.seq + 1)) replayed = apply(replayed, event)
      expect(replayed).toEqual(full)

      const restored = restoreCheckpoint(ctx, {}, {
        header: session.header, events, inheritedEventCount: session.inheritedEventCount, eventState: 'shared-frozen',
      })
      const row = restored.checkpoint[messageFeedbackProjection.key]
      if (row === undefined) throw new Error('restored projection row is missing')
      expect(row.ver).toBe(1)
      expect(row.seq).toBe(session.seq - 1)
      const cold = messageFeedbackProjection.stateSchema.parse(row.val)
      expect(cold).toEqual(full)
      expect(cold.items).toEqual(full.items)
      expect(cold.targets).toEqual(full.targets)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
