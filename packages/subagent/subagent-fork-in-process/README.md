---
description: "How to delegate work to an in-process subagent that inherits completed steps from its parent's conversation."
kind: "package-reference"
---

# @deepseek-ai/dsh-subagent-fork-in-process

English | [中文](README.zh.md)

## Summary

Use the `fork` provider to give a subagent the parent's history, including results from earlier steps in the same turn. The child misses the step in progress, so include any new instructions from that step in the task. Choose `spawn` for a task that needs no conversation history.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this backend when delegated work must build on the parent's conversation. The common path mirrors spawn: load the subagent service and this backend, then point a delegation tool such as `dsh-tool-subagent` at the `fork` provider.

### When to choose it

Choose fork for follow-up analysis, review, or other work that needs the conversation. The child gets its own tool scope. Choose an out-of-process backend when the child must run outside this process.

<a id="seed-boundary"></a>
### Seed boundary

A step includes its new input, one model request, and that request's tool calls. If the parent looks up a file in one step and delegates in the next, the child sees the lookup result. The child inherits every parent event before the delegating step starts, including work done between steps such as context compaction. It misses that step's new input, the parent's reply, and all tool calls in the step. On the first step of a turn, the child sees only the conversation from previous turns.

When a plugin calls `startActivation()` outside a step, the child inherits every event the parent has recorded by then. This includes changes made while idle, events before the first step, and work between steps. An empty parent log gives the child no history.

### Minimal configuration

Load the subagent service and this backend, then configure a delegation tool. This composition exposes a `subagent` tool backed by fork:

```yaml
- name: '@deepseek-ai/dsh-subagent'
- name: '@deepseek-ai/dsh-subagent-fork-in-process'
- name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: fork
```

| Field | Default | Meaning |
|---|---|---|
| `providerName` | `fork` | Provider name registered on `ctx.subagents` |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-subagent-fork-in-process) is the exhaustive source for every accepted field and its JSDoc.

### What a fork delegation does

One tool call creates a background child and returns its name immediately. The child works in its own session; the parent receives its final answer in a completion notice. The child can also send messages through `send_message`. A rejected start leaves no published child. Programmatic callers such as workflows can await the activation result directly.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the backend and where the behavior in [Use this package](#use-this-package) comes from.

### Design concept

The manager reads `turnBoundaryOf(parent.session)` synchronously when it accepts the request. It cuts the history immediately before the active `step/start`, or at the end of the log if no step is active. Neither case requires a log scan. Later parent events cannot move the cut.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Provider registration: `Config` schema, capability and context declarations |

### Run flow

The manager passes the result of `parent.session.readonlyView().fork(childId, { at, meta, signal })` to `agents.createFromData(data, options)`. For an empty log it calls `agents.create`. Session Data closes an open turn as `forked` after the inherited prefix. Inheriting a `turn/start` under a recorded preset locks that preset for the child, even before the first step. The service rejects an explicit `agentPreset` and allows model overrides and a depth limit.

The inherited log can contain queued input. The `session/end-seed` marker discards the parent's pending claims, and setup clears the child's copy of the queue. Only the parent processes that input.

The manager applies permission overrides captured at delegation after the inherited events. These overrides take precedence over earlier settings in the log.

### Lifecycle binding

The delegation tool creates a background activation and returns the child's name. Parent and child share the same messaging tool definitions and ordering; the parent's name in identity runtime context and the return guidance in the initial task both follow inherited history. Workflows await results with caller delivery and send no completion notice to the parent.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough; they move from the shared subagent model to the sibling backend, delegation tool, and configuration catalog.

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — start requests, results, provider contract, and in-process depth and seed.
- [dsh-subagent-spawn-in-process](../subagent-spawn-in-process/README.md) — the fresh-child sibling backend.
- [dsh-tool-subagent](../tool-subagent/README.md) — the model-facing delegation tool that reaches this provider.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-subagent-fork-in-process) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### Child-agent history and envelope

#### What the model sees

The child's model receives the inherited history followed by `Agent <parent name> sent a message: ` and the task content verbatim. The parent's preset revision supplies persona and tools. Parent agent-local restrictions are not copied.

#### Token effect

The child's request includes retained history even on the first turn if the parent has completed a step. The child then accumulates its own tokens independently.

#### KV Cache effect

The child may reuse the inherited byte-identical prefix under the same provider and model. Generated SDK differences, route changes, or historical descriptor overrides on cold resume can invalidate reuse before inherited history; later child history is append-only. Continuable messaging adds no child-only system-prompt section or tool schema; the parent id and return guidance follow inherited history in the initial delegated task.

### Parent tool result, indirectly

#### What the model sees

Through `dsh-tool-subagent`, the parent first receives the child's name, then a completion notice with its final answer. Child-authored messages arrive through `send_message`; the inherited prefix and internal work remain in the child session.

#### Token effect

Parent input grows by one data-dependent final result retained until compaction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the backend is the wrong choice; they are current package constraints.

- **One-time snapshot** — later parent events do not reach the child through the fork.
- **Prefix reuse depends on matching request inputs** — parent and child messaging definitions match byte for byte; generated SDK differences, route changes, or restored historical overrides can still break equality.
- **Shipped fork tools do not expose child LLM route selection** — they inherit the parent's provider and model so the copied history remains eligible for KV Cache reuse. Route selection stays disabled until a change can preserve reuse or expose a bounded recomputation cost.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
