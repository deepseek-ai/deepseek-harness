# Agent Note: Blocking question deadlines

Status: implemented

English | [中文](2026-12-15-blocking-question-deadlines.zh.md)

## Problem

An unattended Computer Use approval can block a Turn indefinitely. A foreground question already has a timer, but its answer remains valid after the agent continues. An expired approval must reject late answers.

## Decision

The [question service](../../../../packages/interaction/user-questions/README.md) owns a separate deadline for blocking requests. The Host checks expiry on answers and holds even when its timer callback runs late. A Client can observe the deadline without changing it. A hold disables expiry for every tab while leaving the authorization decision pending.

## Alternatives considered

**A shared timer with a policy flag.** Foreground questions pause while a Client claims them and resume after disconnect. Mixing that rule with a permanent hold allows a Client to suppress foreground progress after it disconnects. Separate operations keep those lifetimes independent.

**Client-side expiry.** A suspended tab or an answerer without a countdown could leave a request open indefinitely.

## Consequences

The Host maintains two timer implementations. Existing timed questions retain their claim protocol and late replies. Blocking requests require an owner-only stream and hold operation, and need no durable state. A timeout records no permission decision.
