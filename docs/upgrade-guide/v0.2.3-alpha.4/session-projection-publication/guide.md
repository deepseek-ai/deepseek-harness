---
kind: upgrade-guide
description: "Projection change feeds publish one frame per driven event, tag it with the log watermark its values reflect, and publish a client-visible unit once on its first driven event."
---

# Projection change feeds publish per driven event

English | [中文](guide.zh.md)

## Change

`ctx.sessionProjections` now drives each event in two passes: the state pass folds every unit; the view pass compares each client-visible unit's state with the reference it last compared and derives views. Three observable results:

- A read that advanced a unit before the registry's drive (an earlier `session/event` listener calling `stateOf`/`snapshot`/`checkpoint`) no longer suppresses that event's frame. Listeners may receive frames that the previous release dropped.
- `onChanged` and `onEventChanged` `seq` is the watermark the values reflect through. `session.append([...])` drives only the member at the log's end: listeners receive one call for the batch, carrying the last member's seq and the batch's final values, instead of one call per member.
- A client-visible unit the view pass has not compared yet publishes its current view once at the next driven event (its first observed value), even if that event did not change its state. Units that existed when the Session was created keep publishing only changes from their initial state.

Host-only units still never publish; snapshots, checkpoints, stops, and restore/hydrate reads are unchanged. Affected: change-feed listeners, `observeProjections` subscribers, `SessionControl` `projection` frame consumers, and tests that count frames.

## Migration

1. Consumers that paired each frame with one committed event: treat `seq` as the watermark the value reflects through. For a batch, read the final values from the single frame at the last member's seq; derive per-member values from the log.
2. Tests with expected frame lists: merge a batch's frames into one at its last member's seq; accept one initial frame per client-visible unit at its first driven event (filter by `key` when counting a single unit); remove expectations that a prior read suppresses a frame.
3. Confirm by appending a two-member batch (one `onEventChanged` call with the second member's seq and final values), then registering a client-visible unit after the Session exists and appending any event (one frame with the unit's current view).
