# Agent Note: Trim unused SessionQuery convenience methods

Status: proposed

English | [中文](2026-09-19-trim-session-query-convenience-api.zh.md)

## Problem

The [Session Markdown exporter](../../../../packages/session-query/session-log-export/src/index.ts) needs `readSession` and its `SessionLogSnapshot` result. Three other methods on [`SessionQueryEngine`](../../../../packages/session-query/session-query/src/index.ts) have no identified independent first-party caller. `readTitle` delegates to `readTitleSnapshot`, the [query tool](../../../../packages/experimental/tool-session-query/src/workspace-access.ts) uses the plural `readTitleSnapshots`, and `listEvents` has no known product caller. Generated discovery entries expose methods to plugins without executing them.

These public entry points require separate wrappers, copies and tests. Installed plugins may still use them.

## Proposal

Remove `readTitle`, `readTitleSnapshot`, `listEvents` and their exclusive helper [`eventRecords`](../../../../packages/session-query/session-query/src/tracing.ts). Update the affected documentation and generated inventories. Keep `readSession`, its replay validation, `SessionLogSnapshot` and the associated type checks.

Retain `filterEvents` and `_filterEvents`, together with their semantic extraction and filtering helpers. Retain `observeSession`, `readTitleSnapshots`, `readSurface`, `readEvent`, listing, search, and tracing. Preserve shared corpus resolution and its existing ownership and failure behavior.

The [historical unified-query decision](../../archived/architecture/2026-07-23-unified-session-query-service.md) explains the retained single-service topology. This proposal removes selected convenience operations, not that topology. No active note is fully superseded; keep archived records frozen and link this narrower decision from affected current documentation.

## Alternatives considered

**Keep all three methods for external callers.** This avoids plugin migration at the cost of maintaining separate single-title and event-list APIs alongside the batch and trace APIs.

**Remove `filterEvents` too.** Rejected because its provider-independent literal substring scan differs from FTS token matching. The [SQLite query documentation](../../../../packages/session-query/session-query-sqlite/README.md) explicitly recommends this operation; removing it would withdraw a distinct query capability.

## Acceptance criteria

- Remove only the three named methods and their exclusive helper. Verify Markdown export and literal substring queries still work.
- Preserve live-source precedence, corruption refusal, cancellation, detached results, cold reads and batch-title behavior. Move relevant assertions to retained operations.
- Run focused query, SQLite-query, tool-query, and affected context-reference tests, relevant keyless query recordings, catalog generation, typecheck, lint, and doc-sync. Released Session generations remain unchanged.

## Risks

A plugin relying on a single-title or event-list operation would need to migrate. Reconsider each removal separately if a consumer needs its specific ownership or failure behavior.
