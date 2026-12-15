/** A real SQLite Session store with direct row helpers, and a mounted search provider over it. @module */
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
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
import { AttachedStoreSource } from '../src/source-attached.ts'
import type { IndexProgress } from '../src/source.ts'

/** Header facts written for one fixture Session. */
export interface FixtureSession {
  readonly id: string
  readonly cwd?: string
  readonly origin?: string
  readonly parent?: string
  readonly createdAt?: number
  /** Fork parent Session and the cut (exclusive seq) the fork inherits. */
  readonly forkOf?: { readonly session: string; readonly baseSeq: number }
}

/** One stored event written directly as a row. */
export interface FixtureEvent {
  readonly seq: number
  readonly type: string
  readonly data: unknown
  readonly time?: number
  readonly zstd?: boolean
}

/** Assistant message payload with visible text and optional reasoning. */
export function assistant(text: string, reasoning?: string): unknown {
  const content: unknown[] = [{ type: 'text', text }]
  if (reasoning !== undefined) content.unshift({ type: 'reasoning', text: reasoning })
  return { message: { role: 'assistant', content } }
}

/** Tool call payload. */
export function toolCall(name: string, args: string): unknown {
  return { id: 'call', name, arguments: args }
}

/** Tool result payload. */
export function toolResult(text: string): unknown {
  return { message: { role: 'tool', content: [{ type: 'text', text }] } }
}

/**
 * Create a Session store through the SQLite persistence plugin, then expose direct row writes.
 * @param useDefaultIndex - let mounted providers choose their own index instead of sharing a fixed fixture path.
 * @returns the store paths, a writable connection, and fixture writers.
 */
export async function sessionStore(useDefaultIndex = false) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-search-'))
  const persistence = new Context()
  await persistence.plugin(SqlitePersistence, { root, compression: 'none' })
  const writer = await persistence.sessionPersistence.create({ version: SESSION_FORMAT_VERSION, id: SessionId('bootstrap'), createdAt: 0, isSeeded: false })
  await writer.append([{ type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } }])
  await writer.close()
  await persistence.fiber.dispose()
  const path = join(root, '.segments', 'sessions.sqlite')
  const db = new DatabaseSync(path)
  const contexts: Context[] = []
  onTestFinished(async () => {
    try {
      await Promise.all(contexts.map(context => context.fiber.dispose()))
    } finally {
      db.close()
      await rm(root, { recursive: true, force: true })
    }
  })
  const heads = new Map<string, number>()

  function session(spec: FixtureSession): void {
    const parent = spec.forkOf === undefined ? null : heads.get(spec.forkOf.session) as number
    const segment = Number(db.prepare('INSERT INTO segments (segment_uuid, parent_id, base_seq) VALUES (?, ?, ?)')
      .run(`segment-${spec.id}`, parent, spec.forkOf?.baseSeq ?? 0).lastInsertRowid)
    heads.set(spec.id, segment)
    const header = {
      version: SESSION_FORMAT_VERSION, id: spec.id, createdAt: spec.createdAt ?? 1000, isSeeded: false,
      ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
      ...(spec.origin === undefined ? {} : { origin: spec.origin }),
      ...(spec.parent === undefined ? {} : { parentSession: spec.parent }),
    }
    db.prepare('INSERT INTO sessions (session_id, header, head_segment_id, inherited_count) VALUES (?, ?, ?, ?)')
      .run(spec.id, JSON.stringify(header), segment, spec.forkOf?.baseSeq ?? 0)
  }

  function events(sessionId: string, list: readonly FixtureEvent[]): void {
    const segment = heads.get(sessionId) as number
    const insert = db.prepare('INSERT INTO events (segment_id, seq, type, time, codec, data) VALUES (?, ?, ?, ?, ?, ?)')
    for (const event of list) {
      const text = JSON.stringify(event.data)
      insert.run(segment, event.seq, event.type, event.time ?? event.seq * 10, event.zstd === true ? 1 : 0,
        event.zstd === true ? zstdCompressSync(Buffer.from(text)) : text)
    }
  }

  function evict(sessionId: string): void {
    const segment = heads.get(sessionId) as number
    db.prepare('INSERT INTO cold_segments (segment_id, archive, sha256, bytes) VALUES (?, ?, ?, 1)').run(segment, `cold-${segment}`, 'x')
    db.prepare('UPDATE events SET codec = 254, data = X\'\' WHERE segment_id = ?').run(segment)
  }

  function restore(sessionId: string, list: readonly FixtureEvent[]): void {
    const segment = heads.get(sessionId) as number
    for (const event of list) {
      db.prepare('UPDATE events SET codec = 0, data = ? WHERE segment_id = ? AND seq = ?').run(JSON.stringify(event.data), segment, event.seq)
    }
    db.prepare('DELETE FROM cold_segments WHERE segment_id = ?').run(segment)
  }

  async function mount(
    config: Partial<Config> = {},
    prepare?: (context: Context) => void,
  ): Promise<SessionSearchService & { close(): Promise<void> }> {
    const context = new Context()
    contexts.push(context)
    prepare?.(context)
    await context.plugin(SqliteSessionSearch, {
      // Specs about results wait for the whole index; specs about partial results lower the wait themselves.
      source: 'sqlite-store', persistencePath: path, warmup: false, queryWaitMs: 60_000,
      ...useDefaultIndex ? {} : { indexPath: join(root, 'search.sqlite') }, ...config,
    })
    return context.sessionSearch as SqliteSessionSearch
  }

  return { root, path, db, session, events, evict, restore, mount }
}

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
 * Hold the next attached-store build slice until the returned gate resolves.
 * @returns `entered` once the slice started, `release` to run it, and `outcome` settling as the slice does.
 */
export function holdSlice(): { entered: Promise<undefined>; release: () => void; outcome: Promise<IndexProgress> } {
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  const outcome = Promise.withResolvers<IndexProgress>()
  vi.spyOn(AttachedStoreSource.prototype, 'update').mockImplementationOnce(async function (this: AttachedStoreSource, stopped) {
    entered.resolve(undefined)
    await gate.promise
    // The spy calls the original method once its one replacement is used.
    const updating = this.update(stopped)
    outcome.resolve(updating)
    return updating
  })
  const release = (): void => { gate.resolve(undefined) }
  onTestFinished(release)
  return { entered: entered.promise, release, outcome: outcome.promise }
}

/**
 * Hold the next single-Session indexing of an attached store until the returned gate resolves.
 * @returns `entered` once the indexing started, and `release` to run it.
 */
export function holdEnsure(): { entered: Promise<undefined>; release: () => void } {
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  vi.spyOn(AttachedStoreSource.prototype, 'ensure').mockImplementationOnce(async function (this: AttachedStoreSource, sessionId) {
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
export async function jsonlStore() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-search-jsonl-'))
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
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })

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

  async function fork(id: string, parent: string, cut: number, own: readonly SessionEvent[]): Promise<void> {
    const marker = event(cut, 'session/end-seed', { inherited: true })
    const writer = await ctx.sessionPersistence.create(header(id, { isSeeded: true, parentSession: SessionId(parent), createdAt: 2000 }), {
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
    await context.plugin(SqliteSessionSearch, { indexPath: join(root, 'index.sqlite'), warmup: false, queryWaitMs: 60_000, buildSessions: 8, ...config })
    return context.sessionSearch as SqliteSessionSearch
  }

  /** Mount a provider as another process would: its own persistence over the same root, sharing the index. */
  async function peer(config: Partial<Config> = {}): Promise<Search> {
    const context = new Context()
    contexts.push(context)
    await context.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })
    return mount(config, context)
  }

  return { root, ctx, contexts, store, append, fork, live, emit, mount, peer }
}
