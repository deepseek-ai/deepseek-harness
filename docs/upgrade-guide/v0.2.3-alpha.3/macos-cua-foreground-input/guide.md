---
kind: upgrade-guide
description: "macOS Computer Use can refuse foreground actions during user input."
---

# Handle user input during foreground actions on macOS

English | [中文](guide.zh.md)

## Change

System input returns `USER_ACTIVE` immediately on user activity and releases system holds when interrupted. A gesture may already have dispatched input. System input requires 0.5 seconds of idle time by default. Only keyboard activity delays window actions. After a key press, release or modifier change, `activate` rechecks every second for up to four seconds and `show` every half second for up to two seconds. Either dispatches at the first quiet check. Activity reminders identify other Agents by window and user input across the Mac.

## Migration

1. In programs that depend on a foreground action, stop the dependent steps on `USER_ACTIVE`. The tool error distinguishes refusal before dispatch from an interrupted gesture. Earlier actions in the program may have completed. Wait for the user or continue with background work. A reminder at the next model step reports actions dispatched after waiting.
2. Read fresh window state before using earlier observations after an activity reminder. Only an Agent activity reminder identifies a particular window.
3. To adjust when the helper waits and how long it waits, configure `userActiveThresholdMs` and `userActiveBackoffMs` for `show`, and `activateThresholdMs` and `activateBackoffMs` for `activate`. System input uses `userActiveThresholdMs` on admission. If you pin `helperPath`, update the helper together with the provider.
