---
description: "Prerequisite mounting, production AgentLoop drivers, explicit Agent stubs, and Session fixtures for tests."
kind: "package-library"
---

# @deepseek-ai/dsh-agent-loop-testkit

English | [中文](README.zh.md)

## Summary

Use `dsh-agent-loop-testkit` to give AgentLoop tests the standard prerequisites and a production loop driver without repeating setup. The harness creates real Agents and exposes Inbox input claiming for tests of durable events, recovery, notifications, and claim behavior. Session fixtures additionally provide a writable log, Store preparation, a Store-published live Session, and decoded-log replay without an AgentLoop. For consumer tests that need only queue editing, choose the process-local Inbox stub; choose the fail-fast Inbox when pending input must never be touched. Tests still own adapters, optional plugins, load order, and context disposal, and the package adds no model-visible behavior.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Consumer-only tests with structural Agent stubs can use `provideWorkingDirectoryFixture(ctx, defaultDirectory?)`. It supplies directory values without validating paths, changing directories, or recording events. Tests of directory behavior use `mountAgentLoopTestDependencies(ctx, { workingDirectory: true })` and real temporary directories.

This package gives an AgentLoop test a working service topology and keeps the choice between production Inbox behavior and a structural stub explicit.

### Drive a production Agent

When the test already mounts AgentLoop, use `createTestAgent(ctx, sessionId, agentOptions?, meta?)` to create an Agent owned by the test context. Use `ctx.agents.create()` directly when the test needs to dispose the handle earlier.

Use `mountAgentLoopTestHarness()` when the test covers durable Inbox events, projection recovery or validation, live Inbox notifications, or loop-driver claims. Mount any load-order-sensitive consumers after the prerequisites and before creating the Agent. The context owns the loop and every Agent returned by the harness.

```ts
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'

const ctx = new Context()

await mountAgentLoopTestDependencies(ctx)
// Register the test adapter and any load-order-sensitive plugins here.
const harness = await mountAgentLoopTestHarness(ctx)
const agent = await harness.create(brandString<SessionId>('test-agent'))
declare const message: UserMessage

agent.inbox.append('next-turn', message)
const admitted = harness.claim(agent, 'next-turn', 1)
```

The dependency helper forwards system-prompt and tool-registry configuration through `options` and provides no test defaults beyond those services' own defaults. A plugin-load failure rejects the helper call; services activated earlier in the sequence remain context-owned and unwind when the context is disposed.

The dependency helper mounts the persisted SessionData service, so Agents store their events through a persistence backend that the test mounts and stay in memory without one. A test that composes its own topology without storage can mount `MemorySessionDataService` to provide `ctx.sessionData`. It creates array-backed data that keeps every event in memory and rejects every open with `SessionPersistenceNotFoundError`, because no stored Session exists. `replayDecodedLog({ header, events, inheritedEventCount, eventState }, { checkpoint? })` is its synchronous restore counterpart: it validates an already-decoded stored log under the supplied aliasing state and returns independent writable memory data without performing I/O; the caller then uses `Session.fromData(data, { mode: 'restore' })`. Its `checkpoint` rows seed the State Map cells of the replayed data, as a read open seeds them from the projection cache: a row is used when its key is live at the row's `stateVersion`, its state passes the `stateSchema`, its seq does not pass the log end, and the transition folds it to the log end; any other key folds from `init` over the whole log on its first read. A registered state is read with `data.getState(key)`. `checkpointRowsOf(ctx, subject)` encodes the persisted states of a Session or its data as the `{ver, seq, val}` rows the projection cache writes (`ctx` is unused), and `restoreCheckpoint(ctx, rows, log)` replays a complete decoded log from such rows through the mounted Memory provider and returns the projection `snapshot` and the refreshed `checkpoint` rows at the log end, so a test can check that a checkpoint plus its suffix equals a full replay; a restored state the unit's `viewSchema` rejects throws from that snapshot read. `snapshotEvents()` returns a frozen snapshot and `readEvents()` is available. Array data supports no `fork` and rejects it with `SESSION_DATA_SERVICE_UNAVAILABLE`, and without a write handle `flush()` and `close()` are no-ops.

```ts
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const ctx = new Context()
await ctx.plugin(MemorySessionDataService)
```

### Prepare Session fixtures

Use these helpers when a test needs a Session object but not a running AgentLoop. They are test fixtures only: they register no product behavior and leave model requests unchanged. `createUnpublishedSession` and `replaySessionFixture` require the calling test to mount `MemorySessionDataService` as `ctx.sessionData` and write nothing to disk. `createLiveSession` uses the provider mounted by the caller; when that provider has a real storage backend, seed events and constructor markers flushed before publication and later live events are persisted through it, so the test owns isolation and cleanup of that storage.

`createUnpublishedSession(ctx, { id, meta?, header?, seed?, inheritedEventCount?, projections? })` builds a concrete `Session` from a new log created by `ctx.sessionData`, which must be the `MemorySessionDataService` this test mounted as `ctx.sessionData`. `createDetachedSession(ctx, options)` takes the same options and builds the same unentered `Session` over data of whichever `sessionData` service the test mounts, as the agent loop creates data: the persisted service keeps it in memory without a persistence backend, and with one it stores the header and seed and the calling fiber closes the write handle at unload. Use it where the test's own provider is not the Memory one. That provider keeps no Session state, handles, or counters; every call validates its own inputs and returns an independent writable log. `append` works synchronously, `surface` and `deriveMessages()` expose the derived history, and seed events replay as they do for any new Session. The fixture holds no provider or cache, creates no Context or plugin, never enters a Store, and publishes no `session/*` event. Without `header`, the storage metadata is synthesized from `id` and `meta`; an explicit `header` is borrowed storage metadata that must carry the same `id`, and `meta` is then ignored. Use it for unit and projection tests that only need a log.

`createLiveSession(ctx, { id, seed?, meta?, inheritedEventCount? })` creates data through `ctx.sessionData` and publishes the Session into `ctx.sessions` with the Store's own enter and announce steps, inside an effect owned by the calling fiber. `id` is a required branded, descriptive name that the test chooses; there is no counter and no generated `session-<n>` naming. `ctx` must already have a mounted `SessionStore` and `sessionData` provider. The helper uses the provider mounted by the test as is, including `MemorySessionDataService`, the persisted service from `mountAgentLoopTestDependencies`, or a service wired to a real backend; it never installs or replaces a Context service. A Store-only test setup must mount its chosen provider explicitly and fails fast otherwise. The call resolves after `session/created` completed, and the returned Session accepts appends that publish `session/event`. Disposing the owning fiber closes the data handle and removes the Session with `session/disposed`. The lifecycle effect is registered before the first await, so unload during creation waits for the in-flight work, releases acquired data, and rejects the caller without entering or announcing the Session. If creation fails, nothing stays in the Store; a throwing `session/created` listener rolls back the entry and its data handle.

`replaySessionFixture(ctx, { id, events, header, inheritedEventCount, eventState, projections? })` synchronously restores an already-decoded stored log using the `MemorySessionDataService` mounted by this test as `ctx.sessionData`. The provider's `replayDecodedLog` validates and adopts the values exactly as a restored Session does; this fixture keeps no provider of its own and never constructs the backing data implementation itself. It appends the usual resume marker unless the log already ends with one, and performs no I/O and no publication. Use it in storage-backend and format-migration tests that already own decoded events; tests of the real stored-Session path should mount a persistence backend and use `ctx.sessionData.open`.

`prepareStoredSession(ctx, data, { mode })` forwards writable Session data to the Store mounted as `ctx.sessions` through the public `prepare` operation and returns the Store-owned Session before enter and announce. It does not flush data, publish the Session, or take ownership of the data; the caller keeps those lifecycle steps and failure cleanup. Use it when a test exercises Store preparation directly: `createLiveSession` uses it for its preparation step, and tests over opened or created data call it before their own publish or release sequence.

```ts
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const ctx = new Context()
await ctx.plugin(MemorySessionDataService)

const draft = await createUnpublishedSession(ctx, { id: SessionId('draft') })
draft.append('turn/start', { turn: 1 })

await ctx.plugin(SessionStore)
const live = await createLiveSession(ctx, { id: SessionId('live') })
live.append('turn/start', { turn: 1 })
```

### Build a structural Agent stub

Use `createInboxStub()` when the test subject needs mutable pending lists but does not exercise durability, projection validation, live Inbox notifications, or the driver's claim policy. The stub implements the public queue operations with two process-local arrays and never writes to a Session. Use `unsupportedInbox()` when the test subject must not touch pending input; every mutation throws at the first unexpected dependency. Use `unsupportedModel()` when the test does not read or change model selection; all its operations throw.

```ts
import { createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'

const agent = {
  // ...
  inbox: createInboxStub(),
  model: unsupportedModel(),
}
```

With `AgentRegistry` mounted, `await registerTestAgent(ctx, agent)` publishes a fixture implementing the full runtime `Agent` interface with source `startup` and waits for its serial `agent/created` listeners. Calling the returned disposer or disposing the calling scope removes the Agent from the registry. `await registerScopedAgent(ctx, session)` builds and registers such a fixture over one Session, with a `ctx` that carries the Agent's own scope, so a registration through it, such as a tool restriction, applies to that Agent alone. `await scopedAgent(ctx, session)` builds the same fixture without registering it, for a caller that enters and announces the Agent itself.

### When to use it

Use the dependency and loop helpers for tests whose subject is production loop or durable Inbox behavior. Use the structural stub for consumer-domain tests that only need queue editing. Mount dependencies directly when a test probes service injection failures or partial topologies, because the helper hides exactly the wiring those tests must control.

### What can go wrong

The harness mounts no LLM adapter. Register an adapter before sending work that would start a model request. Dispose the owning context after every test so Agents reach quiescence and their scoped registrations unwind.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design of the test utilities; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design

`mountAgentLoopTestDependencies` mounts seven service plugins in a fixed dependency order — LLM, session, persisted SessionData, session-projection registry, system-prompt registry, tool registry, then agent registry — and stops before `AgentLoop`, so the caller controls loop load order. `mountAgentLoopTestHarness` mounts the public production plugin, creates Agents through its service, and exposes the production driver's claim operation without exporting the loop's concrete Inbox class or projection definition. [`src/inbox.ts`](src/inbox.ts) contains only the process-local mutable stub and the fail-fast unsupported placeholder; it owns no projection or durable event implementation. The mounting and driver implementation lives in [`src/index.ts`](src/index.ts). [`src/session-fixtures.ts`](src/session-fixtures.ts) delegates to the Memory provider, the Store lifecycle, and restored-log adoption without adding product behavior.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level behavior is not enough. They move from the loop to the services the helper mounts and the tests that use it.

- [Agent loop package](../../core/agent-loop/README.md) — the concrete loop this helper mounts for production behavior.
- [Session package](../../core/session/README.md) — the durable event log used by production Inbox behavior.
- [LLM package](../../llm/llm/README.md) — the LLM runtime and adapter interface the helper prepares.
- [Testing policy](../../../docs/testing.md) — the coverage tiers these tests serve.
- [Test-support group map](../README.md) — sibling harnesses and support packages.

-----

<a id="model-experience"></a>
## Model Experience

None, as these test-only utilities neither assemble nor modify model requests.

#### KV Cache effect

None; the package itself sends no provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the utilities do not share. They are current package constraints, not a task backlog.

- **Only the mandatory prerequisite spine is shared** — adapters, optional plugins, scenario-specific load order, and context teardown remain caller-owned.
- **The production harness has no adapter default** — tests that start the loop must register the route they exercise.
- **The mutable Inbox stub is process-local only** — use a harness-created Agent whenever durable events, projection recovery or validation, live notifications, or claim policy matter.
- **The unsupported Inbox accepts no mutations** — use the mutable stub or a harness-created Agent whenever pending input is part of the test subject.
- **Session fixtures stay outside product flows** — `createUnpublishedSession` never publishes, `createLiveSession` modifies no Context services and mounts no AgentLoop or persistence backend of its own, `prepareStoredSession` leaves entering, announcing, and data cleanup to the caller, and `replaySessionFixture` reads no storage.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
