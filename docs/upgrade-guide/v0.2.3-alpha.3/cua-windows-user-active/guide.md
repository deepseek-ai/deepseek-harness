---
kind: upgrade-guide
description: "Windows Computer Use can skip a desktop action while someone is using the PC."
---

# Windows desktop actions can return USER_ACTIVE

English | [中文](guide.zh.md)

## Change

Windows Computer Use can refuse a foreground or system input action with `USER_ACTIVE`. This error guarantees that the refused action had no desktop effect. The next scheduled model step receives the reason, including when historical activity notices are off.

## Migration

1. If the Windows provider sets `helperPath`, replace that helper with the executable from the same release as the provider. Their private handshake now includes `recentActivityWindowMs`.
2. Programs that catch CUA failures should stop the dependent click or typing sequence on `USER_ACTIVE`. Observe the window again before issuing a later action.
3. Verify the refusal by continuing to move the mouse during a protected action’s two-second wait. Check that the model reports the skip and that the target received no input.
