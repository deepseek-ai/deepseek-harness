import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import { SessionLogOffset,
  SESSION_FORMAT_VERSION,
  type SessionId,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface, SessionHeaderMeta } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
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
import MessageFeedbackService, {
  type MessageFeedbackDeleteRequest,
  type MessageFeedbackDeleteResult,
  type MessageFeedbackListResult,
  type MessageFeedbackPutRequest,
  type MessageFeedbackPutResult,
} from '../src/index.ts'

export interface MessageFixture {
  readonly session: SessionInterface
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

/**
 * Publish a fresh live harness Session and append the deterministic transcript to it.
 * @param harness - composed harness owning `ctx.sessions`.
 * @param rawId - identity of the Session to publish.
 * @param meta - extra header fields, such as a subagent child's origin and parent.
 * @returns the live Session and the transcript identities appended to it.
 */
export async function liveMessageFixture(
  harness: TestHarness,
  rawId: string,
  meta: SessionHeaderMeta = {},
): Promise<MessageFixture> {
  const session = await createLiveSession(harness.ctx, {
    id: brandString<SessionId>(rawId),
    meta: { cwd: harness.root, ...meta },
  })
  return { session, ...appendMessageFixture(session) }
}

/** Construct one detached Session that is only stored once a test calls `persistence.persist`. */
export async function messageFixture(
  rawId: string,
  options: {
    readonly createdAt?: number
    readonly cwd?: string
    readonly origin?: SessionHeader['origin']
    readonly parentSession?: SessionId
    readonly delegationDepth?: number
  } = {},
): Promise<MessageFixture> {
  const id = brandString<SessionId>(rawId)
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: options.createdAt ?? 1_700_000_000_000,
    isSeeded: false,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    ...(options.parentSession === undefined ? {} : { parentSession: options.parentSession }),
    ...(options.delegationDepth === undefined ? {} : { delegationDepth: options.delegationDepth }),
  }
  const fixtureCtx = new Context()
  onTestFinished(() => fixtureCtx.fiber.dispose())
  await fixtureCtx.plugin(MemorySessionDataService)
  const session = await createUnpublishedSession(fixtureCtx, { id, header })
  return { session, ...appendMessageFixture(session) }
}

/** One feedback record as it appears in the canonical Session log. */
export type FeedbackRecord = Pick<SessionEvent<'feedback/message-put'>, 'type' | 'data'>
  | Pick<SessionEvent<'feedback/message-delete'>, 'type' | 'data'>

/**
 * Select the canonical feedback events from a log, dropping the transcript and
 * lifecycle events around them.
 * @param events - a live snapshot or a stored log.
 * @returns the feedback records in log order.
 */
export function feedbackEvents(events: readonly SessionEvent[]): FeedbackRecord[] {
  const records: FeedbackRecord[] = []
  for (const event of events) {
    if (event.type === 'feedback/message-put') records.push({ type: 'feedback/message-put', data: event.data })
    if (event.type === 'feedback/message-delete') records.push({ type: 'feedback/message-delete', data: event.data })
  }
  return records
}

/** One stored session in the in-memory test backend. */
export interface StoredSession {
  readonly meta: SessionHeader
  events: readonly SessionEvent[]
}

/** Minimal controllable persistence provider: `durable` holds exactly what a flush listener checkpointed. */
class TestPersistence extends SessionPersistence {
  readonly durable = new Map<SessionId, StoredSession>()
  readFailure: Error | undefined
  openCalls: SessionAccess[] = []
  closeCalls = 0
  statCalls = 0
  readCalls = 0
  onRead: (() => void | Promise<void>) | undefined
  /** Optional barrier run by the harness durability listener before it persists a Session. */
  onFlush: ((session: SessionInterface) => void | Promise<void>) | undefined
  onStat: (() => void | Promise<void>) | undefined

  async create(header: SessionHeader): Promise<SessionHandle> {
    if (this.durable.has(header.id)) throw new SessionAlreadyExistsError(header.id)
    const stored: StoredSession = { meta: header, events: [] }
    this.durable.set(header.id, stored)
    return this.handle(stored, 'write')
  }

  // The harness persists through its `session/flush` listener, so the provider-wide barrier has nothing buffered.
  async flush(): Promise<void> {}
  capabilities(): { readonly delete: boolean } { return { delete: false } }
  isWriteHeldElsewhere(): Promise<boolean> { return Promise.resolve(false) }
  reserveDeletion(): Promise<never> { return Promise.reject(new Error('test persistence does not delete sessions')) }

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
        stored.events = [...stored.events, ...events]
      },
      flush: async () => {
        if (closed) throw new SessionHandleClosedError(stored.meta.id, 'flush')
        if (access !== 'write') throw new SessionReadOnlyError(stored.meta.id, 'flush')
      },
      close: async () => { closed = true; this.closeCalls += 1 },
      [Symbol.asyncDispose]() { return handle.close() },
    }
    return handle
  }

  /**
   * Harness `session/flush` durability listener: checkpoint the live Session's
   * header and complete log. Tests spy on this method to model a writer that
   * stores the wrong checkpoint.
   * @param session - live Session whose buffered events reached the barrier.
   */
  persist(session: SessionInterface): void {
    this.durable.set(session.id, { meta: session.header, events: [...session.snapshotEvents()] })
  }

  setDurable(stored: StoredSession): void {
    this.durable.set(stored.meta.id, stored)
  }
}

/**
 * Stand-in for the `RemoteError` the Session controller reports from
 * `resolveAgent`. The service rethrows it from its own resolution, so the
 * caller sees the controller's stable code.
 */
export class SessionLookupError extends Error {
  /** Structural RemoteError marker read by `remoteErrorOf`. */
  readonly isDSHRemoteError: true = true

  constructor(
    readonly code: 'session/not-found' | 'session/agent-busy' | 'gateway/internal',
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message)
    this.name = 'RemoteError'
  }
}

function subagentOwnership(sessionId: SessionId): SessionLookupError {
  return new SessionLookupError(
    'session/agent-busy',
    `session "${sessionId}" is owned by subagent routing`,
    { reason: 'use subagent delivery for this child session' },
  )
}

/** Outcome of resolving one ordinary Session id, matching `ApiSessionAgentResult`. */
export type ResolvedTestAgent = { readonly agent: { readonly session: SessionInterface } } | { readonly error: Error }

/**
 * Host Session-controller stand-in. It mirrors `resolveAgent`: an existing
 * live Session resolves directly, a stored ordinary Session is restored from
 * its header and event seed into `ctx.sessions`, and missing, subagent-owned,
 * or failed resumes report a stable error instead of publishing a Session.
 */
export class TestSessionController {
  /** Every id the controller was asked to resolve, in call order. */
  readonly activationCalls: SessionId[] = []
  /** Ids that were cold and therefore restored from storage into `ctx.sessions`. */
  readonly resumeCalls: SessionId[] = []
  /** When set, every resolution reports this resume failure instead of activating. */
  activationFailure: Error | undefined

  constructor(private readonly ctx: Context, private readonly persistence: TestPersistence) {}

  async resolveAgent(sessionId: SessionId): Promise<ResolvedTestAgent> {
    this.activationCalls.push(sessionId)
    if (this.activationFailure !== undefined) return { error: this.activationFailure }
    const existing = this.ctx.sessions.get(sessionId)
    if (existing !== undefined) {
      return existing.header.origin === 'subagent'
        ? { error: subagentOwnership(sessionId) }
        : { agent: { session: existing } }
    }
    const stored = this.persistence.durable.get(sessionId)
    if (stored === undefined) {
      return { error: new SessionLookupError('session/not-found', `session "${sessionId}" not found`, { sessionId }) }
    }
    if (stored.meta.origin === 'subagent') return { error: subagentOwnership(sessionId) }
    this.resumeCalls.push(sessionId)
    return { agent: { session: await createLiveSession(this.ctx, { id: sessionId, seed: stored.events, meta: stored.meta }) } }
  }
}

export interface TestHarness {
  readonly ctx: Context
  readonly persistence: TestPersistence
  readonly sessionController: TestSessionController
  readonly root: string
  /** Remote-equivalent `messageFeedback.put`: the wire request names its Session by id. */
  remotePut(
    sessionId: SessionId,
    request: Omit<MessageFeedbackPutRequest, 'sessionId'>,
  ): Promise<MessageFeedbackPutResult>
  /** Remote-equivalent `messageFeedback.delete`, resolved as {@link TestHarness.remotePut}. */
  remoteDelete(
    sessionId: SessionId,
    request: Omit<MessageFeedbackDeleteRequest, 'sessionId'>,
  ): Promise<MessageFeedbackDeleteResult>
  /** Remote-equivalent `messageFeedback.list`, resolved as {@link TestHarness.remotePut}. */
  remoteList(sessionId: SessionId): Promise<MessageFeedbackListResult>
  disposeFeedback(): Promise<void>
  dispose(): Promise<void>
}

/**
 * Compose feedback over a controllable Session persistence backend.
 * @param maxNoteBytes - note-size policy handed to the service.
 * @param options.durabilityListener - register the harness's `session/flush`
 *   writer (default); `false` models a Host in which no durability listener
 *   participates for the live Session.
 */
export async function setupHarness(
  maxNoteBytes = 64,
  options: { readonly durabilityListener?: boolean; readonly sessionController?: boolean } = {},
): Promise<TestHarness> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-message-feedback-test-'))
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(TestPersistence)
    const persistence = ctx.sessionPersistence as TestPersistence
    const sessionController = new TestSessionController(ctx, persistence)
    // The service resolves a cold id through this service, exactly as the Web
    // composition does; `SessionController` owns the resume the stand-in mirrors.
    // A composition that mounts none is modelled by `sessionController: false`.
    if (options.sessionController !== false) ctx.provide('sessionController', sessionController as never)
    if (options.durabilityListener !== false) {
      ctx.on('session/flush', async (session) => {
        await persistence.onFlush?.(session)
        persistence.persist(session)
      })
    }
    const feedbackFiber = await ctx.plugin(MessageFeedbackService, { maxNoteBytes })
    return {
      ctx,
      persistence,
      sessionController,
      root,
      async remotePut(sessionId, request) {
        return ctx.messageFeedback.put({ sessionId, ...request })
      },
      async remoteDelete(sessionId, request) {
        return ctx.messageFeedback.delete({ sessionId, ...request })
      },
      async remoteList(sessionId) {
        return ctx.messageFeedback.list({ sessionId })
      },
      disposeFeedback: () => feedbackFiber.dispose(),
      async dispose() {
        await ctx.fiber.dispose()
        await rm(root, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
