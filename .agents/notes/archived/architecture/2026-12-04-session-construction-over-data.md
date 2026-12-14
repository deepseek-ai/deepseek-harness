# Agent Note: Session construction consumes Session data

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-04-session-construction-over-data.zh.md)

## Problem

Session construction mixed header and seed validation, storage ownership, fork derivation, and Store publication behind several overlapping entry points. `Session.create` and `Session.fromRestore` built detached instances directly from borrowed or adopted arrays; the Store's construction and fork methods repeated parts of that work and minted ids implicitly. The data service already created, opened, and forked the same material, so callers had two construction models with different validation, ownership, and lifecycle rules. Tests could bypass the provider, and a Store-ready Session could not be built from data without a second construction path.

## Decision

Session data is the sole producer of construction material; `Session` and `SessionStore` consume data.

- `ctx.sessionData.create(id, meta?, options?)` builds the current-format header and creates new or fork data; its `create(header, options?)` overload accepts a complete header instead. `open(id, { mode: 'write' })` opens stored data for writing, and `data.fork(childId, { at, meta? })` creates a writable child through the provider. These operations own header construction, seed validation, format migration, crash repair, and persistent handle acquisition. A fork inherits the source header's `cwd` unless `meta.cwd` overrides it; other metadata stays caller-supplied.
- `Session.fromData(data, options)` is the only public Session constructor. It replays the surface and appends construction markers through the data. It does not enter a Store or take ownership.
- `SessionStore.prepare(data, options)` synchronously constructs an unentered, unannounced Session with the Store's message projections. The caller keeps ownership and ordering: it must flush data before entering and announcing.
- `SessionStore` has no fork or publication method. Forking starts from `ReadonlySessionData.fork`; the resulting child data is handed to `AgentRegistry.createFromData` or published by the caller with `await data.flush()`, `sessions.enter`, and `sessions.announce` under its owning fiber effect.
- `SessionConstructionOptions` is the shared `{ mode: 'create' | 'restore' }` type for `fromData` and `prepare`. Callers choose the mode from how they obtained data: fresh or fork data uses `create`; opened stored data uses `restore`.

### Ownership and failure

`prepare` and `Session.fromData` leave data, handle closing, flush, and durability ordering to the caller. An entered Session belongs to its Store, and the entering owner's fiber effect controls detachment and teardown. Closing and flushing data stay with the AgentLoop transaction or the low-level caller.

### Deliberate exclusions

Session data does not carry a construction mode, lifecycle state, or destination Store. The provider does not infer whether data came from create, open, or fork, and `Session` does not inspect event prefixes to guess it. The caller that acquired the data knows its origin and supplies the explicit mode. Persistence ownership, handle acquisition, and crash repair stay in the data provider; Store ownership, event publication, projections, and fiber lifetime stay in the Store.

## Alternatives considered

**Keep the static factories beside the data path.** They duplicate validation and snapshot logic that providers already own, and they let callers construct Sessions without the data service that owns storage. Rejected.

**Give Session data a mode or construction flag.** Data describes material, not the operation that produced it; storing a mutable lifecycle mode would duplicate caller knowledge and invite disagreement after open, fork, or repair. Rejected in favour of explicit options at each construction call.

**Let `SessionStore` create or publish Sessions.** Store creation would make it a provider selector and couple publication to storage acquisition, while a publication wrapper would still leave data-specific flush and durability ordering with the caller and duplicate each publisher's entry and announcement effect. Rejected; the Store only prepares.

**Keep `SessionStore.fork` with id and boundary defaults.** Fork derivation depends on the provider's parent source and persistent child creation, and implicit boundaries hide the chosen stable event. Fork therefore belongs to data and requires `at`.

## Consequences

- Host extensions construct through data and publish through their owning fiber effect or the Agent Loop; tests use shared fixtures or the same public primitives. The data package must be loaded for the augmented Store method and `Session.readonlyView`.
- Explicit modes, ids, seeds, and fork points replace implicit defaults. Stored logs, headers, events, and persistence format remain unchanged.
- The old constructor acceptance suites are deleted with their APIs; tests of retained engine behavior construct their Sessions over public Session data primitives.
- The externally visible break is documented by the [session construction upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.3/session-construction-data/guide.md).

## Related

- [Session data is a service, and request state is defined over it](2026-12-01-session-data-service.md) owns the data seam and module augmentation.
- [Session definitions and the Session Store are separate packages](2026-12-01-session-definitions-and-session-store.md) owns the interface/class split.
