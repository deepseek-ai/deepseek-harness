---
kind: upgrade-guide
description: "Session construction consumes writable Session data; the legacy static factories and SessionStore creation/fork overloads are removed."
---

# Construct Sessions from Session data

English | [中文](guide.zh.md)

## Change

`Session.create`, `Session.fromRestore`, `SessionStore.create(id, options)`, `SessionStore.prepare(id, options)`, and `SessionStore.fork` are gone, along with their implicit `session-<n>` ids. `CreateSessionOptions`, `PrepareSessionOptions`, `RestoredSessionOptions`, and `SessionForkSource` are removed. Callers must first obtain writable Session data from `ctx.sessionData`.

The remaining construction path consumes `SessionData`:

- `ctx.sessionData.create(id, meta?, options?)` builds the header and creates new data; `create(header, options?)` accepts a complete header built with `buildSessionHeader(id, meta?)`.
- `ctx.sessionData.open(id, { mode: 'write' })` opens stored data; use `mode: 'restore'` when constructing its Session.
- `parentData.fork(childId, { at, meta? })` produces writable child data; `at` is required.
- `ctx.sessions.prepare(data, options)` synchronously builds an unentered, unannounced Session with the store's projections and leaves data ownership to the caller.
- `Session.fromData(data, options)` is the static constructor without a store and leaves ownership to the caller.

Store publication stays explicit: `await data.flush()`, then `enter` and `announce` the Session inside the owning fiber effect; the caller closes data after teardown. Provider subclasses implement the protected `createData(header, options)` hook; the base implements both `create` overloads.

Session files, headers, events, fork lineage fields, and stored data formats are unchanged. Calling only the Agent or Session Controller public operations needs no data-layer changes.

## Migration

Applications normally create and resume Sessions through the Agent Loop (`ctx.agents.create`, `ctx.agents.resume`); use the atomic interfaces below only when embedding the Session layer directly.

1. Build the data before constructing the Session. Replace `Session.create(id, seed, header)` with `ctx.sessionData.create(header, { seed })` and `Session.fromData(data, { mode: 'create' })`; for a live Session use `ctx.sessions.prepare(data, { mode: 'create' })` followed by `await data.flush()` and the enter/announce lifecycle. For seeded creation, build the header with `buildSessionHeader(id, meta)`.
2. Replace restore calls with `await ctx.sessionData.open(id, { mode: 'write' })`, then `Session.fromData(data, { mode: 'restore' })` or `ctx.sessions.prepare(data, { mode: 'restore' })` followed by publication. `Session.fromRestore` has no separate replacement because header, seed validation, and event-state adoption now happen while the provider creates or opens data.
3. Replace `ctx.sessions.fork(source, boundary, childId)` with `source.readonlyView().fork(childId, { at: boundary })`, then hand the child data to `ctx.agents.createFromData` or prepare and publish it with `ctx.sessions.prepare`, `await child.flush()`, `enter`, and `announce`. Pass an explicit boundary; the old method's implicit last-event and minted-id defaults are gone. The fork inherits the source `cwd` unless `meta.cwd` overrides it; other metadata stays caller-supplied.
4. For the low-level lifecycle, use `prepare(data, options)`, `await data.flush()`, `enter(session)`, and `announce(session)` in that order under one owner effect. Keep data ownership with the caller and close it after teardown.
5. Delete uses of the removed option and source types. Header metadata uses `SessionHeaderMeta`; construction mode uses `SessionConstructionOptions`.
6. Programs that call the augmented Store method or `Session.readonlyView` import `@deepseek-ai/dsh-session-data` and declare it as a dependency. Confirm with the type checker that no removed symbol is referenced, then exercise creation, shutdown, resume, and fork in the host.
