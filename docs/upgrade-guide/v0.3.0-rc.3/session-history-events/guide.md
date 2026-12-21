---
kind: upgrade-guide
description: "Session history clients and access policies must use session/events after removal of the deprecated session/page endpoint."
---

# Read Session history through `session/events`

English | [中文](guide.zh.md)

## Change

The Host removes the deprecated `session/page` Remote method. `session/events` reads the same chronological history page at the requested cursor for ordinary and subagent Sessions.

## Migration

1. Change `ctx.remote.session.page(request, signal)` to `ctx.remote.session.events(request, signal)`. HTTP clients should send the same request to `POST /api/session/events`.
2. In each custom role that grants `session/page`, grant `session/events` for the same Sessions. Verify that a caller with that role can page backwards and receives `records`, `cursor`, and `hasMore`.
3. LiveShare clients reading `forkLineage` from the old page response should read it from the Session list row or the opening `session/follow` snapshot.
