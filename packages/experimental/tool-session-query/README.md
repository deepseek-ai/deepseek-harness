---
description: "Workspace-authorized model-facing session history tools for agent developers and maintainers choosing, configuring, or debugging prior-session search, tracing, and event reads."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-session-query

English | [中文](README.zh.md)

## Summary

Use the experimental `dsh-tool-session-query` tools to let a model search earlier sessions, inspect event matches, trace session or event relationships, and read exact event data. Its five read-only tools return cursor-free text and authorize cross-session access only when the target session's `cwd` exactly matches the caller's; callers without a `cwd` can inspect only themselves. Search excludes the caller session and asks the model to narrow its query when the deployment result cap is reached. The package is opt-in, and enabling it adds fixed guidance plus five tool schemas to every model request.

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

Mount this package when the agent should be able to search its own prior sessions and inspect their relationships and events. The two search tools call `ctx.sessionSearch` (backed by [`dsh-session-search-sqlite`](../../session-search/session-search-sqlite/README.md)); the three trace and read tools call `ctx.sessionQuery`. Mount `ctx.sessionQuery`, and `ctx.sessionSearch` where search should work, then let the model call the tools.

### When to choose it

Choose it when a deployment wants model-driven retrieval of prior work — for example a coding agent that searches what it did in earlier sessions before starting a task. Avoid it when only programmatic retrieval is needed: `ctx.sessionSearch` and `ctx.sessionQuery` serve code callers without the model-facing schema, prompt, and authorization layer. When no search index is mounted or it is unavailable, the search tools fail with `SESSION_SEARCH_DISABLED` and the trace and read tools keep working.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `maxSearchResults` | `100` | Maximum authorized hits returned by one search call |
| `searchTimeoutMs` | `30000` | Cooperative deadline attached to both full-text search tools |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-session-query) is the exhaustive source for every accepted field and its JSDoc.

### What the model can do

| Tool | What the model gets |
|---|---|
| `session_search` | Sessions whose title, user prompts, assistant responses, thinking, or tool calls match the query, ranked, with title, matched field, and excerpt; always omits the caller session |
| `session_event_search` | Title and event matches inside one authorized session; for the current session it stops before the step that invoked it |
| `session_trace` | The authorized ancestor chain and descendant tree of one session; unauthorized boundaries appear as markers without hidden ids |
| `session_event_trace` | One event's positional replacements and cited source-event relationships |
| `session_event_read` | One full unabridged event as JSON, plus optional neighboring event summaries |

Workspace authority is conservative: cross-session access requires exact `cwd` equality between target and caller session, and a caller without `cwd` can inspect only itself. Requested parent ids are deduplicated and authority-checked before search; missing and cross-workspace guesses behave identically. Search runs scoped to the caller's workspace, and each hit is checked against current header metadata before rendering; a hit that metadata no longer places in the workspace is omitted. The cross-session tool uses the indexed title; it does not reopen the matching logs to display their titles. An optional `fields` list narrows the searched fields; fields the deployment does not index are skipped, and a request for only unindexed fields fails with the list of indexed fields. Every term must appear in the matched text, ignoring case, and quoted words match as one phrase. If some history is not searchable, the tools report partial coverage. Retrying can find more history during indexing; archived history can require restoration. Search results are cursor-free: a capped result asks the model to narrow its query, and never exposes offsets, page sizes, or a model-controlled limit. Timestamps at the tool boundary are timezone-qualified ISO 8601 and become inclusive whole-millisecond filters, rounded inward.

### Failures and recovery

Every trusted search- or query-service call crosses one error sanitizer: caller cancellation is preserved exactly, corpus and provider diagnostics go to the internal log, known `SESSION_SEARCH_*` failures become fixed model-safe messages, and unsafe or unprintable failures fall back to the fixed `SESSION_QUERY_TOOL_FAILED` code and message. Local argument-validation and authorization errors keep their precise tool-owned messages (`SESSION_QUERY_TOOL_UNAUTHORIZED` for a target outside the caller workspace). The package performs no byte or character truncation and does not import a spill backend; deployments that need bounded inline output mount `@deepseek-ai/dsh-spill-policy`, which can replace oversized rendered text while retaining the complete result.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the tools and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The consumer is built on one separation and three commitments:

- **Narrow read-only tools.** Five tools with flat snake-case schemas, each teaching one follow-up step; no cursor, offset, page-size, or model-controlled limit ever reaches the model.
- **Authority derived from the caller, never the model.** Caller identity comes from `ToolExecution.exec.agent`; workspace is exact-string `cwd` equality, re-checked against the header observed with each result.
- **One model-boundary sanitizer.** Every trusted `ctx.sessionSearch` and `ctx.sessionQuery` call goes through the service boundary, which preserves cancellation and contains diagnostic and classification failures.
- **No second truncation format.** Results stay complete; the generic spill policy owns bounded inline output.

The design history lives in the [model-facing session query tools note](../../../.agents/notes/archived/feature/2026-07-24-model-facing-session-query-tools.md) and the [session-search-not-shipped-default note](../../../.agents/notes/archived/feature/2026-08-02-session-search-not-shipped-default.md).

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: config, prompt section, five tool registrations |
| [`src/input.ts`](src/input.ts) | Model schemas, argument normalization, filter construction |
| [`src/workspace-access.ts`](src/workspace-access.ts) | Caller identity, workspace authorization, title access, lineage projection |
| [`src/service-boundary.ts`](src/service-boundary.ts) | Trusted calls and model-safe error translation |
| [`src/operations.ts`](src/operations.ts) | The five operation workflows |
| [`src/presentation.ts`](src/presentation.ts) | Text result rendering and tool-call cards |

### Operation flow

Each executor derives the caller, normalizes the model's arguments into service filters, authorizes the target (or the requested parent ids) against the caller workspace, and collects results through the service boundary. Both search tools issue one bounded `ctx.sessionSearch` request whose limit is the smaller of `maxSearchResults` and the provider's `maxLimit`. All five tools are read-only and opt into parallel execution with sibling tool calls. Lineage output replaces unauthorized ancestor and descendant boundaries with markers containing no hidden session id.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the tool surface to the underlying service, the schema catalog, and the design evidence.

- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-session-query) — the five tool schemas as the model sees them.
- [dsh-session-search](../../session-search/session-search/README.md) — the search service behind the two search tools.
- [dsh-session-search-sqlite](../../session-search/session-search-sqlite/README.md) — the SQLite index that answers them.
- [dsh-session-query](../../session-query/session-query/README.md) — the service behind the trace and read tools.
- [Session Query subsystem reference](../../../docs/subsystems/session-query.md) — the type-level contract under the tools.
- [Model-facing session query tools](../../../.agents/notes/archived/feature/2026-07-24-model-facing-session-query-tools.md) — workspace authority, cursor-free results, and spill decisions.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

The model receives one fixed prior-history guidance section.

##### Prior-history guidance

```markdown
Use session_search to find relevant work from prior sessions, or session_event_search to search earlier events in one session. Search results are cursor-free and workspace-scoped. Follow a useful hit with session_trace, session_event_trace, or session_event_read when you need lineage, relationships, or exact data.
```

#### Token effect

One fixed concise section is present on each request while the plugin is mounted.

#### KV Cache effect

Prefix-stable while the plugin and guidance text are unchanged.

### Tool schemas

#### What the model sees

The model sees the generated [`session_search`, `session_event_search`, `session_trace`, `session_event_trace`, and `session_event_read` schemas](../../../docs/tool-catalog.md#deepseek-aidsh-tool-session-query). Search filters, including the `fields` list, add fixed schema tokens, while cursors, workspace paths, output pagination, and model-controlled result limits remain absent.

#### Token effect

Five fixed read-only schemas are sent on each request while visible.

#### KV Cache effect

Prefix-stable while tool visibility and definitions are unchanged.

### Tool results

#### What the model sees

Each successful call emits one plain-text block. Search results include titles, the matched field, and representative excerpts; traces include all authorized relationships; event reads include unabridged target JSON. The generic spill policy may replace oversized inline text with its preview, opaque locator, and retrieval hint.

#### Token effect

Results are data-dependent and remain in logged tool history until compaction; `maxSearchResults` bounds search-hit count.

#### KV Cache effect

Append-only result text follows the reusable request prefix and does not invalidate earlier cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this package is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Search caps without continuation** — search returns at most the deployment cap and asks the model to narrow its query when more matches exist; there is no continuation token.
- **Conservative workspace identity** — workspace identity is exact-string `cwd` equality, so symlink-equivalent paths do not share authority.
- **Inline payloads without the spill policy** — custom compositions without the generic spill policy accept complete trace and event payloads inline.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open design questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

#### Future: broader workspace semantics

Exact-string `cwd` equality is deliberately conservative; symlink-aware or canonical-path workspace identity would change which sessions share authority and is undecided.

</details>
