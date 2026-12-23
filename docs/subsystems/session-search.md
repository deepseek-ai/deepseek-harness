# Session Search

English | [中文](session-search.zh.md)

Standalone full-text search contract (`ctx.sessionSearch`) across session titles, user prompts, assistant responses, thinking, tool calls, and optional tool results. The [service definition package](../../packages/session-search/session-search/README.md) declares scopes, field filters, UTF-16 highlight intervals, and streamed result frames without coupling to `ctx.sessionQuery`, `SessionObservation`, or `ctx.sessionPersistence`.

Source: [`packages/session-search/session-search/src/types.ts`](../../packages/session-search/session-search/src/types.ts)

## Fields, scopes, and highlighted matches

Search targets six explicit semantic fields rather than raw event payloads or synthetic context injections; `prompt` covers messages the user sent, not context the harness injected as user messages. Deployments configure which optional fields (`thinking`, `tool-result`) are indexed, and callers inspect `capabilities()` or pass `fields` per request. Highlight spans use half-open UTF-16 code-unit offsets `[start, end)` into `snippet` so JavaScript and React callers slice strings directly without re-tokenizing.

```ts type-equiv
/** Searchable semantic field kinds across session titles and events; `prompt` is text the user sent. */
type SessionSearchField =
  | 'title'
  | 'prompt'
  | 'response'
  | 'thinking'
  | 'tool-call'
  | 'tool-result'
```

```ts type-equiv
/** Cross-session search scope: all sessions, or sessions under selected workspaces. */
type SessionSearchScope =
  | { readonly kind: 'global' }
  | {
    readonly kind: 'workspace'
    /** Canonical absolute workspace directory paths to match against session `cwd`; an empty list matches no session. */
    readonly paths: readonly string[]
  }
```

```ts type-equiv
/** Half-open UTF-16 code-unit highlight interval `[start, end)` within a snippet. */
interface SessionSearchHighlightSpan {
  /** Inclusive UTF-16 code-unit start offset (`0 <= start < end <= snippet.length`). */
  readonly start: number
  /** Exclusive UTF-16 code-unit end offset. */
  readonly end: number
}
```

```ts type-equiv
/** Highlighted excerpt from one matched field in a session title or event. */
interface SessionSearchMatch {
  /** Semantic field that produced this excerpt. */
  readonly field: SessionSearchField
  /** Event sequence in the session log, or `null` when matched from session metadata without an event seq. */
  readonly seq: OptionalSessionSeq
  /** Event or title timestamp in Unix epoch milliseconds. */
  readonly time: number
  /** Bounded plain-text excerpt containing the matched terms. */
  readonly snippet: string
  /** Non-overlapping, ascending UTF-16 code-unit intervals within `snippet` that matched the query. */
  readonly highlights: readonly SessionSearchHighlightSpan[]
}
```

```ts type-equiv
/** Ranked session hit carrying metadata and one representative match. */
interface SessionSearchSessionHit {
  /** Matched session identity. */
  readonly sessionId: SessionId
  /** Latest known session title when available. */
  readonly title?: string
  /** Canonical working directory recorded on the session header when present. */
  readonly cwd?: string
  /** Session creation timestamp in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Direct parent session identity when present on the session header. */
  readonly parentSession?: SessionId
  /** Highlighted match chosen when the session is emitted. Later batches do not revise it. */
  readonly match: SessionSearchMatch
}
```

```ts type-equiv
/** Incremental frame emitted by {@link SessionSearchService.stream}. */
type SessionSearchStreamFrame =
  | {
    readonly type: 'matches'
    /**
     * Newly found session hits, best first within the batch. A provider that scans text newest first may emit a later
     * batch whose hits rank above an earlier one's, so callers keep the arrival order or sort the hits themselves.
     */
    readonly items: readonly SessionSearchSessionHit[]
  }
  | {
    readonly type: 'done'
    /**
     * Whether the provider found matching sessions beyond the requested `limit`. A provider that bounds how much text
     * one query checks reports only the matches it found within that bound.
     */
    readonly hasMore: boolean
    /**
     * Whether the provider's index held the whole stored history of every stored Session when it answered. A provider
     * that has not indexed some of it, because it is still building its index or waits to restore archived history,
     * answers from the part it holds and reports `false`.
     */
    readonly complete: boolean
    /** Incomplete coverage: retry only while indexing. Counts describe the whole store when known. */
    readonly progress?: {
      readonly state: 'indexing' | 'settled' | 'failed'
      readonly counts?: { readonly indexed: number; readonly total: number }
    }
  }
```

```ts type-equiv
/** Complete collected result of a cross-session search. */
interface SessionSearchResult {
  /** Session hits in the order their `matches` batches arrived, bounded by `limit`. */
  readonly items: readonly SessionSearchSessionHit[]
  /** Whether the provider found matching sessions beyond `items.length`; see the `done` frame. */
  readonly hasMore: boolean
  /** Whether the provider's index held the whole stored history of every stored Session; see the `done` frame. */
  readonly complete: boolean
}
```

```ts type-equiv
/** Complete collected result of a single-session search. */
interface SessionSearchWithinResult {
  /** Target session identity. */
  readonly sessionId: SessionId
  /** Canonical working directory recorded on the session header when present. */
  readonly cwd?: string
  /** Ranked event or title matches within the session, bounded by `limit`. */
  readonly items: readonly SessionSearchMatch[]
  /** Whether additional matches existed beyond `items.length`. */
  readonly hasMore: boolean
  /** Whether the Session's whole stored history was searchable; `false` while some of it is not indexed yet. */
  readonly complete: boolean
}
```

```ts type-equiv
/** Inclusive range over non-negative safe integers such as Unix epoch milliseconds. */
interface SessionSearchNumberRange {
  /** Inclusive lower bound; omitted means unbounded below. */
  readonly from?: number
  /** Inclusive upper bound; omitted means unbounded above. */
  readonly to?: number
}
```

```ts type-equiv
/** Cross-session or workspace-scoped search request. */
interface SessionSearchQuery {
  /** Caller search text; surrounding whitespace is ignored and empty queries are rejected. */
  readonly query: string
  /** Global or workspace scope; defaults to `{ kind: 'global' }`. */
  readonly scope?: SessionSearchScope
  /**
   * When `true`, keep only sessions whose header records a working directory, before ranking and `limit`;
   * a caller that can show only such sessions gets a full page.
   */
  readonly requireCwd?: boolean
  /**
   * Semantic fields to search. Omission uses the provider's configured default field set; an empty list is rejected
   * with `SESSION_SEARCH_INVALID_FILTER`. Fields the provider does not index are ignored, so a request for only
   * unindexed fields matches nothing.
   */
  readonly fields?: readonly SessionSearchField[]
  /** Restrict results to this allowlist of session IDs (for example archived-only views); an empty list matches no session. */
  readonly includeSessionIds?: readonly SessionId[]
  /** Exclude these session IDs before ranking and `limit` (for example archived sessions or the caller); an empty list excludes none. */
  readonly excludeSessionIds?: readonly SessionId[]
  /** Restrict session `origin` values (`null` matches ordinary top-level sessions with no `origin`); an empty list matches no session. */
  readonly origins?: readonly (SessionOrigin | null)[]
  /** Restrict parent session identities (`null` matches root sessions with no `parentSession`); an empty list matches no session. */
  readonly parentSessions?: readonly (SessionId | null)[]
  /** Inclusive session `createdAt` timestamp filter in Unix epoch milliseconds. */
  readonly createdAt?: SessionSearchNumberRange
  /** Inclusive matched-event timestamp filter in Unix epoch milliseconds. */
  readonly eventTime?: SessionSearchNumberRange
  /** Inclusive matched-event sequence filter. */
  readonly eventSeq?: {
    readonly from?: SessionSeq
    readonly to?: SessionSeq
  }
  /** Maximum ranked session hits to emit; defaults to the provider's configured limit. */
  readonly limit?: number
}
```

```ts type-equiv
/** Single-session search request returning ranked field matches within one session. */
interface SessionSearchWithinQuery {
  /** Target session to search within. */
  readonly sessionId: SessionId
  /** Caller search text; surrounding whitespace is ignored and empty queries are rejected. */
  readonly query: string
  /**
   * Semantic fields to search. Omission uses the provider's configured default field set; an empty list is rejected
   * with `SESSION_SEARCH_INVALID_FILTER`. Fields the provider does not index are ignored, so a request for only
   * unindexed fields matches nothing.
   */
  readonly fields?: readonly SessionSearchField[]
  /** Inclusive matched-event sequence filter. */
  readonly seq?: {
    readonly from?: SessionSeq
    readonly to?: SessionSeq
  }
  /** Inclusive matched-event timestamp filter in Unix epoch milliseconds. */
  readonly time?: SessionSearchNumberRange
  /** Maximum ranked matches to return; defaults to the provider's configured limit. */
  readonly limit?: number
}
```

```ts type-equiv
/** Closed error codes thrown by {@link SessionSearchError}. */
type SessionSearchErrorCode =
  /** The caller's signal aborted the search. */
  | 'SESSION_SEARCH_ABORTED'
  /** The provider was closed; it accepts no further queries. */
  | 'SESSION_SEARCH_CLOSED'
  /** No usable `ctx.sessionSearch`: none is mounted, or it reports `capabilities().enabled: false`. */
  | 'SESSION_SEARCH_DISABLED'
  /** The provider's index could not be opened, read, or written. */
  | 'SESSION_SEARCH_INDEX_FAILED'
  /** The provider configuration was rejected when it loaded. */
  | 'SESSION_SEARCH_INVALID_CONFIG'
  /** A filter, range, or field selection of the request was rejected. */
  | 'SESSION_SEARCH_INVALID_FILTER'
  /** The requested `limit` is not a positive integer within `capabilities().maxLimit`. */
  | 'SESSION_SEARCH_INVALID_LIMIT'
  /** The search text is empty, contains NUL, or is not a string. */
  | 'SESSION_SEARCH_INVALID_QUERY'
  /** `searchSession()` named a Session the source does not store. */
  | 'SESSION_SEARCH_SESSION_NOT_FOUND'
  /** The store the provider reads Sessions from is missing or unreadable. */
  | 'SESSION_SEARCH_SOURCE_UNAVAILABLE'
```

```ts type-equiv
/** Per-call execution options for search operations. */
interface SessionSearchOptions {
  /**
   * Cooperative cancellation signal. Aborting rejects the call with `SESSION_SEARCH_ABORTED`, including while it waits
   * for indexing, and ends a stream before its next batch; indexing that other queries share may continue.
   */
  readonly signal?: AbortSignal
  /** Prefer a matching non-title excerpt for each cross-session hit without changing its rank. */
  readonly preferContentExcerpt?: boolean
  /**
   * Marks a later page or an automatic retry of the same search. The provider may then skip re-listing the store for
   * new Sessions.
   */
  readonly continuation?: boolean
}
```

```ts type-equiv
/** Static capabilities and current availability of a mounted {@link SessionSearchService}. */
interface SessionSearchCapabilities {
  /** Whether the backend is currently enabled and has an accessible source store. */
  readonly enabled: boolean
  /** Semantic fields currently indexed and searchable in this deployment. */
  readonly indexedFields: readonly SessionSearchField[]
  /** Maximum accepted `limit` per query. */
  readonly maxLimit: number
}
```

## Streaming and single-session search

Cross-session and workspace-scoped queries stream ranked `SessionSearchSessionHit` batches through `stream(query, options)` and conclude with one `done` frame reporting `hasMore` and `complete`, allowing type-as-you-go UIs to render top hits immediately and abort superseded keystrokes. A provider that is still indexing answers from the part it holds, reports `complete: false`, and lets the caller ask again. Unary callers use `search(query, options)` to collect the same stream, while `searchSession(query, options)` returns ranked field-level matches inside one target session.

The [SQLite provider](../../packages/session-search/session-search-sqlite/README.md) implements the contract with a separate trigram index that matches folded substrings. It reads Sessions through `ctx.sessionPersistence`, so it covers every persistence backend, including the default JSONL storage and SQLite.

Archive membership (`includeSessionIds` / `excludeSessionIds`), workspace path restriction (`scope: { kind: 'workspace', paths }`), the recorded-working-directory filter (`requireCwd`), and origin filtering (`origins`) are passed explicitly by the caller so the search service owns no workspace-registry or principal state. See the [architecture Agent Note](../../.agents/notes/implemented/architecture/2026-12-08-standalone-session-search-service.md) for the service boundary rationale.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsessionsearch--sessionsearchservice-abstract-seam"></a>

### `ctx.sessionSearch` — `SessionSearchService` (abstract seam)

Abstract standalone session full-text search service (`ctx.sessionSearch`).

Concrete providers implement capabilities, stream, and searchSession; search collects stream frames into one bounded result for unary callers such as model tools.

```ts cordis-catalog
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
 * @param options - cancellation signal, content-excerpt preference, and continuation flag.
 * @returns ordered stream of `matches` batches followed by one terminal `done` frame.
 */
abstract stream( query: SessionSearchQuery, options?: SessionSearchOptions, ): AsyncIterable<SessionSearchStreamFrame>

/**
 * Collect the streamed cross-session or workspace-scoped hits into one bounded result, in arrival order,
 * and stop reading the stream at its first `done` frame.
 * @param query - search text, scope, field selection, session filters, and result limit.
 * @param options - cancellation signal, content-excerpt preference, and continuation flag, passed to {@link stream}.
 * @returns collected session hits with the `hasMore` and `complete` indicators.
 */
async search( query: SessionSearchQuery, options?: SessionSearchOptions, ): Promise<SessionSearchResult>

/**
 * Search semantic fields within one session and return ranked highlighted matches.
 * @param query - target session identity, search text, field selection, and bounds.
 * @param options - cancellation signal.
 * @returns target session metadata and ranked field matches.
 */
abstract searchSession( query: SessionSearchWithinQuery, options?: Pick<SessionSearchOptions, 'signal'>, ): Promise<SessionSearchWithinResult>
```

Source: [`packages/session-search/session-search/src/index.ts`](../../packages/session-search/session-search/src/index.ts)
<!-- END GENERATED cordis-surface -->
