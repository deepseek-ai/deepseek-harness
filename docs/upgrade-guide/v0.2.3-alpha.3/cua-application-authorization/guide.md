---
kind: upgrade-guide
description: "The macOS and Windows Computer Use helpers omit persistable from native getApp authorization records."
---

# Computer Use application authorization

English | [中文](guide.zh.md)

## Change

The native `getApp` reply omits `authorization.persistable` on macOS and Windows. The handshake stays at protocol 1. The updated Host still treats an older helper’s explicit `false` as session-only, even if the profile has a saved grant for the application.

## Migration

1. If you set `helperPath`, upgrade the Hosts that use the helper before replacing it. Older Hosts require `authorization.persistable`. Install the complete build output when replacing the Windows helper.
2. Update custom clients to accept an authorization record without `persistable`. Select an application with `getApp` and verify that the client accepts the returned application ID and name.
