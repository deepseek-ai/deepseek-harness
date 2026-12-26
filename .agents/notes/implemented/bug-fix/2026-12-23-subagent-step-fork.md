# Agent Note: Fork subagents before the delegating step

Status: implemented

English | [中文](2026-12-23-subagent-step-fork.zh.md)

## Problem

A parent can inspect a file and delegate a review in the same turn. The child needs the inspection result. Copying the entire live log would also include the delegation itself, possibly with unfinished sibling tool calls.

## Decision

A [fork subagent](../../../../packages/subagent/subagent-fork-in-process/README.md#seed-boundary) inherits every event before the step in progress when the manager receives the request. The manager reads `turnBoundaryOf(parent.session)` before the first await, so a tool can delegate without scanning history. The child keeps compaction and input claims between steps. The new input, model output, and entire tool batch of the current step stay with the parent. Only the parent processes claimed or queued input.

Outside a step there is no delegation batch to exclude. The child inherits the log through the latest event when the plugin requests the fork. This preserves changes made between turns or steps without searching for the previous `turn/end` or `step/end`.

## Alternatives considered

**End at the previous turn.** This excludes every result gathered during the current turn.

**End every delegation at the latest `step/end` or `turn/end`.** Finding that event without reading history needs a projection field that only this cut reads. The cut also drops compaction that ran just before the delegating step, so the child starts above the pressure threshold and compacts again.

**Include the open step's input.** This would preserve a new instruction on a first-step delegation, but would require choosing which events before and between model attempts count as input.

## Consequences

The child can use earlier results from this turn, and those results can increase its model input. The parent must include any instructions introduced in the delegating step in the task. A delegation in a turn's first step also inherits that turn's opening events, so the child log closes an empty turn as `forked`. The [mixed delegation recording](../../../../snapshots/sdk/subagent-mixed/session.2.v4.jsonl) captures a completed tool result and a completion notice that the parent claimed before the delegating step.
