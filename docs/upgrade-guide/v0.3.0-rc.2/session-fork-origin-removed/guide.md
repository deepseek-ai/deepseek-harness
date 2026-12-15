---
kind: upgrade-guide
description: "`session.fork` no longer accepts `origin`; side conversations are created through `sidechat.fork`."
---

# `session.fork` takes no `origin`

English | [中文](guide.zh.md)

## Change

In 0.3.0-rc.2, the `session.fork` Remote method accepted `origin: 'side'`. The child then recorded `origin: 'side'` and the source as `parentSession`, but kept the input its source had queued, its todo list, its plan mode, and its goal. The `sidechat.fork` method of the optional `@deepseek-ai/dsh-client-ui-sidechat` plugin created the same kind of child and cleared all four.

The next release removes the field:

- `SessionForkRequest` has no `origin` member; the Gateway strips undeclared wire fields, so `session.fork` ignores an extra `origin` field on the wire and creates an ordinary Session.
- The Client `ctx.sessions.fork(opts)` has no `origin` option.
- Every child `session.fork` creates is an ordinary Session: its header has neither `origin` nor `parentSession`.
- `sidechat.fork` is the only method that creates a side conversation. Its request and result are unchanged.

Host plugins that fork a Session in process can call `ctx.sessionController.forkSession(sessionId, plan)`. It is the operation both methods run; [the Session subsystem page](../../../subsystems/session.md#host-fork) defines its plan.

Existing Sessions are unaffected: a stored side conversation keeps its header and is listed as before.

## Migration

1. Find callers that send `origin` to `session.fork`, including `ctx.remote.session.fork({ ..., origin: 'side' })` and `ctx.sessions.fork({ ..., origin: 'side' })`.
2. For a side conversation, install `@deepseek-ai/dsh-client-ui-sidechat` and call `sidechat.fork({ sessionId })`. It cuts at the source's latest stored event, so remove `atSeq`; pass `titlePrefix` to set the initial title.
3. For an ordinary fork, delete the `origin` field and keep the rest of the request.
4. In a Host plugin that needs a side conversation without the plugin's Client half, call `ctx.sessionController.forkSession` with `meta: { origin: 'side', parentSession: sessionId }` and clear the inherited state your feature must not continue in the plan's setup hooks.
5. Confirm the result: `session.fork` creates an ordinary Session whose header omits `origin` and `parentSession`, and the header of a child created through `sidechat.fork` has `origin: 'side'` and the source as `parentSession`.
