# Agent Note: Deleting stored Sessions independently of Workspace removal

Status: proposed

English | [中文](2026-07-24-session-deletion.zh.md)

## Problem

[Removing a Workspace](../../implemented/architecture/2026-07-24-domain-kv-storage-and-workspace.md) preserves its Sessions. Permanently deleting a Session needs an explicit operation with rules for live writers, descendants, historical generations and derived indexes.

## Proposal

Introduce a separately confirmed `session.delete` operation backed by `SessionPersistence.delete(id)`. Serialize it with writes for that id. Reject an unknown target, cancel an unmaterialized creation intent, and make a successfully deleted id unavailable to subsequent reads. A new `session-persistence/deleted` notification would let derived indexes discard their entries after commit. An interrupted notification must be recoverable by rebuilding the index.

Refuse deletion before writing if any target is live. The caller must stop work separately. Reject a non-leaf unless the caller explicitly requests recursion. Determine descendants from durable parent relationships, accounting for [independent forks](../../implemented/architecture/2026-10-23-independent-session-forks.md). Delete leaves first so an interrupted operation can resume without leaving a dangling parent. Skip already removed descendants on retry and stop on other failures.

## Alternatives considered

**Cascade when removing a Workspace.** Removing a registration is reversible without losing a conversation. It cannot serve as confirmation of destructive deletion.

**Cancel running work inside persistence.** That couples a storage operation to the Agent runtime and cannot establish that a different process released its writer.

## Acceptance criteria

- Cover unknown ids, pending creation, id reuse, concurrent appends, active writers, recursive ordering, interrupted retries and index recovery for each supported backend.
- Specify authorization, cross-process exclusion and treatment of [committed generations](../../../../docs/session-format-status.md) before implementing deletion. Ordinary migration and Workspace removal must preserve them.

## Risks

The absence of a local Agent does not exclude a remote writer. Removing only the latest generation could expose an older one. The proposal leaves physical deletion pending an explicit retention decision.
