---
kind: upgrade-guide
description: "Session content search, in the sidebar and in the experimental model search tools, moved to the ctx.sessionSearch provider; the model search tools changed their parameters."
---

# Session content search moved to the session search provider

English | [中文](guide.zh.md)

## Change

Before this release, sidebar content search and the `session_search` and `session_event_search` tools of the optional `@deepseek-ai/dsh-experimental-session-search` bundle used the full-text index of `ctx.sessionQuery`. That index stayed closed until a profile set `openAt` on the `session-query-sqlite` row, and the optional bundle mounted its own in-memory copy.

Now both search through `ctx.sessionSearch`, which the base and Web bundles provide with the `session-search-sqlite` row. It reads Sessions through the profile's Session persistence, including the default JSONL storage, and selects a file under `<DSH home>/cache/session-search/` for that store and its indexing settings. A query matches any substring after case folding, so word fragments, numbers, and CJK text match. The `openAt` setting of `session-query-sqlite` no longer affects search.

The two model search tools changed their parameters: `availability`, `event_types`, `event_surfaces`, and `surfaces` were removed, and an optional `fields` list selects titles, user prompts, responses, thinking, tool calls, or tool results.

## Migration

1. Remove any `openAt` override you added to the `session-query-sqlite` row only to enable content search; it no longer affects search.
2. Remove the dropped parameters from prompts, skills, or scripts that call `session_search` or `session_event_search`, and pass `fields` to narrow a search.
3. Confirm the migration by searching for a word from an earlier reply in the sidebar: the result shows an excerpt that contains the word.
