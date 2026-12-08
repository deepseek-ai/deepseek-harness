# Agent Note: Standalone session full-text search service

Status: implemented

English | [中文](2026-12-08-standalone-session-search-service.zh.md)

## Problem

Full-text search previously lived as two abstract methods (`searchSessions`, `searchEvents`) on `ctx.sessionQuery` in `@deepseek-ai/dsh-session-query`, implemented by `@deepseek-ai/dsh-session-query-sqlite`. That coupling created four structural problems:

- **Coupling to `SessionObservation` and whole-corpus polling.** Every search reconciled by calling `sessionPersistence.list()` twice, opening cold logs in full, cloning live `Session` event arrays, folding the complete message surface, and hashing serialized histories. Concurrent subagent writes destabilized the double-listing check, and disabled deployments still paid full session-listing cost before discovering search was off.
- **Mismatched semantic scope.** The shared extractor indexed synthetic `user/message` context injections and `todo/write` payloads, double-indexed tool calls across `assistant/message` and `tool/call`, omitted `session/title` events, and discarded `reasoning` blocks without configuration.
- **Stripped highlight positions and non-streaming responses.** The backend stripped FTS5 highlight markers into plain text and returned a single page, preventing real-time progressive rendering and match highlighting in the Web sidebar.
- **Layering confusion with `Session` and `SessionData`.** `Session` and `ReadonlySessionData` represent one conversation's event log and per-session state folds, whereas full-text search is a cross-corpus inverted index spanning global, workspace, and single-session scopes plus archive and origin filters.

## Decision

Introduce a standalone capability seam in [`packages/session-search/session-search`](../../../../packages/session-search/session-search/README.md) (`@deepseek-ai/dsh-session-search`) providing `ctx.sessionSearch` (`SessionSearchService`), completely independent of `ctx.sessionQuery`, `SessionObservation`, `SessionDataService`, and `SessionPersistence`.

### Service placement and dependency direction

`@deepseek-ai/dsh-session-search` sits at the peer service tier depending only on `@deepseek-ai/cordis`, `@deepseek-ai/dsh-error`, and the pure value definitions in `@deepseek-ai/dsh-session` (`SessionId`, `SessionSeq`, `OptionalSessionSeq`, `SessionOrigin`). It imports neither `dsh-session-data`, `dsh-session-store`, `dsh-session-persistence`, `dsh-session-query`, nor `dsh-workspace`.

- **Explicit semantic fields.** `SessionSearchField` enumerates `title`, `prompt`, `response`, `thinking`, `tool-call`, and `tool-result`, where `prompt` is text the user sent. Synthetic user-context injections, request headers, raw stream chunks, and structural markers are excluded. Deployments configure whether `thinking` and `tool-result` are indexed, and providers report the indexed fields through `capabilities()`.
- **Global, workspace, and single-session scopes with caller-supplied archive sets.** `SessionSearchQuery` supports `global` and `workspace` (`paths`) scopes alongside `includeSessionIds`, `excludeSessionIds`, and `origins`. Because user-level session archival lives in `dsh-workspace` rather than session storage, passing ID sets keeps `ctx.sessionSearch` decoupled from workspace storage while supporting non-archived, archived-only, and all-sessions views. `searchSession()` covers single-session event retrieval.
- **Streamed hits and UTF-16 highlight intervals.** `stream(query, options)` yields ranked `matches` batches followed by a terminal `done` frame, and `search(query, options)` collects that stream for unary callers. Every `SessionSearchMatch` carries a bounded `snippet` and normalized `[start, end)` UTF-16 code-unit `highlights` ready for direct UI slicing.
- **Physical acceleration without logical coupling.** Concrete providers own their index lifecycle and read Sessions only through `ctx.sessionPersistence` read handles, its flush notifications, and live Session events, so one provider serves every persistence backend. They expose no persistence types on `ctx.sessionSearch` and add no write-transaction latency to canonical event commits. If cross-process freshness matters more than the listing interval allows, a store-level change signal on the persistence service is the extension point; a provider does not read a backend's private tables.
- **Bounded query latency over a complete index.** A provider builds its index newest first, in slices, and a query waits at most `queryWaitMs` for the next slice before it answers from the part already indexed. The stream reports `complete: false` on its `done` frame, and the caller asks again. No deployment blocks a first search on indexing a whole Session store.
- **Folded substring matching.** The SQLite provider matches any substring of text folded per code point through NFKC and full case folding. Trigram postings select candidates for terms of three or more code points, CJK bigram postings select them for one- and two-character CJK terms, and every candidate is verified against its stored text, so word fragments, numbers, identifiers, CJK text, and emoji match without a language list. Accents stay significant.

The [Session Search subsystem reference](../../../../docs/subsystems/session-search.md) owns the complete type definitions and generated Cordis API.

## Alternatives considered

- **Attach search methods to `Session` or `SessionDataService`.** Rejected because `Session` and `ReadonlySessionData` model single-session state and log replay; putting a cross-session inverted index on `SessionDataService` would force memory and JSONL data providers to stub or implement full-text indexing and leak search concerns into the agent loop's core data seam.
- **Keep evolving `SessionQueryEngine.searchSessions` and `searchEvents`.** Rejected because `SessionQueryEngine` is coupled to `ctx.sessions`, `ctx.sessionProjections`, `SessionObservationReader`, and `foldSurface()`, which pulls live-session cloning and projection machinery into search and prevents a zero-dependency search seam.
- **Import `dsh-workspace` inside `SessionSearchService` for archive and workspace filtering.** Rejected because headless, SDK, and custom compositions can mount session search without the Web workspace registry; accepting canonical `cwd` paths and `includeSessionIds` / `excludeSessionIds` keeps policy in the calling controller or tool.
- **Index everything before answering the first query.** Rejected because the first search of a large JSONL history would hold for minutes: a whole-corpus build measured 20 s for 1,000 Sessions and 178–286 s for 3,300. Serving the indexed part keeps the first answer in the configured wait.
- **`unicode61` tokens with CJK characters split apart.** Rejected because a query could match only whole tokens or a typed prefix: `edle-1973` missed `rare-needle-19739`, `STRASSE` missed `Straße`, and emoji and punctuation queries matched nothing.
- **Read a SQLite Session store directly through a read-only `ATTACH DATABASE`.** Rejected because the provider would depend on private tables, a view, payload codecs, and row order of `dsh-session-persistence-sqlite`, which that backend can change without notice, and no shipped composition selected it. Measured on 1,000 Sessions (179,000 events, a 405 MB store), both sources built the index in about the same time because index writes dominate, reading through persistence returned the first result sooner, and the attached source only saw writes from another process about 5 s sooner while search was in use.
- **A background worker over a folded-text sidecar, as PR #2451 proposed.** Rejected for this provider: the same recall comes from trigram postings with in-process verification, while a worker, a schema change to SQLite persistence, and per-revision projection metadata add lifecycle and migration cost.
- **Return HTML or sentinel-embedded strings instead of structured highlight spans.** Rejected because escaping and sentinel collision handling would repeat in every consumer; validated `[start, end)` UTF-16 code-unit spans render safely as React elements or terminal ANSI sequences without HTML injection risk.

## Consequences

- Consumers (`dsh-api-session-controller`, model search tools) depend on a small, dedicated `ctx.sessionSearch` contract and check `capabilities().enabled` in $O(1)$ without listing sessions first.
- Browser and wire packages can import `@deepseek-ai/dsh-session-search/types` with zero runtime dependencies.
- The Session controller's `session.search` and the experimental `session_search` and `session_event_search` tools call `ctx.sessionSearch`. Shipped compositions mount [`dsh-session-search-sqlite`](../../../../packages/session-search/session-search-sqlite/README.md) reading Sessions through `ctx.sessionPersistence`, so search works with the default JSONL storage.
- The `searchSessions` and `searchEvents` methods of `ctx.sessionQuery` remain for direct callers; no shipped consumer uses them.
- The sidebar reads `session.searchStream`, which forwards each provider batch as it arrives, so the first hits render before the bounded result completes. The controller maps the sidebar's archived filter to `excludeSessionIds` or `includeSessionIds`; the sidebar searches every Workspace.
