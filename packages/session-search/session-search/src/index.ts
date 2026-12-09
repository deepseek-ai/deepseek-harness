/**
 * Standalone session full-text search Service Definition (`ctx.sessionSearch`).
 *
 * Providers maintain their own disposable full-text index and expose ranked,
 * highlighted matches across all sessions, selected workspaces, or one session
 * without depending on `SessionQueryEngine` or `SessionObservation`.
 * @module @deepseek-ai/dsh-session-search
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {
  SessionSearchCapabilities,
  SessionSearchErrorCode,
  SessionSearchField,
  SessionSearchOptions,
  SessionSearchQuery,
  SessionSearchResult,
  SessionSearchSessionHit,
  SessionSearchStreamFrame,
  SessionSearchWithinQuery,
  SessionSearchWithinResult,
} from './types.ts'

export type * from './types.ts'

/** Every semantic field known to the session-search contract, in canonical display order. */
export const SESSION_SEARCH_FIELDS: readonly SessionSearchField[] = [
  'title',
  'prompt',
  'response',
  'thinking',
  'tool-call',
  'tool-result',
]

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Standalone full-text search service over session titles, user prompts, responses, thinking, and tool activity. */
    sessionSearch: SessionSearchService
  }
}

/**
 * Typed failure raised by `ctx.sessionSearch` implementations, helpers, and consumers.
 */
export class SessionSearchError extends HarnessError {
  override readonly code: SessionSearchErrorCode

  /**
   * @param message - human-readable failure diagnostic.
   * @param code - closed machine-routable failure classification.
   * @param options - optional underlying cause.
   */
  constructor(message: string, code: SessionSearchErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}

/**
 * Abstract standalone session full-text search service (`ctx.sessionSearch`).
 *
 * Concrete providers implement {@link capabilities}, {@link stream}, and
 * {@link searchSession}; {@link search} collects {@link stream} frames into one
 * bounded result for unary callers such as model tools.
 */
export abstract class SessionSearchService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessionSearch')
  }

  /**
   * Report whether full-text search is enabled, which semantic fields are indexed,
   * and the largest accepted `limit`.
   * @returns current provider capabilities.
   */
  abstract capabilities(): SessionSearchCapabilities

  /**
   * Stream ranked cross-session or workspace-scoped search hits in bounded batches,
   * ending with one `done` frame.
   * @param query - search text, scope, field selection, session filters, and result limit.
   * @param options - optional cooperative cancellation.
   * @returns ordered stream of `matches` batches followed by one terminal `done` frame.
   */
  abstract stream(
    query: SessionSearchQuery,
    options?: SessionSearchOptions,
  ): AsyncIterable<SessionSearchStreamFrame>

  /**
   * Collect the streamed cross-session or workspace-scoped hits into one bounded result, in arrival order.
   * @param query - search text, scope, field selection, session filters, and result limit.
   * @param options - optional cooperative cancellation.
   * @returns collected session hits with the `hasMore` and `complete` indicators.
   */
  async search(
    query: SessionSearchQuery,
    options?: SessionSearchOptions,
  ): Promise<SessionSearchResult> {
    const items: SessionSearchSessionHit[] = []
    let hasMore = false
    let complete = true
    let sawDone = false
    for await (const frame of this.stream(query, options)) {
      if (frame.type === 'matches') {
        items.push(...frame.items)
      } else {
        hasMore = frame.hasMore
        complete = frame.complete
        sawDone = true
      }
    }
    if (!sawDone) {
      throw new SessionSearchError(
        'session search stream ended without a terminal done frame',
        'SESSION_SEARCH_INDEX_FAILED',
      )
    }
    return { items, hasMore, complete }
  }

  /**
   * Search semantic fields within one session and return ranked highlighted matches.
   * @param query - target session identity, search text, field selection, and bounds.
   * @param options - optional cooperative cancellation.
   * @returns target session metadata and ranked field matches.
   */
  abstract searchSession(
    query: SessionSearchWithinQuery,
    options?: SessionSearchOptions,
  ): Promise<SessionSearchWithinResult>
}

export default SessionSearchService
