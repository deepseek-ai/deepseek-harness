---
description: "Search Session history by folded substrings over titles, user prompts, assistant responses, thinking, tool calls, and optionally tool results, reading Sessions from any persistence backend through the persistence service."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-search-sqlite

English | [中文](README.zh.md)

## Summary

Search Sessions by title, user prompt, assistant response, thinking, and tool call, optionally including tool results, across all Sessions, chosen Workspaces, or one Session. A query matches any substring after case and compatibility folding, so word fragments, numbers, versions, paths, identifiers, CJK text, and emoji all match. Results arrive ranked, in batches, with highlighted excerpts. The index lives in its own disposable SQLite database. It reads Sessions through `ctx.sessionPersistence`, so it works with every persistence backend, including the default JSONL storage and SQLite.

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

Mount the provider beside a Session persistence service. It reads stored Sessions through `ctx.sessionPersistence`, and the live Sessions of this process as they append events. Set `indexPath` only to override the default cache.

Without a persistence service, `capabilities().enabled` is `false` and queries fail with `SESSION_SEARCH_SOURCE_UNAVAILABLE`.

### Minimal configuration

```yaml
- name: '@deepseek-ai/dsh-session-search-sqlite'
```

| Field | Default | Meaning |
|---|---|---|
| `indexPath` | cache of the store | Fixed index file, or `:memory:` |
| `indexThinking` | `true` | Index assistant reasoning so `thinking` is searchable |
| `indexToolResults` | `false` | Index tool result text so `tool-result` is searchable |
| `maxToolCallBytes` / `maxToolResultBytes` | `1048576` / `4096` | UTF-8 bytes kept of each call's tool-call arguments or each tool result's text; `0` keeps all |
| `maxMessageBytes` | `1048576` | UTF-8 bytes kept per prompt, response, or reasoning text; `0` keeps all |
| `defaultFields` | title, prompt, response, thinking, tool-call | Fields searched when a query names none |
| `weights` | title 4, prompt 3, response 2, toolCall 1.5, thinking 1, toolResult 0.5 | Relative weight of a match in each field |
| `defaultLimit` / `maxLimit` | `20` / `100` | Hits per query |
| `refreshIntervalMs` | `86400000` | Minimum milliseconds between fallback full-store reconciliations triggered by queries after startup |
| `activeSearchRefreshMs` | `5000` | Shorter minimum milliseconds between stoppable background reconciliations while search is actively used (`0` disables) |
| `buildSessions` | `2` | Sessions one build slice reads before yielding to queries and the background cooldown |
| `buildSliceMs` | `50` | Milliseconds of indexing after which one build slice stops, after at least one event; a longer Session continues in the next slices |
| `queryWaitMs` | `250` | Milliseconds a query waits for indexing before it answers from the part already indexed |
| `backgroundPauseMs` | `5` | Minimum pause in milliseconds between background indexing slices |
| `warmupCooldownMultiplier` / `maxWarmupPauseMs` | `3` / `2000` | Rest-to-work multiplier and upper bound on warmup slice pauses capping CPU duty cycle |
| `warmupDelayMs` | `5000` | Milliseconds after startup before warmup indexing begins |
| `warmup` | `true` | Index in the background after startup instead of waiting for the first query |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-session-search-sqlite) lists every field, including the excerpt length and candidate bounds. By default, the file is under `<DSH home>/cache/session-search/`. Its name depends on the persistence store, text extraction settings, and folding version. A persistence provider without a stable store key uses a private in-memory index. An explicit file can be shared only by compatible providers; close them before changing its settings.

### Write queries

- Whitespace separates terms, and every term must occur in the same text, in any order.
- A quoted span is one term that may contain spaces; an unclosed quote runs to the end of the query.
- A term matches anywhere inside a word: `edle-1973` finds `rare-needle-19739`, `0.2.3` finds `v0.2.3-alpha.4`, and `好世界` finds `你好世界`.
- Case and compatibility forms fold: `STRASSE` finds `Straße`, `api` finds `ＡＰＩ`, and `σίσυφος` finds `ΣΊΣΥΦΟΣ`.
- Accents stay significant: `cafe` does not find `café`, and `istanbul` does not find `İstanbul`.
- Whitespace runs compare as one space, but other punctuation is literal: `prerelease` does not find `pre-release`.

Disk indexes stay on the local machine. Changing a default cache key does not erase the previous file. Each file holds a searchable copy of Session text. Long texts use Zstandard compression. To remove the copies and postings, stop all providers using those files and delete the files. The next search rebuilds the active index.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The provider counts known Sessions and outstanding revisions as it builds. A failed revision stays out of subsequent background batches until its revision changes. A targeted Session read can retry it directly. Continuations do not trigger the shorter active-search discovery interval.

<details>
<summary>Implementation internals — click to expand</summary>

**Documents.** Each searchable field of an event is one row in `docs`, holding the event's owner, sequence, time, field, and stored text: NFC text with whitespace runs collapsed, and a Zstandard frame from 2 KB of UTF-8. `prompt` holds `user/message` text whose source kind is `user`; context the harness injects as user messages, request headers, and stream chunks are not indexed. Titles are docs without postings; `titles` points each Session at its latest one. `sessions` holds header facts, and `paths` lists the owners whose docs belong to each Session up to an exclusive sequence, so forks share inherited docs and never see the parent's later events.

**Folding and postings.** Matching compares folded text: every code point is mapped independently through NFKC and full case folding, so a substring of a text folds to a substring of the folded text, and excerpts map folded matches back to stored offsets. `docs_fts` holds trigram postings of the folded text (`detail=none`, contentless); `cjk_fts` holds each pair of adjacent Han, kana, or Hangul characters and the last character of each run.

**SQL and scan costs.** Fixed statements and query templates live under `resources/sql/`. The provider caches fixed statements per connection, binds request values, and fills only the selected posting table and generated filter clauses. A listing still checks every Session revision but sorts only changed logs. Each update checks up to `buildSessions` notified ids in addition to the queued build slice. A posting search orders its candidates once per page and verifies them in batches. A common term can still require reading many postings, and a changed log can require decoding its entire prefix.

**Queries.** Terms of three or more code points select candidates by ANDing up to 24 of their trigrams; a query made only of one- or two-character CJK terms uses `cjk_fts`; other short queries scan stored text newest first in windows of `candidateWindow`. Every candidate is verified, and its occurrences counted, on the folded form of its stored text, which is the native lowercase when every code point folds like its lowercase. A verified match scores highest when its terms appear together in query order, separated by at most three non-word characters, by the share of the query that run covers; then when every term stands as a whole word, each term judged at its own best occurrence; then when every term falls within a short stretch. More occurrences raise the score slowly, and longer text lowers it, half as much for a complete phrase; the result is multiplied by the field weight. Run and stretch analysis uses the first 64 occurrences of each term; each batch represents a Session by its best match verified so far, with ties going to the later match. An excerpt starts up to a quarter of its length before the longest run of adjacent terms, or before the shortest stretch holding every term, so an earlier stray occurrence does not displace it. Later windows do not replace an excerpt already sent. Cross-Session searches rank the newest `candidateLimit` candidates together; while no more Sessions than the result limit matched, they verify older candidates as well, up to `candidateDepth` texts in all. `hasMore` reports that another matching Session was found beyond the limit. Each `matches` batch lists its Sessions best first. A short-query scan sends the new Sessions of each window as one batch, so a later batch can hold a Session that ranks above one sent earlier; `search()` keeps the arrival order.

**Build order.** The build indexes the newest Sessions first and continues in paced slices, one slice per update. A slice reads at most `buildSessions` Sessions and stops indexing their stored events once it has spent `buildSliceMs` milliseconds on them, checking the time after each event and indexing at least one. A longer Session keeps the log it read, continues in the next slice before any older Session, and counts as not indexed until its last event is. A single-Session query, or a live Session whose earlier events the index lacks, indexes the rest at once in transactions of about `buildSliceMs` each and yields to other work between them. Because the bound is time, a Session of many events without searchable text, such as turn, step, and usage events, still takes few slices. On one machine, a 4,920-event Session with 27 KB replies held the event loop for at most 60 ms per slice, against 0.66 s when it was indexed in one transaction. Decoding a log and indexing its first slice run in separate event-loop turns. Startup warmup waits `warmupDelayMs` before its first slice and pauses between slices for at least `backgroundPauseMs` and `warmupCooldownMultiplier` times the slice duration (up to `maxWarmupPauseMs`), keeping cold builds to a small fraction of one CPU core. A query indexes one slice immediately, waits at most `queryWaitMs`, then answers from the part of the index it holds and reports `complete: false` on its `done` frame while background slices continue with `backgroundPauseMs` pauses. A single-Session query first indexes the events of the Session it names that the index lacks, including events stored after the index last read that Session. It reports `complete: false` only while some of that Session's events cannot be indexed yet, such as live events persistence has not written. Aborting a query's `signal` rejects it with `SESSION_SEARCH_ABORTED`, also while it waits for indexing; the indexing continues for other queries, and closing waits for it.

**Synchronization.** The initial open reconciles stored Sessions once; in-process creations (including seeded forks and chat imports), appended events, disposals, and direct persistence writes, migrations, or removals synchronize through `session/created`, `session/event`, `session/disposed`, and `session-persistence/flush` using point `stat` checks and incremental appends. Full-store listings never run on idle timers: while search is actively used, a query after `activeSearchRefreshMs` starts a stoppable background `list({ signal })` (reporting `complete: false` while in flight so streaming callers automatically re-query once any out-of-band external changes are indexed, and aborting immediately on close); `refreshIntervalMs` bounds the fallback interval otherwise. Point reads and notifications that arrive while a listing runs take precedence over its older snapshot, so the listing neither forgets a Session read meanwhile nor queues one removed meanwhile. A changed Session reuses its durable prefix only when the header, inherited cut, and fingerprint of searchable events still match; the provider indexes the suffix and replaces unconfirmed live events with durable history. A fork shares a verified parent prefix, or indexes its inherited events itself. Removing a parent preserves the history its forks still use. Read failures and live gaps leave the index incomplete even while the builder is idle. A failed index transaction can be retried without changing the Session.

Live events in this process are buffered until a query, and blank creations touch no storage until their first event arrives. A gap or a buffer of more than `maxLiveBufferEvents` searchable events falls back to persistence. Disposing a Session drops its buffer and queues a point `stat` reconciliation on the next update. When instances share an index, the instance and process id identify live events that another process has not persisted yet.

**File size.** The index file uses incremental auto-vacuum. After a checkpoint, SQLite truncates the WAL to 4 MiB, and an automatic checkpoint runs every 256 pages (4 MiB), so the WAL stays near that size outside one large transaction. When an update has nothing left to write and free pages reach both 256 pages and one twentieth of the file, as after deleted or vanished Sessions, the provider returns 256 free pages to the file system, about 16 ms of work on Apple Silicon, and schedules another paced slice while enough remain. A batch of deletions therefore shrinks the file in short passes without rewriting it, and a smaller free list stays for reuse.

| Source file | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, configuration, lifecycle, and streamed queries |
| [`src/database.ts`](src/database.ts) | Index ownership checks and schema |
| [`src/writer.ts`](src/writer.ts) | Sessions, paths, docs, postings, and titles |
| [`src/source-persistence.ts`](src/source-persistence.ts) | Listing, read handles, and live events |
| [`src/searcher.ts`](src/searcher.ts) | Candidates, verification, ranking, and excerpts |
| [`src/match.ts`](src/match.ts) | Query terms, trigram expressions, scores, and excerpts |
| [`src/text.ts`](src/text.ts) | Folding, stored-text encoding, and CJK grams |
| [`src/query-plan.ts`](src/query-plan.ts) | Request validation and Session filters |
| [`src/extract.ts`](src/extract.ts) | Field extraction from event payloads |

Measured on one machine with the index current. A JSONL root of 3,315 Session logs (2.8 GB compressed) builds a 666 MB index in 178 s, with a peak of 1.96 GB of memory while reading its largest log. Rare terms and CJK words return in 2–20 ms, common words in 25–60 ms, and two common terms together in about 110 ms.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Session Search subsystem reference](../../../docs/subsystems/session-search.md) — request and result types.
- [Standalone session search architecture](../../../.agents/notes/implemented/architecture/2026-12-08-standalone-session-search-service.md) — why search keeps its own index.
- [JSONL Session persistence](../../session/session-persistence-jsonl/README.md) and [SQLite Session persistence](../../session/session-persistence-sqlite/README.md) — two persistence backends the provider reads through the service.

-----

<a id="model-experience"></a>
## Model Experience

None, as the provider answers Host callers and registers nothing model-facing.

#### KV Cache effect

None; indexing and queries do not change model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits apply to the current provider:

- **Partial results during a build** — a query answers from the part of the index built so far and reports `complete: false`; a caller that needs every stored Session asks again until it reports `true`.
- **Index shared across hosts** — a process that indexed live events is checked by process id on the local host. Processes on different hosts or in different PID namespaces that share one index file may drop each other's live events before persistence writes them, until the next read of the Session; events a crashed process never persisted stay while another process reuses its id.
- **Memory while reading** — the provider reads each changed Session whole and keeps a Session it indexes in slices until its last slice, so building holds the largest Session in memory for that time.
- **Freshness across processes** — Sessions written by another process appear in cross-Session queries after the next listing: about `activeSearchRefreshMs` after a query while search is actively used, otherwise at most `refreshIntervalMs` after a query asks.
- **Revisions across restarts** — the index skips a stored Session whose revision equals the one it indexed. JSONL revisions come from file metadata, so a replaced file is read again. SQLite revisions are the head Segment and event count, so after the database file is replaced, for example from a backup, a Session that returns to an indexed event count with different events keeps its old text until its next change.
- **Candidate bound** — a term found in more than `candidateLimit` texts ranks only the newest of them, and a search stops verifying after `candidateDepth` texts; short non-CJK queries scan at most the newest `candidateDepth` texts. A match older than the bound is not found, and `hasMore` does not report it.
- **Accents and context** — accents are not folded away, and the Turkish dotted capital `İ` folds to `i` with a combining dot.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
