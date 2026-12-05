import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { buildForkSeed, SessionLogOffset, type SessionHeaderMeta, type SessionId } from '@deepseek-ai/dsh-session'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import MessageFeedbackService from '../src/index.ts'
import type {
  MessageFeedbackItem,
  MessageFeedbackListResult,
  MessageFeedbackPutRequest,
  MessageFeedbackPutResult,
  MessageFeedbackVersion,
} from '../src/index.ts'
import {
  feedbackEvents, liveMessageFixture, messageFixture, SessionLookupError, setupHarness, type TestHarness,
} from './helpers.ts'

const harnesses: TestHarness[] = []

async function harness(
  maxNoteBytes = 64,
  options?: { durabilityListener?: boolean; sessionController?: boolean },
): Promise<TestHarness> {
  const value = await setupHarness(maxNoteBytes, options)
  harnesses.push(value)
  return value
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(harnesses.splice(0).map(value => value.dispose()))
})

function staleVersion(): MessageFeedbackVersion {
  return brandString<MessageFeedbackVersion>(randomUUID())
}

function expectItem(result: MessageFeedbackPutResult): MessageFeedbackItem {
  if (!result.ok) throw new Error(`expected feedback item, got ${result.error.code}`)
  return result.value
}

function expectList(result: MessageFeedbackListResult): readonly MessageFeedbackItem[] {
  return result.value.items
}

/** A complete stored item, as an earlier process may have left it in the canonical log. */
function storedFeedback(messageId: MessageId): MessageFeedbackItem {
  return {
    messageId,
    rating: 'negative',
    note: 'stored earlier',
    category: 'other',
    version: staleVersion(),
    createdAt: 1_700_000_000_100,
    updatedAt: 1_700_000_000_200,
  }
}

describe('MessageFeedbackService public contract', () => {
  it('publishes the exact Gateway namespace and Remote method names', async () => {
    const { ctx } = await harness()
    const binding = ctx.messageFeedback.typertRemote
    expect(binding.serviceKey).toBe('messageFeedback')
    expect(binding.namespace).toBe('messageFeedback')
    expect(remoteMethods(ctx.messageFeedback)).toEqual([
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'put', invocation: { kind: 'direct' } },
      { method: 'delete', invocation: { kind: 'direct' } },
    ])
  })

  it('rejects invalid configuration', async () => {
    const ctx = new Context()
    try {
      expect(() => new MessageFeedbackService(ctx, { maxNoteBytes: 0 })).toThrow(/positive safe integer/u)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('messageFeedback.list', () => {
  it('reads the resolved live Session projection state', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'list-live')
    const item = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: null }))
    await expect(ctx.messageFeedback.list({ sessionId: session.id })).resolves.toEqual({ ok: true, value: { items: [item] } })
    expect(persistence.openCalls).toEqual([])
  })

  it('resolves a stored Session through the Session controller before reading its projection', async () => {
    const h = await harness()
    const { ctx, persistence, sessionController } = h
    const fixture = await messageFixture('stored-feedback')
    const item = storedFeedback(fixture.assistantMessageIds[0])
    fixture.session.append('feedback/message-put', { sessionId: fixture.session.id, item })
    persistence.persist(fixture.session)
    const stored = persistence.durable.get(fixture.session.id)!
    const before = structuredClone(stored.events)
    await expect(h.remoteList(fixture.session.id)).resolves.toEqual({ ok: true, value: { items: [item] } })
    expect(sessionController.activationCalls).toEqual([fixture.session.id])
    expect(sessionController.resumeCalls).toEqual([fixture.session.id])
    expect(ctx.sessions.get(fixture.session.id)).toBeDefined()
    expect(persistence.openCalls).toEqual([])
    expect(stored.events).toEqual(before)
  })

  it('rejects a cold id in a composition that mounts no Session controller', async () => {
    const h = await harness(64, { sessionController: false })
    const missing = brandString<SessionId>('no-controller')

    await expect(h.remoteList(missing)).rejects.toMatchObject({
      name: 'RemoteError', code: 'session/not-found', details: { sessionId: missing },
    })
  })

  it('rejects an id that is neither live nor stored at the Session controller', async () => {
    const h = await harness()
    const { ctx, persistence, sessionController } = h
    const missing = brandString<SessionId>('missing-list')
    await expect(h.remoteList(missing)).rejects.toMatchObject({
      name: 'RemoteError', code: 'session/not-found', details: { sessionId: missing },
    })
    expect(sessionController.activationCalls).toEqual([missing])
    expect(ctx.sessions.list()).toEqual([])
    expect(persistence.openCalls).toEqual([])
    expect(persistence.durable.size).toBe(0)
  })
})

describe('messageFeedback.put on a live Session', () => {
  it('creates, updates, and retry-reads immutable items with monotonic Host times', async () => {
    const h = await harness()
    const { ctx } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'timestamps')

    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_001_000)
    const created = expectItem(await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId,
      rating: 'positive',
      note: '  exact prose  ',
      ifVersion: null,
    }))
    expect(created).toMatchObject({
      messageId,
      rating: 'positive',
      note: '  exact prose  ',
      createdAt: 1_700_000_001_000,
      updatedAt: 1_700_000_001_000,
    })
    expect(created.version).toMatch(/^[0-9a-f-]{36}$/u)
    expect(Object.isFrozen(created)).toBe(true)

    // A Host clock that steps backwards must not move updatedAt before createdAt.
    vi.setSystemTime(1_700_000_000_000)
    const updated = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'negative', ifVersion: created.version }))
    expect(updated).toMatchObject({ messageId, rating: 'negative', createdAt: created.createdAt, updatedAt: created.updatedAt })
    expect(updated).not.toHaveProperty('note')
    expect(updated.version).not.toBe(created.version)

    vi.setSystemTime(1_700_000_005_000)
    const annotated = expectItem(await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId,
      rating: 'negative',
      note: 'later detail',
      category: 'other',
      ifVersion: updated.version,
    }))
    expect(annotated).toMatchObject({
      rating: 'negative', note: 'later detail', category: 'other', createdAt: created.createdAt, updatedAt: 1_700_000_005_000,
    })
    expect(annotated.version).not.toBe(updated.version)

    // Repeating the current value is a retry: same item, no new version, no new event.
    const retry = expectItem(await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId,
      rating: 'negative',
      note: 'later detail',
      category: 'other',
      ifVersion: annotated.version,
    }))
    expect(retry).toEqual(annotated)
    expect(feedbackEvents(session.snapshotEvents())).toHaveLength(3)

    const listed = await ctx.messageFeedback.list({ sessionId: session.id })
    expect(listed.value.items).toEqual([annotated])
    expect(listed.value.items[0]).not.toBe(annotated)
    expect(Object.isFrozen(listed.value)).toBe(true)
    expect(Object.isFrozen(listed.value.items)).toBe(true)
    expect(Object.isFrozen(listed.value.items[0])).toBe(true)
  })

  it('requires a null observed version to create an item', async () => {
    const h = await harness()
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'absent-version-conflict')
    const before = session.snapshotEvents().length
    await expect(h.ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: staleVersion() })).resolves.toEqual({
      ok: false,
      error: { code: 'version-conflict', current: null },
    })
    expect(session.snapshotEvents()).toHaveLength(before)
  })

  it('stores a category with the judgment, no-ops on the same value, and treats a changed or omitted category as material', async () => {
    const h = await harness()
    const { ctx } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'categories')

    const created = expectItem(await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId,
      rating: 'negative',
      note: 'wrong file',
      category: 'task-result',
      ifVersion: null,
    }))
    expect(created).toMatchObject({ rating: 'negative', note: 'wrong file', category: 'task-result' })
    const same = expectItem(await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId,
      rating: 'negative',
      note: 'wrong file',
      category: 'task-result',
      ifVersion: created.version,
    }))
    expect(same).toEqual(created)
    const recategorized = expectItem(await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId,
      rating: 'negative',
      note: 'wrong file',
      category: 'other',
      ifVersion: created.version,
    }))
    expect(recategorized.version).not.toBe(created.version)
    expect(recategorized.category).toBe('other')
    const dropped = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'negative', ifVersion: recategorized.version }))
    expect(dropped).not.toHaveProperty('category')
    expect(dropped).not.toHaveProperty('note')

    const categories = feedbackEvents(session.snapshotEvents())
      .map(event => event.type === 'feedback/message-put' ? event.data.item.category : 'not-a-put')
    expect(categories).toEqual(['task-result', 'other', undefined])
    expect(expectList(await ctx.messageFeedback.list({ sessionId: session.id }))).toEqual([dropped])
  })

  it('rejects blank notes and notes over the UTF-8 byte limit before touching the Session', async () => {
    const h = await harness(4)
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'note-limits')
    const before = session.snapshotEvents().length

    await expect(ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', note: ' \n\t ', ifVersion: null }))
      .resolves.toEqual({ ok: false, error: { code: 'note-blank' } })
    await expect(ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', note: 'ééé', ifVersion: null }))
      .resolves.toEqual({ ok: false, error: { code: 'note-too-large', maxBytes: 4, actualBytes: 6 } })
    expect(session.snapshotEvents()).toHaveLength(before)
    expect(persistence.openCalls).toEqual([])
    expect(persistence.statCalls + persistence.readCalls).toBe(0)
    expect(feedbackEvents(persistence.durable.get(session.id)?.events ?? [])).toEqual([])

    // Four UTF-8 bytes of emoji fit exactly.
    const accepted = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', note: '😀', ifVersion: null }))
    expect(accepted.note).toBe('😀')
  })

  it('accepts only non-empty append-origin assistant projections as targets', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, userMessageId, assistantMessageIds: [messageId], emptyAssistantMessageId } = await liveMessageFixture(h, 'targets')
    const before = session.snapshotEvents().length
    const unknown = brandString<MessageId>('unknown-message')

    for (const target of [userMessageId, emptyAssistantMessageId, unknown]) {
      await expect(ctx.messageFeedback.put({ sessionId: session.id, messageId: target, rating: 'positive', ifVersion: null })).resolves.toEqual({
        ok: false,
        error: { code: 'target-not-found', sessionId: session.id, messageId: target },
      })
    }
    expect(session.snapshotEvents()).toHaveLength(before)
    expect(persistence.openCalls).toEqual([])
    expect(feedbackEvents(persistence.durable.get(session.id)?.events ?? [])).toEqual([])
    expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: null }))
  })
})

describe('serialized live mutations', () => {
  it('allows only one of two concurrent creates for the same message', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'same-item-race')
    const before = session.snapshotEvents().length
    const request: Omit<MessageFeedbackPutRequest, 'sessionId'> = { messageId, rating: 'positive', ifVersion: null }

    const [first, second] = await Promise.all([
      ctx.messageFeedback.put({ sessionId: session.id, ...request }),
      ctx.messageFeedback.put({ sessionId: session.id, ...request }),
    ])
    const item = expectItem(first)
    expect(second).toEqual({ ok: false, error: { code: 'version-conflict', current: item } })
    expect(feedbackEvents(session.snapshotEvents().slice(before))).toEqual([
      { type: 'feedback/message-put', data: { sessionId: session.id, item } },
    ])
    expect(persistence.durable.get(session.id)?.events).toEqual(session.snapshotEvents())
  })

  it('serializes complete operations for different items and keeps versions independent per message', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [firstId, secondId] } = await liveMessageFixture(h, 'concurrent-items')
    const before = session.snapshotEvents().length
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    let flushes = 0
    persistence.onFlush = async (current) => {
      if (feedbackEvents(current.snapshotEvents()).length === 0) return
      flushes += 1
      if (flushes !== 1) return
      entered.resolve(undefined)
      await release.promise
    }

    const firstPending = ctx.messageFeedback.put({ sessionId: session.id, messageId: firstId, rating: 'positive', ifVersion: null })
    await entered.promise
    // The first operation appended and is suspended awaiting its durability flush.
    expect(feedbackEvents(session.snapshotEvents().slice(before))).toHaveLength(1)
    const secondPending = ctx.messageFeedback.put({ sessionId: session.id, messageId: secondId, rating: 'negative', ifVersion: null })
    await Promise.resolve()
    expect(session.snapshotEvents()).toHaveLength(before + 1)
    release.resolve(undefined)

    const [firstResult, secondResult] = await Promise.all([firstPending, secondPending])
    const first = expectItem(firstResult)
    const second = expectItem(secondResult)
    expect(feedbackEvents(session.snapshotEvents().slice(before))).toEqual([
      { type: 'feedback/message-put', data: { sessionId: session.id, item: first } },
      { type: 'feedback/message-put', data: { sessionId: session.id, item: second } },
    ])

    const updated = expectItem(await ctx.messageFeedback.put({
      sessionId: session.id,
      messageId: firstId,
      rating: 'negative',
      note: 'changed',
      ifVersion: first.version,
    }))
    await expect(ctx.messageFeedback.put({
      sessionId: session.id,
      messageId: firstId,
      rating: 'positive',
      note: 'stale change',
      ifVersion: first.version,
    })).resolves.toEqual({ ok: false, error: { code: 'version-conflict', current: updated } })
    const items = expectList(await ctx.messageFeedback.list({ sessionId: session.id }))
    expect(items).toEqual([updated, second])
    expect(items[1]?.version).toBe(second.version)
    expect(persistence.durable.get(session.id)?.events).toEqual(session.snapshotEvents())
  })

  it('rejects a stale put even when the current value has returned to the same state', async () => {
    const h = await harness()
    const { ctx } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'put-aba')
    const first = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: null }))
    const second = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'negative', ifVersion: first.version }))
    const current = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: second.version }))

    await expect(ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: first.version })).resolves.toEqual({
      ok: false,
      error: { code: 'version-conflict', current },
    })
  })

  it('withdraws an item, rejects a stale delete, and makes absent retries idempotent without another event', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'delete-aba')
    const created = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: null }))
    const afterCreate = session.snapshotEvents().length

    await expect(ctx.messageFeedback.delete({ sessionId: session.id, messageId, ifVersion: staleVersion() })).resolves.toEqual({
      ok: false,
      error: { code: 'version-conflict', current: created },
    })
    expect(session.snapshotEvents()).toHaveLength(afterCreate)

    const request = { messageId, ifVersion: created.version }
    await expect(ctx.messageFeedback.delete({ sessionId: session.id, ...request })).resolves.toEqual({ ok: true, value: { absent: true } })
    expect(feedbackEvents(session.snapshotEvents().slice(afterCreate))).toEqual([
      { type: 'feedback/message-delete', data: { sessionId: session.id, messageId } },
    ])
    expect(persistence.durable.get(session.id)?.events).toEqual(session.snapshotEvents())
    expect(expectList(await ctx.messageFeedback.list({ sessionId: session.id }))).toEqual([])

    // Deleting an absent item still flushes and verifies, but records nothing.
    const afterDelete = session.snapshotEvents().length
    await expect(ctx.messageFeedback.delete({ sessionId: session.id, ...request })).resolves.toEqual({ ok: true, value: { absent: true } })
    await expect(ctx.messageFeedback.delete({ sessionId: session.id, messageId: brandString<MessageId>('never-rated'), ifVersion: staleVersion() }))
      .resolves.toEqual({ ok: true, value: { absent: true } })
    expect(session.snapshotEvents()).toHaveLength(afterDelete)
    expect(persistence.openCalls).toEqual([])

    // A recreated item is a new revision; the withdrawn token cannot delete it.
    const recreated = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'negative', ifVersion: null }))
    expect(recreated.version).not.toBe(created.version)
    await expect(ctx.messageFeedback.delete({ sessionId: session.id, ...request })).resolves.toEqual({
      ok: false,
      error: { code: 'version-conflict', current: recreated },
    })
    expect(expectList(await ctx.messageFeedback.list({ sessionId: session.id }))).toEqual([recreated])
  })

  it('keeps fork-inherited feedback with the parent and writes the child log independently', async () => {
    const h = await harness()
    const { ctx } = h
    const parent = await liveMessageFixture(h, 'feedback-parent')
    const messageId = parent.assistantMessageIds[0]
    const parentItem = expectItem(await ctx.messageFeedback.put({ sessionId: parent.session.id, messageId, rating: 'positive', ifVersion: null }))
    const events = parent.session.snapshotEvents()
    const cut = events.at(-1)!.seq
    const child = await createLiveSession(ctx, {
      id: brandString<SessionId>('feedback-fork-child'),
      seed: buildForkSeed(events, cut),
      inheritedEventCount: SessionLogOffset(cut + 1),
      meta: { cwd: h.root, isSeeded: true },
    })

    // The child inherited the parent's put event verbatim, but it belongs to the parent.
    expect(feedbackEvents(child.snapshotEvents())).toEqual([{ type: 'feedback/message-put', data: { sessionId: parent.session.id, item: parentItem } }])
    expect(expectList(await ctx.messageFeedback.list({ sessionId: child.id }))).toEqual([])

    const childItem = expectItem(await ctx.messageFeedback.put({ sessionId: child.id, messageId, rating: 'negative', ifVersion: null }))
    await expect(ctx.messageFeedback.delete({ sessionId: parent.session.id, messageId, ifVersion: parentItem.version }))
      .resolves.toEqual({ ok: true, value: { absent: true } })
    expect(expectList(await ctx.messageFeedback.list({ sessionId: child.id }))).toEqual([childItem])
    expect(expectList(await ctx.messageFeedback.list({ sessionId: parent.session.id }))).toEqual([])
  })

  it('drains admitted mutations before disposal and rejects later admission', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [firstId, secondId] } = await liveMessageFixture(h, 'dispose-quiescence')
    const service = ctx.messageFeedback
    const lifecycle = service as unknown as { readonly mutationAdmissionOpen: boolean }
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    let flushes = 0
    persistence.onFlush = async (current) => {
      if (feedbackEvents(current.snapshotEvents()).length === 0) return
      flushes += 1
      if (flushes !== 1) return
      started.resolve(undefined)
      await release.promise
    }
    const before = session.snapshotEvents().length

    const first = service.put({ sessionId: session.id, messageId: firstId, rating: 'positive', ifVersion: null })
    await started.promise
    const second = service.put({ sessionId: session.id, messageId: secondId, rating: 'negative', ifVersion: null })
    const disposal = h.disposeFeedback()
    await vi.waitFor(() => { expect(lifecycle.mutationAdmissionOpen).toBe(false) })

    await expect(service.delete({ sessionId: session.id, messageId: firstId, ifVersion: staleVersion() }))
      .rejects.toThrow('message-feedback: service is disposing')
    release.resolve(undefined)

    const admitted = [expectItem(await first), expectItem(await second)]
    await disposal
    expect(flushes).toBe(2)
    expect(persistence.openCalls).toEqual([])
    expect(persistence.closeCalls).toBe(0)
    expect(feedbackEvents(session.snapshotEvents().slice(before))).toEqual(admitted.map(item => ({
      type: 'feedback/message-put', data: { sessionId: session.id, item },
    })))
    expect(persistence.durable.get(session.id)?.events).toEqual(session.snapshotEvents())
  })
})

describe('canonical message feedback history', () => {
  it('appends only material feedback events to the live and durable canonical log', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'canonical-log')
    const sessionId = session.id
    const prefix = session.snapshotEvents()
    const transcript = session.deriveMessages()

    const created = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', note: '  exact\ntext  ', ifVersion: null }))
    const edited = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'negative', ifVersion: created.version }))
    const retried = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'negative', ifVersion: edited.version }))
    await ctx.messageFeedback.delete({ sessionId: session.id, messageId, ifVersion: edited.version })

    const events = session.snapshotEvents()
    expect(retried).toEqual(edited)
    expect(created.note).toBe('  exact\ntext  ')
    expect(events.slice(0, prefix.length)).toEqual(prefix)
    expect(events.slice(prefix.length).map(({ type, data }) => ({ type, data }))).toEqual([
      { type: 'feedback/message-put', data: { sessionId, item: created } },
      { type: 'feedback/message-put', data: { sessionId, item: edited } },
      { type: 'feedback/message-delete', data: { sessionId, messageId } },
    ])
    expect(events.map(event => event.seq)).toEqual(events.map((_, index) => index))
    expect(session.deriveMessages()).toEqual(transcript)
    expect(persistence.openCalls).toEqual([])

    // An absent delete passes the same flush barrier without recording anything.
    const absentDelete = ctx.messageFeedback.delete({ sessionId: session.id, messageId, ifVersion: edited.version })
    await expect(absentDelete).resolves.toEqual({ ok: true, value: { absent: true } })
    expect(session.snapshotEvents()).toHaveLength(events.length)
    expect(persistence.openCalls).toEqual([])
    const stored = persistence.durable.get(sessionId)!
    expect(stored.events).toEqual(session.snapshotEvents())
    expect(stored.meta).toEqual(session.header)
  })

  it('propagates a durability listener failure and retries without a duplicate event', async () => {
    const h = await harness()
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'flush-failure')
    const before = session.snapshotEvents().length
    const failure = new Error('disk unavailable')
    const checkpoint = persistence.persist.bind(persistence)
    let fail = true
    vi.spyOn(persistence, 'persist').mockImplementation((current) => {
      if (fail) throw failure
      checkpoint(current)
    })

    const request: Omit<MessageFeedbackPutRequest, 'sessionId'> = { messageId, rating: 'positive', ifVersion: null }
    await expect(ctx.messageFeedback.put({ sessionId: session.id, ...request })).rejects.toBe(failure)
    expect(session.snapshotEvents()).toHaveLength(before + 1)
    expect(feedbackEvents(persistence.durable.get(session.id)?.events ?? [])).toEqual([])

    // The committed event is already the live value; its versioned retry flushes it durably.
    const listed = await ctx.messageFeedback.list({ sessionId: session.id })
    const item = listed.value.items[0]!
    fail = false
    const retried = expectItem(await ctx.messageFeedback.put({ sessionId: session.id, ...request, ifVersion: item.version }))
    expect(retried).toEqual(item)
    expect(session.snapshotEvents()).toHaveLength(before + 1)
    expect(persistence.durable.get(session.id)?.events).toEqual(session.snapshotEvents())
  })

  it('rejects when no durability listener participates and leaves the Session unpersisted', async () => {
    const h = await harness(64, { durabilityListener: false })
    const { ctx, persistence } = h
    const { session, assistantMessageIds: [messageId] } = await liveMessageFixture(h, 'no-durability-listener')
    const before = session.snapshotEvents().length
    await expect(ctx.messageFeedback.put({ sessionId: session.id, messageId, rating: 'positive', ifVersion: null }))
      .rejects.toThrow(`message-feedback: no durability listener participated for live session '${session.id}'`)
    expect(session.snapshotEvents()).toHaveLength(before + 1)
    expect(persistence.durable.has(session.id)).toBe(false)
    expect(persistence.openCalls).toEqual([])
    expect(persistence.closeCalls).toBe(0)
  })
})

describe('Remote session activation', () => {
  it('put on a cold-stored id activates the Session, and the stored log gains the feedback event', async () => {
    const h = await harness()
    const { ctx, persistence, sessionController } = h
    const fixture = await messageFixture('cold-put-activation', { createdAt: 1_700_000_000_123, cwd: '/projects/app' })
    persistence.persist(fixture.session)
    const sessionId = fixture.session.id
    const messageId = fixture.assistantMessageIds[0]
    const prefix = persistence.durable.get(sessionId)!.events
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(feedbackEvents(prefix)).toEqual([])

    const item = expectItem(await h.remotePut(sessionId, { messageId, rating: 'positive', note: 'from cold', ifVersion: null }))

    expect(sessionController.activationCalls).toEqual([sessionId])
    expect(sessionController.resumeCalls).toEqual([sessionId])
    const live = ctx.sessions.get(sessionId)
    if (live === undefined) throw new Error('expected the resolved Session to be live')
    expect(ctx.sessions.list()).toEqual([live])
    expect(live.header).toMatchObject({ id: sessionId, createdAt: 1_700_000_000_123, cwd: '/projects/app' })
    expect(feedbackEvents(live.snapshotEvents())).toEqual([{ type: 'feedback/message-put', data: { sessionId, item } }])

    // The restored Session wrote through its live append and the flush barrier checkpointed it.
    const stored = persistence.durable.get(sessionId)!.events
    expect(stored.slice(0, prefix.length)).toEqual(prefix)
    expect(stored.slice(prefix.length).map(({ type, data }) => ({ type, data }))).toEqual([
      { type: 'session/end-seed', data: {} },
      { type: 'feedback/message-put', data: { sessionId, item } },
    ])
    expect(stored.map(event => event.seq)).toEqual(stored.map((_, index) => index))

    // A second Remote call resolves the now-live Session without resuming it again.
    await expect(h.remoteDelete(sessionId, { messageId, ifVersion: item.version })).resolves.toEqual({ ok: true, value: { absent: true } })
    expect(sessionController.activationCalls).toEqual([sessionId])
    expect(sessionController.resumeCalls).toEqual([sessionId])
    expect(feedbackEvents(persistence.durable.get(sessionId)!.events).at(-1))
      .toEqual({ type: 'feedback/message-delete', data: { sessionId, messageId } })
  })

  it('delete on a cold-stored id activates the Session and withdraws previously stored feedback', async () => {
    const h = await harness()
    const { ctx, persistence, sessionController } = h
    const fixture = await messageFixture('cold-delete-activation')
    const sessionId = fixture.session.id
    const item = storedFeedback(fixture.assistantMessageIds[0])
    fixture.session.append('feedback/message-put', { sessionId, item })
    persistence.persist(fixture.session)
    const prefix = persistence.durable.get(sessionId)!.events

    expect(ctx.sessions.get(sessionId)).toBeUndefined()

    const withdrawal = h.remoteDelete(sessionId, { messageId: item.messageId, ifVersion: item.version })
    await expect(withdrawal).resolves.toEqual({ ok: true, value: { absent: true } })
    expect(sessionController.activationCalls).toEqual([sessionId])
    expect(sessionController.resumeCalls).toEqual([sessionId])
    expect(ctx.sessions.list().map(session => session.id)).toEqual([sessionId])
    const live = ctx.sessions.get(sessionId)
    if (live === undefined) throw new Error('expected the resolved Session to be live')
    await expect(ctx.messageFeedback.list({ sessionId: live.id })).resolves.toEqual({ ok: true, value: { items: [] } })

    // Neither the listing nor the mutation opened a storage handle.
    expect(persistence.openCalls).toEqual([])
    const stored = persistence.durable.get(sessionId)!.events
    expect(stored.slice(0, prefix.length)).toEqual(prefix)
    expect(feedbackEvents(stored.slice(prefix.length))).toEqual([{ type: 'feedback/message-delete', data: { sessionId, messageId: item.messageId } }])
  })

  it('rejects a Remote mutation for an id that is neither live nor stored: the session lookup throws RemoteError and the service never runs', async () => {
    const h = await harness()
    const { ctx, persistence, sessionController } = h
    const missing = brandString<SessionId>('missing-mutations')
    const missingMessage = brandString<MessageId>('missing-message')
    const notFound = { name: 'RemoteError', code: 'session/not-found', details: { sessionId: missing } }

    await expect(h.remotePut(missing, { messageId: missingMessage, rating: 'positive', ifVersion: null })).rejects.toMatchObject(notFound)
    await expect(h.remoteDelete(missing, { messageId: missingMessage, ifVersion: staleVersion() })).rejects.toMatchObject(notFound)
    expect(sessionController.activationCalls).toEqual([missing, missing])
    expect(sessionController.resumeCalls).toEqual([])
    expect(ctx.sessions.list()).toEqual([])
    expect(persistence.openCalls).toEqual([])
    expect(persistence.durable.size).toBe(0)
  })

  it('rejects a stored subagent child whose Agent is gone with the controller ownership error and writes nothing', async () => {
    const h = await harness()
    const { ctx, persistence, sessionController } = h
    const fixture = await messageFixture('subagent-owned', {
      origin: 'subagent', parentSession: brandString<SessionId>('ordinary-parent'), delegationDepth: 1,
    })
    const sessionId = fixture.session.id
    persistence.persist(fixture.session)
    const prefix = [...persistence.durable.get(sessionId)!.events]
    const ownership = { name: 'RemoteError', code: 'session/agent-busy', details: { reason: 'use subagent delivery for this child session' } }

    await expect(h.remotePut(sessionId, { messageId: fixture.assistantMessageIds[0], rating: 'positive', ifVersion: null })).rejects.toMatchObject(ownership)
    const staleDelete = { messageId: fixture.assistantMessageIds[0], ifVersion: staleVersion() }
    await expect(h.remoteDelete(sessionId, staleDelete)).rejects.toMatchObject(ownership)
    expect(sessionController.activationCalls).toEqual([sessionId, sessionId])
    expect(sessionController.resumeCalls).toEqual([])
    expect(ctx.sessions.list()).toEqual([])
    expect(persistence.durable.get(sessionId)!.events).toEqual(prefix)
    expect(persistence.openCalls).toEqual([])
  })

  it('rates and reads an attached subagent child through its live Session', async () => {
    const h = await harness()
    const { sessionController } = h
    const child = await liveMessageFixture(h, 'live-child', {
      origin: 'subagent', parentSession: brandString<SessionId>('ordinary-parent'), delegationDepth: 1,
    } satisfies SessionHeaderMeta)
    const [messageId] = child.assistantMessageIds

    const item = expectItem(await h.remotePut(child.session.id, { messageId, rating: 'positive', ifVersion: null }))
    expect(expectList(await h.remoteList(child.session.id))).toEqual([item])
    await expect(h.remoteDelete(child.session.id, { messageId, ifVersion: item.version }))
      .resolves.toEqual({ ok: true, value: { absent: true } })

    // Generic Session routing refuses this child; its attached Session answers
    // directly, so no resume runs and both mutations reach the child's own log.
    expect(sessionController.activationCalls).toEqual([])
    expect(sessionController.resumeCalls).toEqual([])
    expect(feedbackEvents(child.session.snapshotEvents())).toEqual([
      { type: 'feedback/message-put', data: { sessionId: child.session.id, item } },
      { type: 'feedback/message-delete', data: { sessionId: child.session.id, messageId } },
    ])
  })

  it('rejects with the resolver resume failure and leaves the cold-stored Session unactivated and unchanged', async () => {
    const h = await harness()
    const { ctx, persistence, sessionController } = h
    const fixture = await messageFixture('resume-failure')
    const sessionId = fixture.session.id
    persistence.persist(fixture.session)
    const prefix = [...persistence.durable.get(sessionId)!.events]
    const failure = new SessionLookupError('gateway/internal', `resume failed for session "${sessionId}": storage offline`)
    sessionController.activationFailure = failure

    await expect(h.remoteList(sessionId)).rejects.toBe(failure)
    await expect(h.remotePut(sessionId, { messageId: fixture.assistantMessageIds[0], rating: 'positive', ifVersion: null })).rejects.toBe(failure)
    await expect(h.remoteDelete(sessionId, { messageId: fixture.assistantMessageIds[0], ifVersion: staleVersion() })).rejects.toBe(failure)
    expect(sessionController.activationCalls).toEqual([sessionId, sessionId, sessionId])
    expect(sessionController.resumeCalls).toEqual([])
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(persistence.durable.get(sessionId)!.events).toEqual(prefix)
    // Neither the listing nor the rejected mutations touched Session storage.
    expect(persistence.openCalls).toEqual([])
  })
})
