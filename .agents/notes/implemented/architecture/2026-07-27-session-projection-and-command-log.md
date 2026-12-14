# Agent Note: Session projections and command lifecycle logging

Status: implemented

English | [中文](2026-07-27-session-projection-and-command-log.zh.md)

## Problem

A todo list, a goal and a pending plan selection must survive a reload and agree across tabs. Independent replay logic in every Client would need to reproduce the Host's decisions even when the Client has loaded only part of the conversation. A command response alone leaves other tabs and resumed Sessions without its outcome.

## Decision

A domain declares its durable events and a synchronous `init` and `apply` transition. For a client-facing unit, `wire.view` returns a complete value. Domains that record a replacement such as a todo list include the whole replacement, so a reader does not have to reconstruct a patch against an unknown revision. `SessionProjectionMap` types those values for both sides.

[Session data](2026-12-07-session-state-ownership.md) owns the state cells. The [projection registry](2026-08-19-session-projection-mandatory-seam.md) owns views and notifications. Readers that require state declare the dependency and await [registration](2026-10-12-session-projection-registration-handles.md) during activation. Treating a missing registry as an empty projection would hide a configuration failure.

The Host can restore versioned checkpoints and replay the suffix. A version or identity mismatch cannot authorize reuse. The [cache identity rules](2026-09-19-projection-cache-listing-identity-and-cached-rows.md) separate a header-only lookup from a fold that also knows the inherited cut. [List summaries](2026-10-18-session-list-summary-projections.md) select a subset of keys. The [observation decision](2026-08-25-session-observations-and-projection-owned-client-state.md) defines the consistent read of one Session.

A follow baseline carries `asOfSeq`. The [Client store](../../../../packages/api/session-controller/src/client/sessions/projection-store.ts) compares sequenced updates per key. A late baseline cannot regress a newer value. A cached value can fill a missing key but yields to a sequenced value. Components read the resulting value through `useProjection`.

The [command service](../../../../packages/interaction/commands/src/index.ts) records `command/run` before invoking a resolved command and pairs `command/done` by `commandId`. The events can stand outside a model turn. A failed start append prevents invocation. An unknown command has no handler lifecycle. [Plan mode](../../../../packages/plan/plan-mode/src/index.ts) derives pending selection from these records and records `plan/mode` on an accepted step. This keeps the selected and effective modes distinguishable during replay.

## Alternatives considered

**Return computed state from an opaque getter.** The framework could neither checkpoint the transition state nor resume it on a cold read. A definition supplies both initialization and incremental replay.

**Fold domain events again in the Client or maintain a second type table.** Partial histories lack earlier inputs. A second implementation and type declaration could diverge from the Host.

**Read each projection by separate RPC or update from mutation replies.** This adds a round trip, requires another sequence comparison and can race a newer notification. An invalidation signal would force another read when the Host already has the full value.

**Collect views through asynchronous listeners.** Listeners can observe different log positions. Synchronous views at a common cursor make `asOfSeq` meaningful.

**Give plan selection its own RPC, event or live overlay.** The command already records the user's choice and its outcome. A live overlay would lose the pending intent on reload.

**Put the registry on the Web gateway, or scan backward for the latest matching event.** Host-only domains also need state. Some transitions combine multiple event types, so the latest event alone cannot reconstruct them.

## Consequences

Domains pay for synchronous transitions at commit time. Unrelated events preserve state identity. The registry can skip unchanged views, and summary selection bounds list payloads. A lost checkpoint can increase replay work without changing the log. A notification cannot repair a missing durable input.

Registration tests cover release during cleanup. The [Client tests](../../../../packages/api/session-controller/tests/projection-store.client.spec.ts) cover stale baselines and cached values. [Command tests](../../../../packages/interaction/commands/tests/commands.spec.ts) exercise execution and settlement.
