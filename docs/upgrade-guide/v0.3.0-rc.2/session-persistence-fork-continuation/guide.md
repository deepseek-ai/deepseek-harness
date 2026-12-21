---
kind: upgrade-guide
description: "`SessionPersistence.create` takes a fork's own events as `parentSource.continuation`, and every backend reads the inherited prefix from the parent's stored log."
---

# Fork storage takes a continuation, not the complete child log

English | [中文](guide.zh.md)

## Change

In 0.3.0-rc.2, `SessionPersistence.create(header, { parentSource })` took `parentSource.events`: the complete child log from seq 0. The SQLite backend ignored the first `endSeq` events and shared the parent's stored prefix. The JSONL backend wrote the supplied events without reading the parent, so it accepted a missing parent and a prefix longer than the parent stored.

The next release replaces that field:

- `parentSource` is `{ sessionId, endSeq, continuation }`. `continuation` holds the child's own events, contiguous from seq `endSeq`; the caller passes no inherited event.
- Both backends wait for an open writer of the parent to store its accepted events, then require the parent to exist with at least `endSeq` stored events. A missing parent rejects with `SessionPersistenceNotFoundError`, and a short parent with `HarnessError` code `SESSION_FORK_PREFIX_NOT_PERSISTED`. JSONL now copies the prefix from the parent's stored log, so a parent whose log it cannot read rejects creation.
- For a seeded header, `inheritedEventCount` must equal `endSeq`; any other value rejects with `HarnessError` code `SESSION_FORK_INHERITED_COUNT_MISMATCH` before the parent is read. A child can no longer count an event its parent never stored, such as an interrupted-turn closer a read added in memory, as inherited.

Callers of `ctx.agents.create({ seed, parentSource, inheritedEventCount })` keep their request fields: `parentSource` there is still `{ sessionId, endSeq }`. The first `endSeq` seed events must equal the parent's stored prefix, because the backend takes that prefix from storage and not from the seed.

Stored Sessions and their formats are unchanged. A custom persistence backend must follow the new rule.

## Migration

1. In code that calls `SessionPersistence.create` with `parentSource`, replace `events: log` with `continuation: log.slice(endSeq)`.
2. In code that calls `ctx.agents.create` or `SessionDataService.create` with `parentSource`, pass `inheritedEventCount` equal to `parentSource.endSeq`, and choose `endSeq` no greater than the parent's stored event count. For a parent read without resuming it, that count is `persistedEventCount`.
3. In a custom `SessionPersistence` backend, read `parentSource.continuation`, call `checkForkSource` from `@deepseek-ai/dsh-session-persistence` before any storage access and raise its message with code `SESSION_FORK_INHERITED_COUNT_MISMATCH`, wait for an open parent writer, and reject a missing or short parent with the two errors above.
4. Confirm the migration: create a fork, reopen the child for reading, and check that its first `endSeq` events equal the parent's and the following events equal the continuation. Then name a parent that does not exist and check that creation rejects and no child is stored.
