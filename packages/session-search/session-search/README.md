---
description: "Define and consume standalone full-text search over session titles, user prompts, assistant responses, thinking, and tool activity with streamed highlighted matches."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-search

English | [中文](README.zh.md)

## Summary

Search across all sessions, selected workspaces, or one conversation over titles, user prompts, assistant responses, thinking, tool calls, and optional tool results. Callers receive ranked hits with bounded excerpts and exact UTF-16 highlight intervals, either streamed incrementally for type-as-you-go UIs or collected into one bounded result. Choose this package when implementing a search provider or calling `ctx.sessionSearch` from a controller or tool; mount a concrete backend beside it to execute queries.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Import the service contract and browser-safe types to consume `ctx.sessionSearch` or implement a concrete search backend.

### When to choose it

Choose this package when a feature needs ranked full-text recall with highlighted snippets across global, workspace, or single-session scopes without opening `SessionObservation` leases or coupling to `ctx.sessionPersistence`. This package is an abstract service definition; mounting it alone provides no search engine, so mount a concrete provider plugin to supply `ctx.sessionSearch`.

### Minimal configuration

This package declares an abstract `SessionSearchService` class and accepts no plugin configuration of its own; concrete backend plugins own index paths, field-indexing switches, and result limits. See the generated [configuration catalog](../../../docs/config-catalog.md) for its seam classification.

Consumers check `ctx.get('sessionSearch')?.capabilities()` before issuing queries, call `stream(query, { signal })` for incremental UI rendering, `search(query, { signal })` for unary collection, or `searchSession(query, { signal })` for within-session event matches.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

A `done` frame separates `hasMore` (additional matches) from `complete` (full history coverage). When coverage is incomplete, `progress.state` distinguishes ongoing indexing from settled gaps or failures. Only `indexing` calls for automatic retries. Providers may omit counts when they do not have a reliable total.

<details>
<summary>Implementation internals — click to expand</summary>

The package separates pure wire-safe vocabulary from the Cordis service class so browser and protocol layers can import `@deepseek-ai/dsh-session-search/types` with zero runtime dependencies. `SessionSearchService` registers under `ctx.sessionSearch` and implements `search()` as a thin collector over the abstract `stream()` generator, guaranteeing that unary and streaming callers observe identical ranking and terminal `done` semantics.

| Source | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `SessionSearchService`, `SessionSearchError`, and `SESSION_SEARCH_FIELDS` |
| [`src/types.ts`](src/types.ts) | Scope, field, query, stream-frame, capability, and highlight-span types |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Session Search subsystem reference](../../../docs/subsystems/session-search.md) — full type declarations and generated Cordis API.
- [Standalone session search architecture](../../../.agents/notes/implemented/architecture/2026-12-08-standalone-session-search-service.md) — service boundary and decoupled indexing rationale.
- [session-search group map](../README.md) — sibling packages in the family.

-----

<a id="model-experience"></a>
## Model Experience

None, as the abstract search service definition exposes query contracts to Host callers and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor modifies model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These boundaries apply to every consumer and provider of the service contract:

- **No built-in caller authorization** — `ctx.sessionSearch` is a trusted Host capability; API controllers and model tools must enforce principal access, workspace boundaries, and archive visibility via query filters and result checks.
- **Provider-owned field indexing** — a deployment may disable `thinking` or `tool-result` indexing in its backend configuration; callers inspect `capabilities().indexedFields` to discover active fields.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
