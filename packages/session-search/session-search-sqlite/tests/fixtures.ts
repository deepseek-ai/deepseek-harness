/** Session stores read through `ctx.sessionPersistence`, event builders, and a mounted search provider over them. @module */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { onTestFinished, vi } from 'vitest'
import {
  SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq,
  type Session, type SessionEvent, type SessionHeader,
} from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as SqlitePersistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import type { SessionSearchService, SessionSearchSessionHit, SessionSearchQuery } from '@deepseek-ai/dsh-session-search'
import SqliteSessionSearch, { type Config } from '../src/index.ts'
import { PersistenceSource, type IndexProgress } from '../src/source-persistence.ts'

/**
 * Collect a streamed search and return the Session ids in rank order.
 * @param search - mounted service.
 * @param query - search request.
 * @returns ordered Session ids.
 */
export async function ids(search: SessionSearchService, query: SessionSearchQuery): Promise<string[]> {
  return (await search.search(query)).items.map((hit: SessionSearchSessionHit) => hit.sessionId)
}

/**
 * Hold the next build slice until the returned gate resolves.
 * @returns `entered` once the slice started, `release` to run it, and `outcome` settling as the slice does.
 */
export function holdSlice(): { entered: Promise<undefined>; release: () => void; outcome: Promise<IndexProgress> } {
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  const outcome = Promise.withResolvers<IndexProgress>()
  vi.spyOn(PersistenceSource.prototype, 'update').mockImplementationOnce(async function (this: PersistenceSource, stopped, activeSearch) {
    entered.resolve(undefined)
    await gate.promise
    // The spy calls the original method once its one replacement is used.
    const updating = this.update(stopped, activeSearch)
    outcome.resolve(updating)
    return updating
  })
  const release = (): void => { gate.resolve(undefined) }
  onTestFinished(release)
  return { entered: entered.promise, release, outcome: outcome.promise }
}

/**
 * Hold the next single-Session indexing until the returned gate resolves.
 * @returns `entered` once the indexing started, and `release` to run it.
 */
export function holdEnsure(): { entered: Promise<undefined>; release: () => void } {
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  vi.spyOn(PersistenceSource.prototype, 'ensure').mockImplementationOnce(async function (this: PersistenceSource, sessionId) {
    entered.resolve(undefined)
    await gate.promise
    return this.ensure(sessionId)
  })
  const release = (): void => { gate.resolve(undefined) }
  onTestFinished(release)
  return { entered: entered.promise, release }
}

type Search = SessionSearchService & { close(): Promise<void> }

/** One stored event with time `seq * 10`. */
export const event = (seq: number, type: string, data: unknown): SessionEvent =>
  ({ seq: SessionSeq(seq), time: seq * 10, type, data } as SessionEvent)
/** One event appended to the conversation surface. */
const surfaced = (seq: number, type: string, data: unknown): SessionEvent => ({ ...event(seq, type, data), surfaceOp: 'append' } as SessionEvent)
/** Turn and step coordinates of the events after {@link opening}. */
const STEP = { turn: 1, step: 1 }
const MODEL = { kind: 'model', provider: 'p', model: 'm' }
/** The first turn and step at seq 0 and 1, left open so the events after them may hold replies and tool use. */
export const opening = (): SessionEvent[] => [event(0, 'turn/start', { turn: 1 }), event(1, 'step/start', STEP)]
/** A model reply at `seq` inside the {@link opening} step, with visible text and optional reasoning. */
export const reply = (seq: number, text: string, reasoning?: string): SessionEvent => surfaced(seq, 'assistant/message', {
  ...STEP, stream: [],
  message: { id: `m${seq}`, role: 'assistant', source: MODEL, content: [...reasoning === undefined ? [] : [{ type: 'reasoning', text: reasoning }], { type: 'text', text }] },
})
/** A user message at `seq`; a `kind` other than `user` marks context the harness injected. */
export const prompt = (seq: number, text: string, kind = 'user'): SessionEvent =>
  surfaced(seq, 'user/message', { id: `u${seq}`, role: 'user', source: { kind }, content: [{ type: 'text', text }] })
/** A title the user set at `seq`. */
export const title = (seq: number, text: string): SessionEvent => event(seq, 'session/title', { title: text, messageSeqs: [], source: { kind: 'user' } })
/**
 * One tool use inside the {@link opening} step: the reply advertising the call at `seq`, the call at `seq + 1`, and,
 * when `output` is given, its result at `seq + 2`, failed when `error` is given.
 */
export const toolUse = (
  seq: number, name: string, args: string, output?: string, error?: { readonly code: string; readonly reason: string },
): SessionEvent[] => {
  const callId = `c${seq}`
  const events = [
    surfaced(seq, 'assistant/message', {
      ...STEP, stream: [], message: { id: `m${seq}`, role: 'assistant', source: MODEL, content: [{ type: 'tool-call', id: callId, name, arguments: args }] },
    }),
    event(seq + 1, 'tool/call', { ...STEP, callId, name, arguments: args }),
  ]
  if (output === undefined) return events
  const message = { id: `r${seq}`, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: output }] }
  const result = error === undefined ? { ...STEP, message } : { ...STEP, message: { ...message, isError: true }, error }
  return [...events, surfaced(seq + 2, 'tool/result', result)]
}
/** One complete stored turn of six events from `seq`: the prompt is at `seq + 2` and the reply at `seq + 3`. */
export const turn = (seq: number, prompt: string, answer: string): SessionEvent[] => {
  const number = Math.floor(seq / 6) + 1
  return [
    event(seq, 'turn/start', { turn: number }),
    event(seq + 1, 'step/start', { turn: number, step: 1 }),
    { ...event(seq + 2, 'user/message', { id: `u${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] }), surfaceOp: 'append' } as SessionEvent,
    {
      ...event(seq + 3, 'assistant/message', {
        turn: number, step: 1, stream: [],
        message: { id: `m${seq}`, role: 'assistant', content: [{ type: 'text', text: answer }], source: { kind: 'model', provider: 'p', model: 'm' } },
      }),
      surfaceOp: 'append',
    } as SessionEvent,
    event(seq + 4, 'step/end', { turn: number, step: 1 }),
    event(seq + 5, 'turn/end', { turn: number, reason: { kind: 'completed' } }),
  ]
}
/** Turns from `seq` with one reply each. */
export const turns = (seq: number, ...answers: string[]): SessionEvent[] => answers.flatMap((answer, index) => turn(seq + index * 6, 'ask', answer))
/** A Session header created at 1000. */
export const header = (id: string, extra: Partial<SessionHeader> = {}): SessionHeader =>
  ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1000, isSeeded: false, ...extra })

/** A JSONL Session root, a Context with its persistence provider, and helpers to store and observe Sessions. */
export const jsonlStore = () => sessionStore('jsonl')

/** A SQLite Session root, a Context with its persistence provider, and helpers to store and observe Sessions. */
export const sqliteStore = () => sessionStore('sqlite')

async function sessionStore(backend: 'jsonl' | 'sqlite') {
  const root = await mkdtemp(join(tmpdir(), `dsh-session-search-${backend}-`))
  const persist = (context: Context) => {
    const options = { root: join(root, 'sessions'), compression: 'none' } as const
    // Fixture events date from 1970; SQLite would archive them at once.
    return backend === 'jsonl' ? context.plugin(JsonlPersistence, options) : context.plugin(SqlitePersistence, { ...options, coldAfterDays: 0 })
  }
  const contexts: Context[] = []
  onTestFinished(async () => {
    try {
      for (const context of contexts.reverse()) await context.fiber.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  const ctx = new Context()
  contexts.push(ctx)
  let persistence = persist(ctx)
  await persistence

  /** Replace the persistence service over the same root, as a profile reload does; `remount` `false` leaves none mounted. */
  async function rebind(remount = true): Promise<void> {
    await persistence.dispose()
    if (!remount) return
    persistence = persist(ctx)
    await persistence
  }

  async function store(id: string, events: readonly SessionEvent[], extra: Partial<SessionHeader> = {}): Promise<void> {
    const writer = await ctx.sessionPersistence.create(header(id, extra))
    if (events.length > 0) await writer.append(events)
    await writer.close()
  }

  async function append(id: string, events: readonly SessionEvent[]): Promise<void> {
    const writer = await ctx.sessionPersistence.open(SessionId(id), 'write')
    await writer.append(events)
    await writer.close()
  }

  async function fork(
    id: string, parent: string, cut: number, own: readonly SessionEvent[], extra: Partial<SessionHeader> = {},
  ): Promise<void> {
    const marker = event(cut, 'session/end-seed', { inherited: true })
    const forkHeader = header(id, { isSeeded: true, parentSession: SessionId(parent), createdAt: 2000, ...extra })
    const writer = await ctx.sessionPersistence.create(forkHeader, {
      inheritedEventCount: SessionLogOffset(cut),
      parentSource: { sessionId: SessionId(parent), endSeq: SessionLogOffset(cut), continuation: [marker] },
    })
    if (own.length > 0) await writer.append(own)
    await writer.close()
  }

  function live(id: string, seq = 0): Session {
    // The search provider reads only these members of a live Session.
    return { id: SessionId(id), header: header(id), inheritedEventCount: SessionLogOffset(0), seq: SessionLogOffset(seq) } as Session
  }

  function emit(session: Session, ...events: SessionEvent[]): void {
    for (const appended of events) ctx.emit('session/event', session, appended)
  }

  async function mount(config: Partial<Config> = {}, context = ctx): Promise<Search> {
    // Specs about results wait for the whole index; specs about partial results lower the wait themselves.
    // Each provider gets its own service scope, as in its own process.
    const scope = context.isolate('sessionSearch')
    await scope.plugin(SqliteSessionSearch, { indexPath: join(root, 'index.sqlite'), warmup: false, queryWaitMs: 60_000, buildSessions: 8, ...config })
    return scope.sessionSearch as SqliteSessionSearch
  }

  /** Mount a provider as another process would: its own persistence over the same root, sharing the index. */
  async function peer(config: Partial<Config> = {}): Promise<Search> {
    const context = new Context()
    contexts.push(context)
    await persist(context)
    return mount(config, context)
  }

  return { root, ctx, contexts, store, append, fork, live, emit, mount, peer, rebind }
}
