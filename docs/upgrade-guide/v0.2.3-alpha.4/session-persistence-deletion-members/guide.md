---
kind: upgrade-guide
description: "SessionPersistence gains three abstract members, so a third-party persistence backend no longer compiles or loads until it implements them."
---

# Persistence backends implement the session deletion members

English | [中文](guide.zh.md)

## Change

The abstract `SessionPersistence` class in `@deepseek-ai/dsh-session-persistence` now declares three more abstract members that every backend implements:

- `capabilities()` returns `{ delete: boolean }`, whether the backend can delete a stored session.
- `isWriteHeldElsewhere(id, options?)` resolves whether another process holds the session's write lock at that moment, without keeping any lock.
- `reserveDeletion(id, options?)` takes and keeps the session's write lock and resolves a `SessionDeletionReservation` with `delete()` and `release()`.

The shipped JSONL backend supports deletion, and the SQLite backend reports `delete: false`. Affected are third-party packages that subclass `SessionPersistence`, including test doubles: TypeScript rejects the subclass, and code that calls these members on a backend that lacks them fails at runtime. Consumers that only call `create`, `open`, `stat`, `list`, and `flush` are unaffected.

## Migration

1. In each class that extends `SessionPersistence`, add the three members. A backend that cannot delete a session reports `{ delete: false }` from `capabilities()` and rejects `reserveDeletion` with a `HarnessError` coded `SESSION_DELETE_UNSUPPORTED`. `isWriteHeldElsewhere` answers `false` for write ownership held by the calling process and for an absent session, and otherwise reports whether another process holds the session's write ownership; a backend without cross-process ownership answers `false`.
2. A backend that supports deletion follows the contract documented on [`SessionPersistence.reserveDeletion`](../../../../packages/session/session-persistence/src/index.ts) and in the [Session deletion](../../../subsystems/persistence.md#session-deletion) section: while a reservation is held, refuse every write open and `create` of a stored id in every process and of an id with no stored history within the holding process, keep reads working, and after `delete()` make `stat` return `undefined`, omit the session from `list`, and make `open` throw `SessionPersistenceNotFoundError`.
3. Run your TypeScript build. It compiles once every subclass declares the members, and `capabilities()` on a mounted backend returns the value you chose.
