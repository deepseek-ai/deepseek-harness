---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-agent-loop` no longer accepts `config.agents` or emits `agent-loop/config-start-failed`; create and resume Agents through `ctx.agents`."
---

# Declarative agent config is removed from `dsh-agent-loop`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-agent-loop` no longer accepts the `agents` config array (`agents[].id`, `provider`, `model`, `reasoningEffort`, `maxTokens`, `cwd`, `sessionId`, or `resumeSessionId`) and no longer creates or resumes Agents when the plugin loads. A profile or overlay that still declares `agents:` (including an empty `agents: []`) fails when `agent-loop` loads with an error naming the removed field. The loop also no longer emits `agent-loop/config-start-failed`; remove listeners for that event. `maxParallelToolCalls` remains the only config field. Affected: profiles and overlays that declare Agents, and plugins or tests that wait for config-created Agents or listen for the removed event.

## Migration

1. Remove `agents:` and its entries from every `@deepseek-ai/dsh-agent-loop` config row in `cordis.yml`, `cordis.patch.yml`, and `--patch` overlays. Keep `maxParallelToolCalls` if the row sets it.
2. Create an application plugin that injects `agents` and `agentLoop`, then call `ctx.agents.create({ sessionId, meta: { cwd }, agentOptions: { provider, model } })` for a fresh Session or `ctx.agents.resume({ resumeSessionId, agentOptions, setup })` for a persisted Session. For a fixed identity that creates on first use and resumes later, catch `SessionPersistenceNotFoundError` from `@deepseek-ai/dsh-session-persistence` and create only for that error. Bind `handle.dispose()` to the plugin with `ctx.effect()`.
3. Replace any `agent-loop/config-start-failed` listener with handling the rejection of the `ctx.agents.create()` or `resume()` call in the owning plugin.
4. Run `dsh <profile> --dump-config` and confirm the composed `agent-loop` row has no `agents` key. Type-check the profile's plugins, start it, and confirm every expected Agent appears in `ctx.agents` under its Session id.
