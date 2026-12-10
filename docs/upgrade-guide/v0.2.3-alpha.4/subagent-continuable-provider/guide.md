---
kind: upgrade-guide
description: "Local subagent providers declare continuable in place of prepareContinuable(), and the subagent manager selects the parent history a child inherits."
---

# Declare local subagent providers continuable

English | [中文](guide.zh.md)

## Change

The `@deepseek-ai/dsh-subagent` package removes `SubagentProvider.prepareContinuable()`, `ContinuableCreateRequest`, and `ContinuableCreateSpec`. A local provider sets `continuable: true`, and the subagent manager creates its children. With `inheritsParentContext: true`, the manager forks the parent's completed turns into each child. A provider can no longer return its own `seed`. `childSessionMeta()` no longer takes an `isSeeded` argument; the manager marks a child as seeded when it passes the inherited prefix to `ctx.agents.create()`.

Plugins that register local subagent providers or call `childSessionMeta()` are affected.

## Migration

1. In the provider, replace `prepareContinuable()` with `readonly continuable = true`.
2. Set `inheritsParentContext: true` when `prepareContinuable()` returned a `seed`, and `false` when it returned `{}`.
3. Drop the `isSeeded` argument from `childSessionMeta(parent, depth, isSeeded, preset)`. Code that creates a seeded child with `ctx.agents.create({ seed })` sets `meta.isSeeded: true` beside its seed.
4. Start a child through `ctx.subagents.startActivation()`. A child seeded with completed turns has `header.isSeeded: true` and an inherited `session/end-seed` marker after the inherited prefix; a fresh child has neither.
