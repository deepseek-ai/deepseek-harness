/**
 * Session Controller search over `ctx.sessionSearch`: sidebar visibility, highlighted
 * excerpts, availability without an index, query validation, and failure mapping.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as SqlitePersistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import SessionSearchService, {
  SESSION_SEARCH_FIELDS,
  SessionSearchError,
  type SessionSearchCapabilities,
  type SessionSearchQuery,
  type SessionSearchSessionHit,
  type SessionSearchStreamFrame,
} from '@deepseek-ai/dsh-session-search'
import SqliteSessionSearch from '@deepseek-ai/dsh-session-search-sqlite'
import type { SessionSearchStreamRequest } from '../src/types.ts'
import { createSessionTestRemote } from './test-remote.ts'

const defaults = { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' }

function hit(id: string, title?: string): SessionSearchSessionHit {
  return {
    sessionId: SessionId(id),
    ...(title === undefined ? {} : { title }),
    cwd: '/project',
    createdAt: 100,
    match: { field: 'response', seq: SessionSeq(3), time: 200, snippet: `found ${id}`, highlights: [{ start: 0, end: 5 }] },
  }
}

/** Programmable `ctx.sessionSearch` that records each query. */
class StubSearch extends SessionSearchService {
  readonly queries: Array<{ query: SessionSearchQuery; signal: AbortSignal | undefined }> = []

  constructor(
    ctx: Context,
    private readonly answer: (query: SessionSearchQuery) => SessionSearchStreamFrame[] | Error,
    private readonly enabled = true,
    private readonly maxLimit = 100,
  ) {
    super(ctx)
  }

  override capabilities(): SessionSearchCapabilities {
    return {
      enabled: this.enabled, indexedFields: SESSION_SEARCH_FIELDS, maxLimit: this.maxLimit,
    }
  }

  override async *stream(query: SessionSearchQuery, options?: { signal?: AbortSignal }): AsyncIterable<SessionSearchStreamFrame> {
    this.queries.push({ query, signal: options?.signal })
    const answer = this.answer(query)
    if (answer instanceof Error) throw answer
    yield* answer
  }

  override searchSession(): Promise<never> {
    return Promise.reject(new Error('not used by the controller'))
  }
}

/** Workspace registry facts the search reads: the archive set. */
function provideWorkspaces(ctx: Context, archived: readonly string[] = []): void {
  ctx.provide('workspaceRegistry', { archivedSessionIds: archived.map(SessionId) } as never)
}

async function baseContext(archived: readonly string[] = []): Promise<Context> {
  const ctx = new Context()
  provideWorkspaces(ctx, archived)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

async function withStub(
  answer: (query: SessionSearchQuery) => SessionSearchStreamFrame[] | Error,
  enabled = true,
  archived: readonly string[] = [],
  maxLimit = 100,
) {
  const ctx = await baseContext(archived)
  let stub!: StubSearch
  await ctx.plugin({ name: 'stub-search', apply: (child: Context) => { stub = new StubSearch(child, answer, enabled, maxLimit) } })
  return { remote: await createSessionTestRemote(ctx, defaults), stub }
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = []
  for await (const value of source) values.push(value)
  return values
}

describe('session.searchStream', () => {
  it('forwards provider batches as they arrive and ends with the result bound', async () => {
    const { remote, stub } = await withStub(() => [
      { type: 'matches', items: [hit('first')] },
      { type: 'matches', items: [hit('second')] },
      { type: 'done', hasMore: true, complete: true },
    ], true, ['archived'])
    const signal = new AbortController().signal
    expect(await collect(remote.searchStream({ query: ' needle ' }, signal))).toEqual([
      { type: 'matches', items: [{ sessionId: 'first', field: 'response', snippet: 'found first', highlights: [{ start: 0, end: 5 }] }] },
      { type: 'matches', items: [{ sessionId: 'second', field: 'response', snippet: 'found second', highlights: [{ start: 0, end: 5 }] }] },
      { type: 'done', hasMore: true, available: true, complete: true },
    ])
    expect(stub.queries).toEqual([{
      query: { query: 'needle', origins: [null, 'rewind'], requireCwd: true, limit: 20, excludeSessionIds: ['archived'] },
      signal,
    }])
  })

  it('excludes previous hits without dropping archive filters and forwards settled gaps', async () => {
    const progress = { state: 'failed' as const, counts: { indexed: 8, total: 9 } }
    const { remote, stub } = await withStub(() => [{ type: 'done', hasMore: false, complete: false, progress }], true, ['old'])
    const next = { query: 'x', seen: [SessionId('first')], expanded: true, continuation: true }
    // Store-wide counts stay on the Host; the sidebar reads only the coverage state.
    expect(await collect(remote.searchStream(next))).toEqual([{ type: 'done', hasMore: false, available: true, complete: false, progress: { state: 'failed' } }])
    expect(stub.queries[0]?.query.excludeSessionIds).toEqual(['old', 'first'])
    await collect(remote.searchStream({ ...next, archived: 'only' }))
    expect(stub.queries[1]?.query).toMatchObject({ includeSessionIds: ['old'], excludeSessionIds: ['first'] })
  })

  it('expands only on demand and respects the provider cap', async () => {
    for (const max of [40, 200]) {
      const { remote, stub } = await withStub(() => [{ type: 'done', hasMore: false, complete: true }], true, [], max)
      await collect(remote.searchStream({ query: 'PR#', expanded: true }))
      expect(stub.queries[0]?.query.limit).toBe(Math.min(100, max))
    }
  })

  it('limits the query to the chosen archived Sessions and the provider limit', async () => {
    const { remote, stub } = await withStub(() => [{ type: 'done', hasMore: false, complete: true }], true, ['old'], 5)
    await collect(remote.searchStream({ query: 'x', archived: 'only' }))
    await collect(remote.searchStream({ query: 'x', archived: 'include' }))
    expect(stub.queries.map(({ query }) => query)).toEqual([
      { query: 'x', origins: [null, 'rewind'], requireCwd: true, limit: 5, includeSessionIds: ['old'] },
      { query: 'x', origins: [null, 'rewind'], requireCwd: true, limit: 5 },
    ])
  })

  it('reports an unavailable index and maps failures', async () => {
    const disabled = await withStub(() => [], false)
    expect(await collect(disabled.remote.searchStream({ query: 'x' }))).toEqual([{ type: 'done', hasMore: false, available: false, complete: true }])
    const failed = await withStub(() => new Error('index unreadable'))
    await expect(collect(failed.remote.searchStream({ query: 'x' }))).rejects.toMatchObject({ code: 'gateway/internal' })
    const cancelled = await withStub(() => new SessionSearchError('stopped', 'SESSION_SEARCH_ABORTED'))
    await expect(collect(cancelled.remote.searchStream({ query: 'x' }))).rejects.toMatchObject({ code: 'gateway/cancelled' })
    await expect(collect(failed.remote.searchStream({ query: '' }))).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('rejects an archived choice other than exclude, include, or only', async () => {
    const { remote, stub } = await withStub(() => [])
    const archived = 'all' as SessionSearchStreamRequest['archived']
    await expect(collect(remote.searchStream({ query: 'x', archived }))).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(stub.queries).toEqual([])
  })

  it('stops reading when the caller aborts between batches', async () => {
    const controller = new AbortController()
    const { remote } = await withStub(() => [
      { type: 'matches', items: [hit('first')] },
      { type: 'matches', items: [hit('second')] },
      { type: 'done', hasMore: false, complete: true },
    ])
    const received: unknown[] = []
    await expect((async () => {
      for await (const frame of remote.searchStream({ query: 'x' }, controller.signal)) {
        received.push(frame)
        controller.abort()
      }
    })()).rejects.toThrow()
    expect(received).toHaveLength(1)
  })
})

describe('session.search', () => {
  it('reports an unavailable index instead of failing', async () => {
    const remote = await createSessionTestRemote(await baseContext(), defaults)
    await expect(remote.search({ query: 'anything' })).resolves.toEqual({ ok: true, value: { items: [], hasMore: false, available: false, complete: true } })
    const disabled = await withStub(() => [], false)
    await expect(disabled.remote.search({ query: 'anything' })).resolves.toEqual({ ok: true, value: { items: [], hasMore: false, available: false, complete: true } })
    expect(disabled.stub.queries).toEqual([])
  })

  it('excludes non-sidebar Sessions in the query and returns highlighted excerpts', async () => {
    const { remote, stub } = await withStub(() => [
      { type: 'matches', items: [hit('first', 'First title')] },
      { type: 'matches', items: [hit('second')] },
      { type: 'done', hasMore: true, complete: false },
    ])
    const signal = new AbortController().signal
    const response = await remote.search({ query: '  needle  ' }, signal)
    expect(response).toEqual({
      ok: true,
      value: {
        items: [
          { sessionId: 'first', title: 'First title', field: 'response', snippet: 'found first', highlights: [{ start: 0, end: 5 }] },
          { sessionId: 'second', field: 'response', snippet: 'found second', highlights: [{ start: 0, end: 5 }] },
        ],
        hasMore: true,
        available: true,
        complete: false,
      },
    })
    expect(stub.queries).toEqual([{ query: { query: 'needle', origins: [null, 'rewind'], requireCwd: true, limit: 20 }, signal }])
  })

  it('asks for no more hits than the provider allows', async () => {
    const { remote, stub } = await withStub(() => [{ type: 'done', hasMore: false, complete: true }], true, [], 10)
    await expect(remote.search({ query: 'needle' })).resolves.toMatchObject({ ok: true })
    expect(stub.queries[0]?.query.limit).toBe(10)
  })

  it('rejects invalid wire queries before searching', async () => {
    const { remote, stub } = await withStub(() => [])
    for (const query of ['', '   ', 'contains\0nul', 'x'.repeat(501)]) {
      await expect(remote.search({ query })).resolves.toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
    }
    expect(stub.queries).toEqual([])
  })

  it('maps cancellation and failures', async () => {
    const cancelled = await withStub(() => new SessionSearchError('stopped', 'SESSION_SEARCH_ABORTED'))
    await expect(cancelled.remote.search({ query: 'x' })).resolves.toMatchObject({ ok: false, error: { code: 'gateway/cancelled' } })

    const failed = await withStub(() => new Error('index unreadable'))
    const response = await failed.remote.search({ query: 'x' })
    expect(response).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
    if (response.ok) throw new Error('unreachable')
    expect(response.error.message).toContain('index unreadable')

    const controller = new AbortController()
    const aborting = await withStub(() => { controller.abort(); return new Error('late') })
    await expect(aborting.remote.search({ query: 'x' }, controller.signal)).resolves.toMatchObject({ ok: false, error: { code: 'gateway/cancelled' } })
    const preAborted = AbortSignal.abort()
    await expect(aborting.remote.search({ query: 'x' }, preAborted)).resolves.toMatchObject({ ok: false, error: { code: 'gateway/cancelled' } })

    const lateAbort = new AbortController()
    const afterResult = await withStub(() => { lateAbort.abort(); return [{ type: 'done', hasMore: false, complete: true }] })
    await expect(afterResult.remote.search({ query: 'x' }, lateAbort.signal)).resolves.toMatchObject({ ok: false, error: { code: 'gateway/cancelled' } })
  })

  it('searches SQLite Session history through the mounted provider', { timeout: 20_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-controller-search-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const ctx = await baseContext()
    await ctx.plugin(SqlitePersistence, { root, compression: 'none' })
    const id = SessionId('stored')
    const writer = await ctx.sessionPersistence.create({ version: SESSION_FORMAT_VERSION, id, createdAt: 1, cwd: '/work', isSeeded: false })
    await writer.append([
      { type: 'session/title', seq: SessionSeq(0), time: 2, data: { title: 'Lighthouse review', messageSeqs: [], source: { kind: 'user' } } },
      { type: 'turn/start', seq: SessionSeq(1), time: 3, data: { turn: 1 } },
      { type: 'step/start', seq: SessionSeq(2), time: 3, data: { turn: 1, step: 1 } },
      {
        type: 'assistant/message', seq: SessionSeq(3), time: 4, surfaceOp: 'append',
        data: { turn: 1, step: 1, stream: [], message: { id: 'm3', role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: 'The lighthouse beam is steady.' }] } },
      },
    ] as never)
    await writer.close()
    await ctx.plugin(SqliteSessionSearch, {
      indexPath: join(root, 'search.sqlite'),
      warmup: false,
    })
    const remote = await createSessionTestRemote(ctx, defaults)
    const response = await remote.search({ query: 'beam' })
    expect(response).toEqual({
      ok: true,
      value: {
        items: [{
          sessionId: 'stored', title: 'Lighthouse review', field: 'response', snippet: 'The lighthouse beam is steady.', highlights: [{ start: 15, end: 19 }],
        }],
        hasMore: false,
        available: true,
        complete: true,
      },
    })
  })
})
