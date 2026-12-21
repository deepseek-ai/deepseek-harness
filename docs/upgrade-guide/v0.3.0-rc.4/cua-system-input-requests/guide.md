---
kind: upgrade-guide
description: "Computer use now allows requests for system mouse and keyboard input by default."
---

# System input requests are on by default

English | [中文](guide.zh.md)

## Change

On macOS and Windows, profiles that omit `blockSystemInput` previously blocked system input requests. They now expose `useSystemInput` to the model. The first explicit request in a session still requires approval by default. If the native provider sets `requireSystemInputApproval: false`, the agent can now use system input without a separate prompt. Explicit `blockSystemInput` values still take precedence over the default.

## Migration

1. To keep blocking requests, turn off **Allow requests to use the system mouse and keyboard** in the Computer use plugin details, or set `blockSystemInput: true` on the existing `ui-cua` entry in the profile’s `cordis.patch.yml`. If the profile omits `ui-cua` or the native provider overrides the switch, set the field on the native provider instead.
2. Call `cua.getCapabilities()` and confirm that `systemInput` is `false`.
