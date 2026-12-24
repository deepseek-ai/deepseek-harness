# Agent Note: Domain KV storage and Workspace identity

Status: implemented

English | [中文](2026-07-24-domain-kv-storage-and-workspace.zh.md)

Uniqueness by canonical path, membership validated against Session headers, and removal that deletes only the registration, all below, are superseded by [workspaces that own an environment](2026-12-07-session-environment-profiles.md): a workspace accounts Sessions by id, several workspaces may start in one directory, and deleting a workspace deletes its environment record. The remaining decisions stay active.

## Problem

A Workspace has a durable identity, a directory and an ordered set of Sessions. None of these records belongs to a single Session log. Workspace settings favor readable files while frequently updated records such as projection checkpoints need inexpensive point writes.

## Decision

The [storage hub](../../../../packages/storage/README.md) registers named backends. The domain service chooses the route for each domain, validates loaded records against the owner's schemas and serializes mutations. A missing backend, an unsupported facet, a second open of the same domain or an invalid stored record fails the open. The owner declares which previous versions it can read. [Domain versioning](../../../../docs/subsystems/storage.md#domain-versioning) defines when a write advances the stored version.

A domain exposes a global value and single-key tables. Updates run on the write chain so each update sees prior commits. The domain publishes `domain/changed` only after durability, with the new value for a put and the key for a deletion. A listener failure cannot undo the commit. Disposal drains admitted writes before closing the unit.

The [JSON backend](../../../../packages/storage/storage-json/README.md) atomically replaces one document per unit or per record. The latter layout avoids rewriting unrelated records but an interrupted batch can leave a committed subset. The [SQLite backend](../../../../packages/storage/storage-sqlite/README.md) stores JSON values by key in a shared database and commits batch deletion and any required version change together.

The [Workspace registry](../../../../packages/workspace/workspace/README.md) uses a stable `WorkspaceId`. Canonical paths enforce uniqueness. The registry can bootstrap from persisted Session headers on first use, then validates membership against headers without reading event bodies. A temporarily missing directory does not invalidate the project. A pending mutation marker distinguishes an interrupted create or removal from unexplained disagreement between records and display order.

Removing a registration preserves the directory, Sessions and logs. [Session deletion](../../proposed/architecture/2026-07-24-session-deletion.md) is a separate proposal.

## Alternatives considered

**Reuse Session persistence for KV.** Appending history, repairing interrupted turns and delaying materialization are log concerns. KV owners overwrite records. A future `log` facet needs a consumer that can share medium operations without taking ownership of Session recovery.

**Give each product its own store or merge validation into each backend.** Workspaces and checkpoints would each need routing, validation, ordering and change delivery. Keeping these in the domain layer also lets the two domains select different backends in one process.

**Append JSON records and tombstones, or keep a file per table.** Atomic document replacement avoids log replay, torn-tail repair and compaction. A single file holds the global value and tables together. High write volume can justify a per-record layout or a SQLite route.

**Use one SQLite blob per domain, a database per domain or generated columns per schema.** Whole-domain writes lose efficient point updates. Separate files duplicate database management. Schema-derived columns would couple storage migrations to application records before there is a query that requires them.

**Use the path as identity or derive membership from the working directory.** Symlinks and normalization can change spelling. A directory cannot express membership order or distinguish a deliberately removed registration from an uninitialized registry.

**Include previous values in change events.** Consumers that need a diff can keep their previous view. Retaining every old value adds a cost to every write.

## Consequences

A change notification is local to its process. Cross-process observation needs a revision protocol, and competing writers need medium-specific coordination. Routing changes do not migrate existing data. Composite keys, scoped domains, cross-table transactions and secondary indexes each need a consumer whose access pattern exceeds the single-key model. A directory change alone does not transfer membership.

The shared backend tests cover reopening, version checks and close behavior. Registry and domain tests cover routing, registration disposal, schema failures, ordering and notifications. [Workspace tests](../../../../packages/workspace/workspace/tests/workspace.spec.ts) cover canonical paths, header-based membership, interrupted mutations and metadata-only removal. [Storage root and recovery](../../proposed/architecture/2026-07-28-storage-root-and-derived-medium-recovery.md) tracks the remaining root resolution and derived-data questions.
