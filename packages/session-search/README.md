---
description: "The session-search package group: standalone full-text search across session titles, user prompts, assistant responses, thinking, and tool calls, with streamed highlighted matches."
kind: "package-group"
---

# session-search/ — standalone session full-text search

English | [中文](README.zh.md)

## Summary

The `session-search/` group provides standalone full-text search across sessions, workspaces, and individual conversations without coupling to persistence APIs or session observations. Callers stream ranked session hits or inspect within-session matches with exact highlight spans across titles, user prompts, assistant responses, thinking, and tool activity. Choose the abstract service definition to consume search from UI controllers or model tools, and pair it with a concrete indexing backend. Each package README owns its configuration and runtime guarantees.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Each package README describes its role in the session-search capability seam:

| Package | Role | ctx key |
|---|---|---|
| [`session-search/`](session-search/README.md) | Standalone session full-text search service contract, streamed frame types, and highlight span types | `ctx.sessionSearch` |
| [`session-search-sqlite/`](session-search-sqlite/README.md) | SQLite FTS5 trigram provider over Sessions read through the persistence service or a read-only attached SQLite store | `ctx.sessionSearch` |

<a id="related-documentation"></a>
## Related documentation

- [Session Search subsystem reference](../../docs/subsystems/session-search.md) — query scopes, field vocabulary, highlight spans, streaming frames, and service methods.
- [Standalone session search architecture](../../.agents/notes/implemented/architecture/2026-12-08-standalone-session-search-service.md) — why full-text search is decoupled from `ctx.sessionQuery`, `SessionObservation`, and persistence APIs.

<a id="dev-note"></a>
## Dev Note

None.
