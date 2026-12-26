---
kind: upgrade-guide
description: "A local fork can inherit events before the first completed turn, including the turn start that locks the child’s preset."
---

# History and preset selection for local forks

English | [中文](guide.zh.md)

## Change

Previously, a local fork inherited history through the last completed turn. It now inherits every event recorded when the plugin calls `ctx.subagents.startActivation()`, excluding the step in progress. Even before the first turn or while the parent is idle, the inherited log can include queued input. The child does not process that input.

Previously, a plugin could choose a different preset in the child’s `agent/created` listener during the parent’s first turn. It can still do so before the first turn starts. Once the child inherits a `turn/start` under a recorded preset, even before the first step, `ctx.agentPresets.select()` rejects with `agent-preset/locked`.

## Migration

1. For a child that needs the parent’s history, keep `provider: 'fork'` and remove the preset selection from the child’s `agent/created` listener. Use `session.inheritedEventCount` to locate the child’s own events. The inherited log can end on any event.
2. For a child that needs its own preset, pass `provider: 'spawn'`, `agentPreset`, and a self-contained `prompt` to `ctx.subagents.startActivation()`. Spawn starts without parent history.
3. Delegate during the first step of the parent’s first turn. Check that creation succeeds and the child’s first model request includes the expected preset’s tools.
