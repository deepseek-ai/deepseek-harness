/** Unit tests for the standalone SessionSearchService contract and errors. */

import { Context } from '@deepseek-ai/cordis'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import SessionSearchService, {
  SESSION_SEARCH_FIELDS,
  SessionSearchError,
  type SessionSearchCapabilities,
  type SessionSearchOptions,
  type SessionSearchQuery,
  type SessionSearchSessionHit,
  type SessionSearchStreamFrame,
  type SessionSearchWithinQuery,
  type SessionSearchWithinResult,
} from '@deepseek-ai/dsh-session-search'

class StubSessionSearchService extends SessionSearchService {
  constructor(
    ctx: Context,
    private readonly frames: readonly SessionSearchStreamFrame[],
  ) {
    super(ctx)
  }

  override capabilities(): SessionSearchCapabilities {
    return {
      enabled: true,
      indexedFields: SESSION_SEARCH_FIELDS,
      maxLimit: 100,
    }
  }

  override async *stream(
    _query: SessionSearchQuery,
    options?: SessionSearchOptions,
  ): AsyncIterable<SessionSearchStreamFrame> {
    for (const frame of this.frames) {
      options?.signal?.throwIfAborted()
      yield frame
    }
  }

  override async searchSession(
    query: SessionSearchWithinQuery,
    options?: Pick<SessionSearchOptions, 'signal'>,
  ): Promise<SessionSearchWithinResult> {
    options?.signal?.throwIfAborted()
    return {
      sessionId: query.sessionId,
      items: [
        {
          seq: SessionSeq(1),
          time: 1000,
          field: 'response',
          snippet: query.query,
          highlights: [{ start: 0, end: query.query.length }],
        },
      ],
      hasMore: false,
      complete: true,
    }
  }
}

describe('SessionSearchService', () => {
  const hitA: SessionSearchSessionHit = {
    sessionId: SessionId('s-1'),
    title: 'Sqlite design',
    cwd: '/work/app',
    createdAt: 100,
    match: {
      field: 'title',
      seq: SessionSeq(0),
      time: 100,
      snippet: 'Sqlite design',
      highlights: [{ start: 0, end: 6 }],
    },
  }
  const hitB: SessionSearchSessionHit = {
    sessionId: SessionId('s-2'),
    createdAt: 200,
    match: {
      field: 'response',
      seq: SessionSeq(3),
      time: 250,
      snippet: 'Sqlite FTS5 response',
      highlights: [{ start: 0, end: 6 }],
    },
  }

  it('lists every semantic field in canonical display order', () => {
    expect(SESSION_SEARCH_FIELDS).toEqual(['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result'])
  })

  it('registers on ctx.sessionSearch and collects streamed frames in search()', async () => {
    const root = new Context()
    const fiber = root.use(StubSessionSearchService, [
      { type: 'matches', items: [hitA] },
      { type: 'matches', items: [hitB] },
      { type: 'done', hasMore: true, complete: false },
    ])
    await fiber
    try {
      expect(root.sessionSearch.capabilities().enabled).toBe(true)
      const collected = await root.sessionSearch.search({ query: 'Sqlite' })
      expect(collected).toEqual({ items: [hitA, hitB], hasMore: true, complete: false })

      const within = await root.sessionSearch.searchSession({
        sessionId: SessionId('s-1'),
        query: 'Sqlite',
      })
      expect(within.items).toHaveLength(1)
      expect(within.items[0]?.field).toBe('response')
    } finally {
      await fiber.dispose()
    }
    expect(root.get('sessionSearch')).toBeUndefined()
  })

  it('returns at the first done frame in search() and ignores later frames', async () => {
    const root = new Context()
    const fiber = root.use(StubSessionSearchService, [
      { type: 'matches', items: [hitA] },
      { type: 'done', hasMore: true, complete: false },
      { type: 'matches', items: [hitB] },
      { type: 'done', hasMore: false, complete: true },
    ])
    await fiber
    try {
      await expect(root.sessionSearch.search({ query: 'Sqlite' })).resolves.toEqual({
        items: [hitA],
        hasMore: true,
        complete: false,
      })
    } finally {
      await fiber.dispose()
    }
  })

  it('rejects with SESSION_SEARCH_INDEX_FAILED when a stream ends without a done frame', async () => {
    const root = new Context()
    const fiber = root.use(StubSessionSearchService, [{ type: 'matches', items: [] }])
    await fiber
    try {
      await expect(root.sessionSearch.search({ query: 'missing-done' })).rejects.toMatchObject({
        name: 'SessionSearchError',
        code: 'SESSION_SEARCH_INDEX_FAILED',
      })
    } finally {
      await fiber.dispose()
    }
  })

  it('preserves error code, message, name, and cause on SessionSearchError', () => {
    const cause = new Error('disk I/O')
    const error = new SessionSearchError('search index failed', 'SESSION_SEARCH_INDEX_FAILED', { cause })
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('SessionSearchError')
    expect(error.code).toBe('SESSION_SEARCH_INDEX_FAILED')
    expect(error.message).toBe('search index failed')
    expect(error.cause).toBe(cause)
  })
})
