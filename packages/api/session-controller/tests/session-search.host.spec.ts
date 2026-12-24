/**
 * Session Controller search over `ctx.sessionSearch`: sidebar visibility, excerpts,
 * query validation, and unavailable/failure mapping.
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
import { createSessionTestRemote } from './test-remote.ts'

const defaults = { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' }

function hit(id: string, cwd: string | null = '/project', title?: string): SessionSearchSessionHit {
  return {
    sessionId: SessionId(id),
    ...(title === undefined ? {} : { title }),
    ...(cwd === null ? {} : { cwd }),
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

async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

async function withStub(answer: (query: SessionSearchQuery) => SessionSearchStreamFrame[] | Error, enabled = true, maxLimit = 100) {
  const ctx = await baseContext()
  let stub!: StubSearch
  await ctx.plugin({ name: 'stub-search', apply: (child: Context) => { stub = new StubSearch(child, answer, enabled, maxLimit) } })
  return { remote: await createSessionTestRemote(ctx, defaults), stub }
}

describe('session.search', () => {
  it('reports a deployment without a search index as an internal failure', async () => {
    const unavailable = { ok: false, error: { code: 'gateway/internal', message: 'session search is unavailable: this deployment has no usable session search index' } }
    const remote = await createSessionTestRemote(await baseContext(), defaults)
    await expect(remote.search({ query: 'anything' })).resolves.toMatchObject(unavailable)
    const disabled = await withStub(() => [], false)
    await expect(disabled.remote.search({ query: 'anything' })).resolves.toMatchObject(unavailable)
    expect(disabled.stub.queries).toEqual([])
  })

  it('excludes non-sidebar Sessions in the query and returns excerpts', async () => {
    const { remote, stub } = await withStub(() => [
      { type: 'matches', items: [hit('first', '/project', 'First title')] },
      { type: 'matches', items: [hit('second')] },
      { type: 'done', hasMore: true, complete: false },
    ])
    const signal = new AbortController().signal
    const response = await remote.search({ query: '  needle  ' }, signal)
    expect(response).toEqual({
      ok: true,
      value: {
        items: [
          { sessionId: 'first', snippet: 'found first' },
          { sessionId: 'second', snippet: 'found second' },
        ],
        hasMore: true,
        complete: false,
      },
    })
    expect(stub.queries).toEqual([{ query: { query: 'needle', origins: [null, 'rewind'], requireCwd: true, limit: 20 }, signal }])
  })

  it('asks for no more hits than the provider allows', async () => {
    const { remote, stub } = await withStub(() => [{ type: 'done', hasMore: false, complete: true }], true, 10)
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
        items: [{ sessionId: 'stored', snippet: 'The lighthouse beam is steady.' }],
        hasMore: false,
        complete: true,
      },
    })
  })
})
