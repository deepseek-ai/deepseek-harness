---
kind: upgrade-guide
description: "Session data moves into the new `@deepseek-ai/dsh-session-data` library; sessions are created, resumed, read, and forked through `ctx.sessionData`."
---

# Agent sessions are created, opened, and forked through Session data

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-session` keeps the event and surface definitions and the `Session` and `SessionStore` interfaces. `@deepseek-ai/dsh-session-data` is a library exporting the data interfaces, the array implementation, and the abstract `ctx.sessionData` service (`SessionDataService`). `@deepseek-ai/dsh-session-data-persisted` is the provider plugin, storing each open Session's events through the mounted persistence backend.

Custom `@deepseek-ai/dsh-agent-loop` compositions must mount a `sessionData` provider, or AgentLoop stays unloaded and creation fails. The shipped bundles mount it; it injects neither projections nor persistence and resolves `ctx.sessionPersistence` at call time. Missing stored Sessions still raise `SessionPersistenceNotFoundError`.

These move from `@deepseek-ai/dsh-session` to `@deepseek-ai/dsh-session-data`: `SessionDataService`, `ReadonlySessionData`, `SessionData`, the `SessionData*Options` types, `ArraySessionData`, `ReadonlyArraySessionData`, `appendInheritedSeedMarker`, `buildForkCreation`, `SessionStateDefinition`, and the three `SESSION_DATA_*` codes. `validateSessionLog` stays in `dsh-session-store`.

`Session.readonlyView(): ReadonlySessionData` and `SessionStore.prepareFromData(data, options): Session` join the `dsh-session` interfaces by module augmentation; callers must depend on `@deepseek-ai/dsh-session-data`. Custom `AgentFactory` implementations must add `createFromData`; custom `SessionObservation` objects must add `data: ReadonlySessionData`.

State is read by definition. `evaluateState(definition)` folds a `SessionStateDefinition` from `init` over the log on first read, then applies only appended events, one fold per definition object, with no registration. The Session Store exports `requestHeaderStateDefinition` and `requestContextStateDefinition`, which `Session.requestHeader()` and `Session.requestContext()` evaluate; `foldRequestHeader` is removed. Registered definitions read by key arrive with the projection registry.

`fork(childId, { at, meta })` on Session data creates the seeded child through `ctx.sessionData.create`, so storage receives the complete child log at creation; `ctx.agents.createFromData(data, { mode })` publishes an Agent on it. Array data rejects `fork` with `SESSION_DATA_SERVICE_UNAVAILABLE`.

- **Kernel checkpoint rows are temporarily absent.** No host-only `requestHeader` or `requestContext` projection is registered, so new checkpoint rows omit both; `Session.requestHeader()` and `Session.requestContext()` still recompute them on every Session. They are derived, host-only data with no client-visible or wire surface; cached rows are ignored safely and return once the Store registers the definitions.
- **Validation may report a different first error.** `checkSessionLog` checks headers, envelopes, sequences, and inherited cuts; surface replay now runs afterwards, during construction or `validateSessionLog`, so a log with several invalid points can report a different first error.

## Migration

1. In each `cordis.yml`, patch, or overlay that creates or resumes agents, mount the provider beside `@deepseek-ai/dsh-session-store` and the persistence backend, and add its package to the resolving `package.json`:

   ```yaml
   - id: session-data-persisted
     name: '@deepseek-ai/dsh-session-data-persisted'
   ```

2. With `ctx.plugin`, load `PersistedSessionDataService` after `SessionStore`. Tests can use `mountAgentLoopTestDependencies`; its `MemorySessionDataService` cannot open stored data.
3. Move imports as listed under Change; other `@deepseek-ai/dsh-session` imports stay.
4. Implement `AgentFactory.createFromData`, closing handed-over data on failure and teardown; custom `SessionObservation` objects supply `data`.
5. Build fork-capable Sessions through `ctx.sessionData.create(header)` and `ctx.sessions.prepareFromData(data, { mode: 'create' })`, or fork with `session.readonlyView().fork(childId, { at })`.
6. Replace `foldRequestHeader(events, from)` with `events.reduce<EpochHeader | null>(requestHeaderStateDefinition.apply, from ?? null) ?? undefined`, or read `session.requestHeader()`.
7. Confirm by creating an agent, restarting, resuming the same Session ID, and forking it.
