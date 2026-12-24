---
kind: upgrade-guide
description: "The unary session/search Remote endpoint was removed; Clients and access roles use the streamed session/searchStream endpoint instead."
---

# `session/searchStream` replaces the `session/search` Remote endpoint

English | [中文](guide.zh.md)

## Change

Before this release, the Session controller exposed the unary Remote endpoint `session/search`, reached as `ctx.remote.session.search({ query })`, which answered one bounded page of content hits. That endpoint is removed. The streamed endpoint `session/searchStream` is the only Session content search over the Remote connection: it sends `matches` batches as the index ranks them, followed by one `done` frame that carries `hasMore`, `available`, and `complete`.

This affects Client plugins and scripts that call `session/search` over the Web connection, and remote-access roles that list the `session/search` action. A call to the removed endpoint fails, and a role that lists only `session/search` no longer grants search.

## Migration

1. Replace each `ctx.remote.session.search({ query })` call with iteration over `ctx.remote.session.searchStream({ query, archived: 'include' }, signal)`. Collect `items` from every `matches` frame and read `hasMore`, `available`, and `complete` from the final `done` frame. `archived: 'include'` keeps the archived Sessions the removed endpoint returned; omit it to leave them out.
2. In every remote-access role that lists `session/search`, list `session/searchStream` instead, in both the `global` role that admits the call and the `session` role that admits each hit.
3. Confirm the migration by running a search as a non-owner holding the updated roles: the stream ends with a `done` frame and returns hits only from the Sessions those roles admit.
