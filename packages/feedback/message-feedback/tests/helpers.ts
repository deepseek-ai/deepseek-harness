import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { SessionLogOffset,
  SESSION_FORMAT_VERSION,
  type SessionId,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import SessionPersistence, {
  SessionAlreadyExistsError,
  SessionHandleClosedError,
  SessionPersistenceNotFoundError,
  type SessionPersistenceRevision,
  SessionReadOnlyError,
  type SessionAccess,
  type SessionHandle,
  type SessionPersistenceSnapshot,
} from '@deepseek-ai/dsh-session-persistence'
import MessageFeedbackService from '../src/index.ts'

export interface MessageFixture {
  readonly session: Session
  readonly userMessageId: MessageId
  readonly assistantMessageIds: readonly [MessageId, MessageId]
  readonly emptyAssistantMessageId: MessageId
}

/** Append one deterministic transcript used by target-validation tests. */
export function appendMessageFixture(session: SessionInterface): Omit<MessageFixture, 'session'> {
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const user = createUserMessage({
    content: [{ type: 'text', text: 'Question' }],
    source: { kind: 'user' },
  })
  session.append('user/message', user, { surfaceOp: 'append' })

  const first = createAssistantMessage({
    content: [{ type: 'text', text: 'First answer' }],
    source: { provider: 'test', model: 'test' },
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: first,
  }, { surfaceOp: 'append' })
  const second = createAssistantMessage({
    content: [{ type: 'text', text: 'Second answer' }],
    source: { provider: 'test', model: 'test' },
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: second,
  }, { surfaceOp: 'append' })
  const empty = createAssistantMessage({
    content: [],
    source: { provider: 'test', model: 'test' },
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: empty,
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  return {
    userMessageId: user.id,
    assistantMessageIds: [first.id, second.id],
    emptyAssistantMessageId: empty.id,
  }
}

/** Construct one cold persistence fixture without publishing a live Session. */
export function messageFixture(
  rawId: string,
  options: { readonly createdAt?: number; readonly cwd?: string } = {},
): MessageFixture {
  const id = brandString<SessionId>(rawId)
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: options.createdAt ?? 1_700_000_000_000,
    isSeeded: false,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  }
  const session = Session.create(id, [], header)
  return { session, ...appendMessageFixture(session) }
}

/** One stored session in the in-memory test backend. */
interface StoredSession {
  readonly meta: SessionHeader
  events: readonly SessionEvent[]
}

/** Minimal controllable persistence provider for service-level tests. */
class TestPersistence extends SessionPersistence {
  readonly durable = new Map<SessionId, StoredSession>()
  readFailure: Error | undefined
  appendFailure: Error | undefined
  flushFailure: Error | undefined
  openCalls: SessionAccess[] = []
  closeCalls = 0
  appendCalls = 0
  statCalls = 0
  readCalls = 0
  onRead: (() => void | Promise<void>) | undefined
  onStat: (() => void | Promise<void>) | undefined

  async create(header: SessionHeader): Promise<SessionHandle> {
    if (this.durable.has(header.id)) throw new SessionAlreadyExistsError(header.id)
    const stored: StoredSession = { meta: header, events: [] }
    this.durable.set(header.id, stored)
    return this.handle(stored, 'write')
  }

  // Appends are durable on resolution here; nothing buffers, so the service-wide flush is a no-op.
  async flush(): Promise<void> {}

  async open(id: SessionId, access: SessionAccess): Promise<SessionHandle> {
    this.openCalls.push(access)
    const stored = this.durable.get(id)
    if (stored === undefined) throw new SessionPersistenceNotFoundError(id)
    return this.handle(stored, access)
  }

  async stat(id: SessionId): Promise<SessionPersistenceSnapshot | undefined> {
    this.statCalls += 1
    await this.onStat?.()
    const stored = this.durable.get(id)
    if (stored === undefined) return undefined
    return { header: stored.meta, revision: brandString<SessionPersistenceRevision>(`test:${id}:${stored.events.length}`) }
  }

  async list(): Promise<SessionPersistenceSnapshot[]> {
    return [...this.durable.entries()].map(([id, stored]) => ({
      header: stored.meta,
      revision: brandString<SessionPersistenceRevision>(`test:${id}:${stored.events.length}`),
    }))
  }

  private handle(stored: StoredSession, access: SessionAccess): SessionHandle {
    let closed = false
    const handle: SessionHandle = {
      id: stored.meta.id,
      header: stored.meta,
      inheritedEventCount: SessionLogOffset(0),
      access,
      read: async (offset = 0, length?: number) => {
        if (closed) throw new SessionHandleClosedError(stored.meta.id, 'read')
        this.readCalls += 1
        if (this.readFailure !== undefined) throw this.readFailure
        await this.onRead?.()
        const events = stored.events.filter(event => event.seq >= offset)
        return {
          eventState: 'detached',
          events: structuredClone(length === undefined ? events : events.slice(0, length)),
        }
      },
      append: async (events) => {
        if (closed) throw new SessionHandleClosedError(stored.meta.id, 'append')
        if (access !== 'write') throw new SessionReadOnlyError(stored.meta.id, 'append')
        if (this.appendFailure !== undefined) throw this.appendFailure
        this.appendCalls += 1
        stored.events = [...stored.events, ...events]
      },
      flush: async () => {
        if (closed) throw new SessionHandleClosedError(stored.meta.id, 'flush')
        if (access !== 'write') throw new SessionReadOnlyError(stored.meta.id, 'flush')
        if (this.flushFailure !== undefined) throw this.flushFailure
      },
      close: async () => { closed = true; this.closeCalls += 1 },
      [Symbol.asyncDispose]() { return handle.close() },
    }
    return handle
  }

  persist(session: SessionInterface): void {
    this.durable.set(session.id, { meta: session.header, events: [...session.snapshotEvents()] })
  }

  setDurable(stored: StoredSession): void {
    this.durable.set(stored.meta.id, stored)
  }
}

export interface TestHarness {
  readonly ctx: Context
  readonly persistence: TestPersistence
  readonly root: string
  disposeFeedback(): Promise<void>
  dispose(): Promise<void>
}

/** Compose feedback over a controllable Session persistence backend. */
export async function setupHarness(maxNoteBytes = 64): Promise<TestHarness> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-message-feedback-test-'))
  const ctx = new Context()
  let disposeFeedback: (() => Promise<void>) | undefined
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(TestPersistence)
    const feedbackFiber = await ctx.plugin(MessageFeedbackService, { maxNoteBytes })
    disposeFeedback = feedbackFiber.dispose
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
  if (disposeFeedback === undefined) throw new Error('message feedback test plugin did not load')
  return {
    ctx,
    persistence: ctx.sessionPersistence as unknown as TestPersistence,
    root,
    disposeFeedback,
    async dispose() {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}
