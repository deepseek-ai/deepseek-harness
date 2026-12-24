---
kind: upgrade-guide
description: "api-session/removed now means that a Session is gone for clients; a released Session that storage holds is re-listed with api-session/added."
---

# api-session/removed now announces only Sessions that are gone

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-api-session-controller` used to emit `api-session/removed` whenever a Session left the Host registry, including a Session whose history storage still holds. The client `SessionManager` then kept a durable subagent row as unavailable and dropped every other row.

When a Session leaves the Host registry, the Session Controller now reads its stored record. A Session that storage holds is published as an `api-session/added` summary with `agentAvailable: false` and `running: false`, the same row that `session.list` returns for it. Only a Session that storage does not hold is published as `api-session/removed`; when the stored record cannot be read, the Session stays listed. A permanent Session deletion also emits `api-session/removed` for every deleted Session. `SessionManager.handleSessionRemoved` and `ClientSessions.handleSessionRemoved` now drop the row and its cached projections in every case, including a durable subagent row. A summary that reports an Agent release clears the Session's projections, except for durable subagents and stores that hold a subagent catalog.

Plugins that listen for `api-session/removed` to learn that a Session was released, and clients that call `handleSessionRemoved` for a released Session, are affected.

## Migration

1. Treat `api-session/removed` as "the Session is gone": drop the row and any state kept for it.
2. Handle a released Session in your `api-session/added` listener: `agentAvailable: false` with an existing row for that Session means that its Agent was released.
3. Replace `handleSessionRemoved(sessionId)` calls made for a released Session with `handleSessionAdded(summary)`.
4. Type-check the plugin, then stop a stored Session and confirm that it stays listed as unavailable.
