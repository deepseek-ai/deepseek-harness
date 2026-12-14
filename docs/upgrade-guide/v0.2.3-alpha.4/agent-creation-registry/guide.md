---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-agent-loop` no longer exposes factory creation methods or the launcher-configured agent identity context value; use `ctx.agents`."
---

# Agent creation and launcher identities move to `ctx.agents`

English | [中文](guide.zh.md)

## Change

`AgentLoop.createAgent()`, `AgentLoop.resume()`, and `AgentLoop.createFromData()` are now private. The loop still registers its factory, so `ctx.agents.create()`, `ctx.agents.resume()`, and `ctx.agents.createFromData()` provide the same `AgentHandle` behavior with ownership bound to the caller's context. `ctx.agentLoop.create(id, options?, meta?)` remains and returns the `Agent` from `ctx.agents.create()`. Code that called these methods on `ctx.agentLoop` must call the registry instead.

The launcher identity mechanism is removed from `@deepseek-ai/dsh-agent-loop`: `CONFIGURED_AGENT_IDENTITIES_KEY`, `LauncherAgentIdentity`, `ConfiguredAgentIdentities`, and the optional `ctx.configuredAgentIdentities` context value no longer exist. The loop's declarative `agents` config is also removed; follow [declarative agent config removal](../declarative-agent-config/guide.md) to replace it.

Affected: plugins, tests, launchers, and profiles that call `ctx.agentLoop.createAgent` / `resume` / `createFromData`, import `CONFIGURED_AGENT_IDENTITIES_KEY` or its identity types, or provide `ctx.configuredAgentIdentities`.

## Migration

1. Replace `ctx.agentLoop.createAgent(ownerCtx, options)` with `ownerCtx.agents.create(options)`, `ctx.agentLoop.resume(ownerCtx, options)` with `ownerCtx.agents.resume(options)`, and `ctx.agentLoop.createFromData(ownerCtx, data, options)` with `ownerCtx.agents.createFromData(data, options)`. Keep the same owner context so ownership and teardown stay with the caller.
2. Remove `ctx.provide(CONFIGURED_AGENT_IDENTITIES_KEY, ...)` and `CONFIGURED_AGENT_IDENTITIES_KEY` imports. Replace any declarative `agents` row as described in [declarative agent config removal](../declarative-agent-config/guide.md).
3. Type-check the affected plugin, test, or launcher sources to confirm no references to the removed methods, constant, or context field remain. Start the profile and confirm agents created by the application plugin or client appear under the expected Session ids and programmatic creation returns handles from `ctx.agents`.
