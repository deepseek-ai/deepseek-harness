---
kind: upgrade-guide
description: "macOS Computer Use can refuse foreground actions during user input."
---

# Handle user input during foreground actions on macOS

English | [中文](guide.zh.md)

## Change

By default, system input checks for 500 milliseconds without desktop input at admission and, if busy, rechecks at 500 and 1000 milliseconds. Window actions check keyboard activity. `activate` checks every second for up to four seconds and `show` every half second for up to two seconds.

`USER_ACTIVE` means the selected input was still active at the last check. `DESKTOP_QUEUE_TIMEOUT` means the action could not acquire the desktop slot in time. `INPUT_GAP_TIMEOUT` means a delayed check could not confirm a full quiet interval by the deadline.

## Migration

1. On `USER_ACTIVE`, `DESKTOP_QUEUE_TIMEOUT` or `INPUT_GAP_TIMEOUT`, stop steps that depend on the refused action. Earlier actions may have completed. On `USER_ACTIVE`, wait for the user or continue in the background. After either timeout, a later call can retry the action.
2. Read fresh window state before using earlier observations after an activity reminder. Window reminders identify the observed window and whether the activity came from another Agent or external input.
3. Under `inputGap.show`, `inputGap.activate` or `inputGap.useSystemInput`, override `quietForMs`, `maxWaitMs` or `events` (`keyboard` or `all`) for that action. If you pin `helperPath`, update the helper together with the provider.
