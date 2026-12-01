---
kind: upgrade-guide
description: "Session data moves into the new `@deepseek-ai/dsh-session-data` library; sessions are created, resumed, read, and forked through `ctx.sessionData`."
---

# Agent sessions are created, opened, and forked through Session data

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-session` keeps the event and surface definitions and the `Session` and `SessionStore` interfaces. `@deepseek-ai/dsh-session-data` is the data-layer library exporting the abstract `ctx.sessionData` service (`SessionDataService`); `@deepseek-ai/dsh-session-data-persisted` is its provider plugin, storing each open Session's events through the mounted persistence backend.

Without a `sessionData` provider, AgentLoop stays unloaded and creation fails. The shipped bundles mount it; it injects neither projections nor persistence and resolves `ctx.sessionPersistence` at call time. Missing stored Sessions raise `SessionPersistenceNotFoundError`.

This release adds two packages: data-layer library `@deepseek-ai/dsh-session-data` and provider plugin `@deepseek-ai/dsh-session-data-persisted`. Its exported names are all new: `SessionDataService`, `ReadonlySessionData`, `SessionData`, the `SessionData*Options` types, `ArraySessionData`, `ReadonlyArraySessionData`, `appendInheritedSeedMarker`, `buildForkCreation`, `SessionStateDefinition`, and the three `SESSION_DATA_*` codes. Import them directly from `@deepseek-ai/dsh-session-data`; no existing import moves. `validateSessionLog` stays in `dsh-session-store`.

`Session.readonlyView(): ReadonlySessionData` and `SessionStore.prepareFromData(data, options): Session` join the `dsh-session` interfaces by module augmentation; callers must depend on `@deepseek-ai/dsh-session-data`. Custom `AgentFactory` implementations add `createFromData` and `SessionObservation` objects add `data`.

State is read by definition. `evaluateState(definition)` folds a `SessionStateDefinition` from `init` over the log on first read, then applies only appended events, one fold per definition object, with no registration. `Session.requestHeader()` and `Session.requestContext()` evaluate the Store's internal kernel state definitions.

`fork(childId, { at, meta })` on Session data creates the seeded child through `ctx.sessionData.create`, so storage receives the complete child log at creation; `ctx.agents.createFromData(data, { mode })` publishes an Agent on it. Array data rejects `fork` with `SESSION_DATA_SERVICE_UNAVAILABLE`.

- **Kernel checkpoint rows are temporarily absent.** No host-only `requestHeader` or `requestContext` projection is registered, so new checkpoint rows omit both; the Session accessors still recompute them. They are derived host-only data with no client-visible or wire surface; cached rows are ignored safely until the Store registers the definitions.
- **Validation may report a different first error.** `checkSessionLog` checks headers, envelopes, sequences, and inherited cuts; surface replay runs afterwards, during construction or `validateSessionLog`, so a multiply invalid log can report a different first error.
- **`foldRequestHeader` is gone although the `session-store-package` guide still lists it as a Session Store export.** Offline, apply `canonicalHeader` to the header payload of the last `request/header` event; for the current Session read `session.requestHeader()`.

## Migration

1. In each `cordis.yml`, patch, or overlay that creates or resumes agents, mount the provider beside `@deepseek-ai/dsh-session-store` and the persistence backend, and add its package to the resolving `package.json`:

   ```yaml
   - id: session-data-persisted
     name: '@deepseek-ai/dsh-session-data-persisted'
   ```

2. With `ctx.plugin`, load `PersistedSessionDataService` after `SessionStore`. Tests can use `mountAgentLoopTestDependencies`; its `MemorySessionDataService` cannot open stored data.
3. Add imports of the new data-layer names from `@deepseek-ai/dsh-session-data`; existing `@deepseek-ai/dsh-session` imports stay.
4. Implement `AgentFactory.createFromData`, closing handed-over data on failure and teardown; custom `SessionObservation` objects supply `data`.
5. Build fork-capable Sessions through `ctx.sessionData.create(header)` and `ctx.sessions.prepareFromData(data, { mode: 'create' })`, or fork with `session.readonlyView().fork(childId, { at })`.
6. Confirm by creating an agent, restarting, resuming its Session ID, and forking it.
