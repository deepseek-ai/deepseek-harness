# Agent Note: Loop replay and scheduled race testing

Status: proposed

English | [中文](2026-06-11-deterministic-and-stress-testing.zh.md)

## Problem

[Recorded scenarios](../../../../docs/testing.md) cover selected Session histories. A loop test can exercise a new event ordering without comparing the resulting conversation with a fresh replay. A single execution can also miss ordering-dependent inbox failures.

## Proposal

After each loop test, replay its committed log into a fresh Session and compare `deriveMessages()` with the original. Preserve the original failure if teardown and replay both fail.

Run the loop and inbox suites nightly with shuffled test order and repeated runs. Record the seed and iteration of each failure for reproduction. Follow the [CI reliability guidance](../../../skills/dsh-ci-test-reliability/SKILL.md) on observable synchronization and deterministic regression tests.

## Alternatives considered

**Ban every `setTimeout` in tests.** A timer can be the behavior under test or a failure deadline. A blanket ban cannot tell those uses from a sleep that guesses when a dependency is ready.

**Rely exclusively on recorded scenarios.** They verify specific transcripts. A shared replay check also covers new histories produced by unit tests.

## Acceptance criteria

- A deliberately divergent replay fails through the shared loop fixture.
- The scheduled job reports each failure, including its seed and iteration, even when later runs pass.

## Risks

Replay adds cost to every loop test. Repeated runs can expose a race without isolating it. Each failure still needs a deterministic regression.
