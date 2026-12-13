# Agent Note: First-conversation latency gate

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-first-request-performance-gate.zh.md)

## Problem

The first skill catalog lookup after DSH starts, which usually belongs to the first new conversation, composed the `official-plugins` entry of [plugin recommendations](../../../../packages/extensions/plugin-recommendations/README.md) from a full [Plugin Manager](../../../../packages/boot/plugin-manager/README.md) listing. A full listing synchronously reads every listed bundle's manifest and patches, and the locale files and icons of the bundle and of each of its rows; in a source installation it also reads every workspace package manifest, twice, to offer the on-demand bundles. A CPU profile of the first Web conversation in a source checkout with an empty home attributed 5.2 s of a 6.5 s listing to row display metadata and 0.8 s to the source-installation lookup. The listing blocks the Host event loop, so the first prompt reached the model seconds after later ones did. No benchmark measured the first conversation apart from later ones.

## Decision

The entry depends only on the seven official connectors' records. Plugin recommendations compose it from `listBundles({ names })` with the connectors' package names, which lists only those bundles, each equal to its record in the full listing, and reads no other bundle's files. The Client gateway requires a Remote call to pass the declared argument count, so Client callers pass `listBundles({})` for the full listing and in-process callers may omit the argument. The composed entry is kept until `plugin-manager/changed` discards it. Loading the skill body and the Plugins inventory read the full listing.

The [first-request benchmark](../../../../benchmarks/first-request/first-request.bench.ts) launches built dsh through the SDK with the shipped `sdk` profile, which mounts the skill tool, action cards, and plugin recommendations, in a private empty home. Its profile patch disables the DeepSeek provider and inserts a [compiled synthetic adapter](../../../../benchmarks/first-request/request-clock.ts) that answers each request with the wall-clock time the request arrived. After `start()` resolves, the worker runs four new conversations in sequence and records, for each, the time from submitting the prompt to the adapter receiving its first request. Both processes read `performance.timeOrigin + performance.now()` on the same machine.

The verdict is the median, over five fresh processes, of the first conversation's latency minus the median latency of the three later ones. The interval includes prompt routing over JSON-RPC, Session creation, the first skill catalog composition, and request preparation; it excludes Loader boot, provider serialization, and network. The difference isolates work that only the first conversation does; the [backend continuation gate](2026-09-06-backend-continuation-performance.md) owns the cost every request pays. The worker cannot measure the DSH child's CPU time, so the report declares a 0.15 storage-wait share. The measured work produces one string, so the case has no memory endpoint.

## Calibration evidence

Apple M5 Pro, 15 cores, macOS arm64, Node 26.5.0, load average 22–25 from other work on the shared machine. Excess in milliseconds; each run has five fresh processes:

| Build | Run | Samples | Median |
|---|---|---|---:|
| Entry composed from the connectors' records | 1 | 42.9, 32.8, 29.9, 65.9, −49.7 | 32.8 |
| Entry composed from the connectors' records | 2 | 51.0, −4.7, 44.6, 28.5, 12.6 | 28.5 |
| Full listing reintroduced in built plugin recommendations | 1 | 2,002, 3,884, 2,377, 2,388, 4,115 | 2,388 |
| Full listing reintroduced in built plugin recommendations | 2 | 774, 505, 609, 352, 442 | 505 |
| Entry composed from the connectors' records, hosted CI `node 24 / benchmarks 2/2` (Linux x64, 4 vCPU, Node 24.23.0) | 1 | 37.7, 27.3, 31.3, 36.8, 30.7 | 31.3 |

The full listing's cost varies with load and file-cache state, so the negative control's two medians differ by a factor of five. The 100 ms reference threshold is chosen, not measured: about three times the medians with the fix, and under half the lower negative-control median. The CI budget, `ciTimeBudget(100)`, is 250 ms. Every sample but the hosted-CI row comes from this reference machine under the load stated above.

## Alternatives considered

**Asynchronous `readBundles` with a cache keyed by manifest mtime.** A manifest's mtime does not change when a locale file, icon, patch, or row package changes, so a correct cache needs a stamp for every file it read or a watcher, and an asynchronous rewrite of the listing serves a consumer that needs none of that data.

**Composing the entry at idle after startup.** The full listing blocks the event loop for the same time at another moment, possibly while the user types or the first prompt arrives.

**Reading the profile manifest in plugin recommendations.** It would copy Plugin Manager's classification of availability, write access, and errors into another package.

**Budgeting the absolute first-conversation latency.** That value also moves with the cost every request pays, which another gate owns; the report prints both medians.

**Driving the Web composition in a browser.** It is the path users take and supplies the before-and-after evidence, but a required browser case needs its own CI calibration; the `sdk` profile reaches the same skill provider and Plugin Manager without a browser.

## Consequences

The first conversation reaches the model about as soon as later ones, and the gate fails when one-time work in the first conversation exceeds the budget. It compares conversations within one process, so a cost every conversation pays, Loader boot, MCP startup, the Web client, and homes with installed connectors or many profile bundles are outside it. The excess can be negative under load. Loading the skill body reads the full listing, which the plugin recommendations README lists as a known limitation.
