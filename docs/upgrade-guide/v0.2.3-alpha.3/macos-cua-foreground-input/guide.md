---
kind: upgrade-guide
description: "macOS Computer Use can refuse foreground actions during user input."
---

# Handle user input during foreground actions on macOS

English | [中文](guide.zh.md)

## Change

System input checks for 500 milliseconds without desktop input at admission and, if busy, rechecks at 500 and 1000 milliseconds. Window actions check only keyboard activity. `activate` checks every second for up to four seconds and `show` every half second for up to two seconds. A busy deadline returns `USER_ACTIVE`. New input after handoff still interrupts a system gesture and releases that connection’s system holds.

## Migration

1. In programs that depend on a foreground action, stop the dependent steps on `USER_ACTIVE`. The tool error distinguishes refusal before dispatch from an interrupted gesture. Earlier actions in the program may have completed. Wait for the user or continue with background work.
2. Read fresh window state before using earlier observations after an activity reminder. Window reminders identify the observed window and whether the activity came from another Agent or external input.
3. To adjust when the helper waits and how long it waits, configure `userActiveThresholdMs` and `userActiveBackoffMs` for `show`, and `activateThresholdMs` and `activateBackoffMs` for `activate`. System input uses `userActiveThresholdMs` and `systemInputBackoffMs`. If you pin `helperPath`, update the helper together with the provider.
