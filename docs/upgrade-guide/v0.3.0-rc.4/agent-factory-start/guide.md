---
kind: upgrade-guide
description: "Agent factories implement start. Pass imported and forked Session data to createFromData and use resume for persisted Sessions."
---

# Starting an Agent with a single factory method

English | [中文](guide.zh.md)

## Change

The published `@deepseek-ai/dsh-agent` package replaces the factory methods `createAgent`, `createFromData` and `resume` with `AgentFactory.start(ownerCtx, request)`. The registry still exposes three methods returning caller-owned `AgentHandle` objects. `ctx.agents.create()` accepts an omitted ID and starts an empty Session. `ctx.agents.createFromData(data)` accepts writable data for a new, imported or forked Session and announces `startup`. Only `ctx.agents.resume({ resumeSessionId })` reopens a persisted Session and announces `resume`.

Plugins passing a nonempty `seed`, a positive `inheritedEventCount`, `parentSource` or `meta.isSeeded: true` to `create` receive a `HarnessError` with code `AGENT_INVALID_OPTIONS` before factory startup. Passing `mode: 'restore'` to `createFromData` raises the same error after the registry attempts to close the data. An empty seed, zero inherited events, `meta.isSeeded: false` and the old `mode: 'create'` still work at runtime. Existing Session logs need no conversion.

If you cancel while `sessionData.create`, `fork` or `sessionData.open(id, { mode: 'write', signal })` is waiting for a writer, the data service stops waiting and closes any late writer. The same ID may still be in use until the writer closes. Committed history remains in storage.

## Migration

1. If you register a factory, implement `start(ownerCtx, request: AgentStartRequest)` and switch on `request.kind`. Use `request.sessionId` for `'create'` and `'resume'`. Only `'create'` accepts `request.meta`. For `'data'`, take ownership of `request.data` on entry.
2. When the factory creates or opens data, pass the combined signal for caller cancellation, owner disposal and factory unload to the data service. Close the writer on failure or teardown.
3. To import history, await `ctx.sessionData.create(sessionId, meta, { seed, signal })`. To fork, await `parent.session.readonlyView().fork(childId, { at, meta, signal })`. Pass the result directly to `ctx.agents.createFromData(data, { agentOptions, setup, signal })` and await its result. If you skip that call, close the data yourself.
4. Replace `CreateAgentFromDataOptions` with `AgentStartOptions`. Remove `mode`. You can omit the second argument of `createFromData`. Replace a writable open followed by `mode: 'restore'` with `await ctx.agents.resume({ resumeSessionId, agentOptions, setup, signal })`.
5. If you implement `SessionDataService.open` for writing, check `signal?.throwIfAborted()` before opening storage and use `this.waitForWriter(id, pending, signal)` to release late writers. The base service already does this for `create`.
6. Type-check the plugin. Start a new or imported Session, confirm the history and `startup` notification, dispose the handle, then resume the persisted ID and confirm the `resume` notification.
