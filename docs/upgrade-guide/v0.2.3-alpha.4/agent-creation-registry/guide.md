---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-agent-loop` no longer exposes factory creation methods or the launcher-configured agent identity context value; use `ctx.agents` and config `sessionId` / `resumeSessionId`."
---

# Agent creation and configured identities move to `ctx.agents` and config

English | [中文](guide.zh.md)

## Change

`AgentLoop.createAgent()`, `AgentLoop.resume()`, and `AgentLoop.createFromData()` are now private. The loop still registers its factory, so `ctx.agents.create()`, `ctx.agents.resume()`, and `ctx.agents.createFromData()` provide the same `AgentHandle` behavior with ownership bound to the caller's context. `ctx.agentLoop.create(id, options?, meta?)` remains and returns the `Agent` from `ctx.agents.create()`. Code that called the loop's factory methods, including custom factories that implemented or referenced those methods on `AgentLoop`, must use the registry.

The launcher identity mechanism is removed from `@deepseek-ai/dsh-agent-loop`: `CONFIGURED_AGENT_IDENTITIES_KEY`, `LauncherAgentIdentity`, `ConfiguredAgentIdentities`, and the optional `ctx.configuredAgentIdentities` context value no longer exist. Set a configured agent's stable identity directly on its row in `cordis.yml` with `agents[].sessionId` (create fresh on first use, then resume) or `agents[].resumeSessionId` (resume a persisted session).

Affected: plugins, tests, launchers, and profiles that call `ctx.agentLoop.createAgent` / `resume` / `createFromData`, import `CONFIGURED_AGENT_IDENTITIES_KEY` or its identity types, or provide `ctx.configuredAgentIdentities`.

## Migration

1. Replace `ctx.agentLoop.createAgent(ownerCtx, options)` with `ownerCtx.agents.create(options)`, `ctx.agentLoop.resume(ownerCtx, options)` with `ownerCtx.agents.resume(options)`, and `ctx.agentLoop.createFromData(ownerCtx, data, options)` with `ownerCtx.agents.createFromData(data, options)`. Keep the same owner context so ownership and teardown stay with the caller.
2. Replace launcher-provided identities with agent config fields: set `agents[].sessionId: <id>` for a fresh-then-resumed identity or `agents[].resumeSessionId: <id>` for a persisted session, and remove `ctx.provide(CONFIGURED_AGENT_IDENTITIES_KEY, ...)` and `CONFIGURED_AGENT_IDENTITIES_KEY` imports.
3. Run your TypeScript build or `pnpm run typecheck` to confirm no references to the removed methods, constant, or context field remain. Start the profile and confirm configured agents appear under the expected Session ids and programmatic creation returns handles from `ctx.agents`.
