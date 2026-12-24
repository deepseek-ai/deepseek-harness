---
kind: upgrade-guide
description: "The api-session/removed Remote event is gone; a released Session is re-listed with api-session/added or dropped with api-session/deleted."
---

# Released Sessions no longer emit api-session/removed

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-api-session-controller` no longer declares or emits the `api-session/removed` event, and `@deepseek-ai/dsh-api-remotes` no longer forwards it. When a Session leaves the Host registry, the Session Controller reads its stored record. A Session that storage holds is published as an `api-session/added` summary with `agentAvailable: false` and `running: false`, the same row that `session.list` returns for it. A Session that storage does not hold is published as `api-session/deleted`. When the stored record cannot be read, the Session stays listed.

The client `SessionManager` and `ClientSessions` no longer have `handleSessionRemoved`. A summary that reports an Agent release clears the Session's projections, except for durable subagents and stores that hold a subagent catalog.

Plugins that listen for `api-session/removed`, LiveShare viewer policies that name `event:api-session/removed`, and clients that call `handleSessionRemoved` are affected.

## Migration

1. Remove every `api-session/removed` listener. Handle `api-session/added` with `agentAvailable: false` for a released Session and `api-session/deleted` for a gone Session.
2. Remove `event:api-session/removed` from LiveShare endpoint lists and viewer access policies.
3. Replace `handleSessionRemoved(sessionId)` calls with `handleSessionDeleted(sessionId)` for a gone Session, or with `handleSessionAdded(summary)` for a released one.
4. Type-check the plugin, then stop a stored Session and confirm that it stays listed as unavailable.
