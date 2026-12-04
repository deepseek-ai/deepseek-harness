# Agent Note: PR CI job concurrency ceiling

Status: implemented

English | [中文](2026-12-02-pr-ci-job-concurrency.zh.md)

## Problem

Pull-request checks queued independent jobs behind serialization introduced for resource planning rather than for data dependencies. The `node-compat` matrix allowed one leg at a time and waited for `publisher-isolated`; both publisher smokes were serialized by `max-parallel: 1`; and `windows-build` waited for `windows-publisher`. None of those edges carries an artifact or result into the dependent job. The Windows coverage split added a second shard lane under that layout, raising the planned peak to seventeen and increasing the queue delay. [ci-workflow.spec.ts](../../../../scripts/ci-workflow.spec.ts) owns the planned worker-job peak, but that guard is not a GitHub Actions scheduler; GitHub and Blacksmith runner availability remains outside repository control.

## Decision

The planned peak in [ci-workflow.spec.ts](../../../../scripts/ci-workflow.spec.ts) rises from seventeen to twenty-one worker jobs. That ceiling counts the two publisher smokes, both compatibility legs, and the Windows build running beside the Windows publisher smoke in the existing phase model.

Concurrency-only serialization is removed from [ci.yml](../../../../.github/workflows/ci.yml) and [ci-windows.yml](../../../../.github/workflows/ci-windows.yml):

- `publisher-isolated` sets `max-parallel: 2`, so its Linux and macOS smokes start together.
- `node-compat` sets `max-parallel: 2` and no longer needs `publisher-isolated`, so both supported Node versions start with the other lanes.
- `windows-build` no longer needs `windows-publisher`; the required `windows checks passed` verdict still needs both.

Data dependencies remain: Linux artifact consumers wait for `build`; the Python runtime build waits for `plan` and `sdk-wheel`; coverage reports wait for their shards; and the Windows verdict waits for publisher, build, and native tests. Required verdicts still require the publisher and compatibility jobs. This note owns the current worker-job ceiling; the [PR artifact typechecks note](2026-10-05-pr-artifact-typechecks.md) records the earlier ceiling and remains active for its artifact-build decision, the [TypeScript 7 compiler note](2026-11-28-typescript-7-native-compiler.md) records the intermediate sixteen-job peak, and the [memory-limited benchmark note](../testing/2026-10-07-memory-limited-benchmarks.md) refers to this ceiling instead of a stale number.

## Alternatives considered

**Keep the serial edges and only raise the guard.** Rejected because the guard is inert at runtime; the queued jobs would still wait for independent jobs to finish.

**Remove every `needs` edge.** Rejected because artifact and plan dependencies carry required inputs; only edges without data were removed.

**Raise the GitHub or Blacksmith runner-concurrency allocation.** Not repository state, and it does not remove dependencies that hide independent work. It remains a separate operator action for pool saturation.

**Drop the ceiling guard.** Rejected because it bounds shared-runner load and makes the workflow topology reviewable; twenty-one is the new planned maximum.

## Consequences

Independent publish, compatibility, build, and Windows jobs start together, so the check list no longer waits on concurrency-only dependencies. The stated maximum active worker jobs rises to twenty-one, and further additions must update the spec formula and shared-resource rationale. Necessary queues remain for artifact consumers, Python plan and wheel stages, coverage reports, and required verdicts. Queueing caused by actual runner availability is not changed by repository workflow edits.
