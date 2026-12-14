# Agent Note: Preset choice for a Session without a recorded preset

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-preset-choice-without-a-recorded-preset.zh.md)

## Problem

A Session's preset was selectable only before its first turn, and the choice lived on the new-session screen alone. A Session can reach the Web GUI with turns and no recorded preset: the DeepSeek chat importer writes logs without an Agent, and profiles without a roster, such as the SDK and headless ones, create Sessions that record none. Opening such a Session composed its Agent under the new-task default of that moment without logging it. The person had no way to choose the preset, the registry refused `select` because turns existed, the header named nothing, and a later change of the default moved the Session to another composition on its next resume.

## Decision

- The registry fixes a Session's preset when a turn starts under the recorded one, not when any turn exists. The `agentPresetSelectable` projection folds this from the header, `agent-preset/selected`, and `turn/start`; once a turn has started under a recorded preset the state never reopens. `select` refuses while a turn is running or after that point.
- A Session whose log records no preset stays selectable whatever turns it holds. When its Agent enters `running` under a preset, the registry appends `agent-preset/selected` before the driver appends `turn/start`, so every turn a roster composes runs under a logged preset and the first such turn fixes it.
- The `composed` Remote reads the preset a live Agent is composed under. A client needs it while the log records none, because the new-task default may have changed since the Agent was composed.
- The Web client shows the preset picker in the composer tool row of a started Session whose preset is still selectable, beside the access mode. The header label stays out while that picker is shown and names the preset once it is fixed. A pick applies at once and can be changed until the next turn starts.

## Alternatives considered

**Record the default when the Session is opened.** Every reader would then find a recorded preset and the client would need no extra read. Opening a Session to look at it would pin its preset, and the headless one-shot runner refuses any Session with a recorded preset, so viewing a headless-created Session in the Web GUI would stop that runner from continuing it.

**Record the chat preset at import.** The importer would append the selection after the imported turns, and imported chats would open under the chat preset. The person preferred not to preselect it; the picker lets them choose it, and making it the new-task default covers every imported chat opened afterwards.

**Keep the pick in memory until the first request.** No projection would be needed, since a recorded preset would again mean a fixed one. `plan-mode`, the Web tool readiness check, the slash-command directory, and the skill list refresh on the `agent-preset/selected` Session event, so an unlogged pick would leave them on the previous composition.

**Let the client commit its shown preset before sending.** The Host would need no record of its own. A message that reaches the Session another way, such as a scheduled follow-up or another Session's message, would then run unrecorded.

**Allow a change at any time.** A Session's history is produced under its preset's tools and prompt, and the existing rule keeps one composition for the turns a roster ran. This decision keeps that rule and only moves its start to the first turn under a recorded preset.

## Consequences

An imported chat can continue under any preset the roster offers, and the log names the preset of every turn a roster composes. A Session created without a roster and continued in the Web GUI records the preset of that turn; the headless one-shot runner then refuses it, which the [upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.4/unrecorded-session-preset/guide.md) describes. Selecting another preset for a Session with turns replaces its system prompt and tool schemas, so the next request shares no cached prefix with the earlier ones, and tool calls in the earlier history may name tools the new preset does not declare. A pick made before a turn is durable and survives a restart.

## Testing

Registry tests cover the projection fold, selection after unrecorded turns, the refusal while a turn runs and after a turn under the recorded preset, the record before the first turn, and an Agent no preset composes. Client tests cover the composer picker, the label that yields to it, and the controller's direct selection and composed-preset read. A Web scenario picks twice on a seeded Session without a recorded preset and closes a turn; the DeepSeek chat import snapshot continues an imported Session and pins the record before its turn.
