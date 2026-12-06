---
kind: upgrade-guide
description: "A Session without a recorded agent preset now records one when it starts a turn in a Web or Desktop profile, and the headless one-shot runner then refuses to adopt it."
---

# Sessions without a recorded preset record one on their first Web turn

English | [中文](guide.zh.md)

## Change

In 0.2.3-alpha.4, a Session whose log recorded no agent preset stayed unrecorded when it continued in a Web or Desktop profile. Such Sessions come from SDK, ACP, and headless profiles and from importers. The Agent ran under the new-task default of the moment it was resumed, a later resume could run it under another preset, and `dsh --profile headless --session-id <id>` kept adopting the Session.

The next release appends `agent-preset/selected` to such a Session before its first turn in a profile that composes presets, and the Session keeps that preset from then on. Before that turn, the composer shows a preset picker, and `agentPresets/select` accepts the Session instead of answering `agent-preset/locked`. Opening a Session records nothing.

The headless one-shot runner refuses a Session that records a preset: `session "<id>" runs under agent preset "<preset>", which the one-shot runner does not compose`. Session logs written by 0.2.3-alpha.4 are read unchanged, and the event type is not new.

## Migration

1. To keep continuing a Session with `dsh --profile headless --session-id`, do not send it a message from the Web or Desktop GUI. Opening it there changes nothing.
2. To continue such a Session in the GUI under a specific preset, pick the preset in the composer before sending. To apply one preset to every such Session without picking, set it as the new-task default in Settings → Agent presets before opening them.
3. A client that relied on `agent-preset/locked` for a started Session without a recorded preset must read the `agentPresetSelectable` projection value instead. A client that calls `agentPresets/select` only for blank Sessions needs no change.
4. Confirm: after the first GUI turn, the session header names the preset, and the Session log holds one `agent-preset/selected` event before that turn's `turn/start`.
