---
kind: upgrade-guide
description: "Windows Computer Use can skip a desktop action while someone is using the PC."
---

# Windows desktop actions can return USER_ACTIVE

English | [中文](guide.zh.md)

## Change

Windows Computer Use checks for a quiet interval before showing a window, activating or launching an application, or sending system input. `USER_ACTIVE`, `DESKTOP_QUEUE_TIMEOUT` and `INPUT_GAP_TIMEOUT` all mean the requested action had no desktop effect. The tool reports the failure even when historical notices are off. Window activity reminders are separate and never interrupt a running program.

## Migration

1. If the Windows provider sets `helperPath`, replace that helper with the executable from the same release as the provider. Its private handshake requires the resolved `inputGap` policies and supports `recentActivityWindowMs`.
2. Programs that catch CUA failures must stop dependent clicks or typing on any of these three errors. Observe the window before issuing a later action.
3. Review the [per-action defaults](../../../../packages/experimental/cua-windows/README.md#interaction-rules). Set `inputGap.show`, `inputGap.activate` or `inputGap.useSystemInput` in the provider's Cordis config to override `quietForMs`, `maxWaitMs` or `events` independently.
4. Continue moving the mouse during a system-input request and confirm it is refused after its wait budget. Default `show` and `activate` policies respond to keyboard activity instead. `recentActivityWindowMs: "off"` disables window history only.
