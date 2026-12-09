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
- **Physical acceleration without logical coupling.** Concrete providers own their index lifecycle and may read a SQLite persistence database through a read-only `ATTACH DATABASE` connection over monotonic `event_no` cursors and `segment_paths` without exposing persistence types on `ctx.sessionSearch` or adding write-transaction latency to canonical event commits.

The [Session Search subsystem reference](../../../../docs/subsystems/session-search.md) owns the complete type definitions and generated Cordis API.

## Alternatives considered

- **Attach search methods to `Session` or `SessionDataService`.** Rejected because `Session` and `ReadonlySessionData` model single-session state and log replay; putting a cross-session inverted index on `SessionDataService` would force memory and JSONL data providers to stub or implement full-text indexing and leak search concerns into the agent loop's core data seam.
- **Keep evolving `SessionQueryEngine.searchSessions` and `searchEvents`.** Rejected because `SessionQueryEngine` is coupled to `ctx.sessions`, `ctx.sessionProjections`, `SessionObservationReader`, and `foldSurface()`, which pulls live-session cloning and projection machinery into search and prevents a zero-dependency search seam.
- **Import `dsh-workspace` inside `SessionSearchService` for archive and workspace filtering.** Rejected because headless, SDK, and custom compositions can mount session search without the Web workspace registry; accepting canonical `cwd` paths and `includeSessionIds` / `excludeSessionIds` keeps policy in the calling controller or tool.
- **Return HTML or sentinel-embedded strings instead of structured highlight spans.** Rejected because escaping and sentinel collision handling would repeat in every consumer; validated `[start, end)` UTF-16 code-unit spans render safely as React elements or terminal ANSI sequences without HTML injection risk.

## Consequences

- A consumer depends on a small, dedicated `ctx.sessionSearch` contract and checks `capabilities().enabled` in $O(1)$ without listing sessions first.
- Browser and wire packages can import `@deepseek-ai/dsh-session-search/types` with zero runtime dependencies.
- Existing `ctx.sessionQuery` methods are unchanged.
