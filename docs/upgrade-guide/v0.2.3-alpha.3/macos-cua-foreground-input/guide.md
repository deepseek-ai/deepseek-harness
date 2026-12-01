---
kind: upgrade-guide
description: "macOS Computer Use can refuse foreground actions during user input."
---

# Handle user input during foreground actions on macOS

English | [中文](guide.zh.md)

## Change

System input, `activate` and `show` can return `USER_ACTIVE` before dispatch when the user is still active after the configured wait (two seconds by default). Activity reminders identify other Agents by window and user input across the Mac.

## Migration

1. In programs that depend on a foreground action, stop the dependent steps on `USER_ACTIVE`. The tool error names the action that was not dispatched. Earlier actions in the program may have completed. Wait for the user or continue with background work. A reminder at the next model step reports actions dispatched after waiting.
2. Read fresh window state before using earlier observations after an activity reminder. Only an Agent activity reminder identifies a particular window.
3. To adjust when the helper waits and how long it waits, set `userActiveThresholdMs` and `userActiveBackoffMs` in the macOS provider configuration. If you pin `helperPath`, update the helper together with the provider.
