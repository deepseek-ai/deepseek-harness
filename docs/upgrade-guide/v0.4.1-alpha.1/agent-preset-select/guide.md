---
kind: upgrade-guide
description: "Host plugins that call agentPresets.recompose must switch to agentPresets.select."
---

# Use `agentPresets.select` to change a live Agent's preset

English | [中文](guide.zh.md)

## Change

The Host service no longer exposes `ctx.agentPresets.recompose(agent.ctx, id)`. That method changed the binding without checking whether the Session allowed a switch or recording the selection. `select` serializes changes for each Agent, checks the Session lock and records each change.

## Migration

1. Replace `await ctx.agentPresets.recompose(agent.ctx, id)` with `await ctx.agentPresets.select(agent, id)`. The result is the resolved preset ID string. Remove any separate append of `agent-preset/selected`. Keep using `mount(agentCtx, id)` during Agent setup.
2. Handle `agent-preset/locked` when a turn is running or a turn has started under the recorded preset.
3. Switch a blank Session to a different preset. Check that `ctx.agentPresets.composedPreset(agent.ctx)` matches the returned ID and the Session log contains one new `agent-preset/selected` event.
