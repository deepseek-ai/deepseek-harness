# Agent Note: PR CI job concurrency ceiling

Status: implemented

English | [中文](2026-12-02-pr-ci-job-concurrency.zh.md)

## Problem

Pull-request checks queued independent jobs behind serialization introduced for resource planning rather than for data dependencies. The `node-compat` matrix allowed one leg at a time and waited for `publisher-isolated`; both publisher smokes were serialized by `max-parallel: 1`; and `windows-build` waited for `windows-publisher`. None of those edges carries an artifact or result into the dependent job. The Windows coverage split added a second shard lane under that layout, raising the planned peak to seventeen and increasing the queue delay. [ci-workflow.spec.ts](../../../../scripts/ci-workflow.spec.ts) owns the planned worker-job peak, but that guard is not a GitHub Actions scheduler; GitHub and Blacksmith runner availability remains outside repository control.

## Decision

The [workflow test](../../../../scripts/ci-workflow.spec.ts) budgets up to 23 concurrent worker jobs for the three required PR workflows with Blacksmith Linux and 22 on other Linux pools. Three 8-vCPU coverage workers on Blacksmith use 24 vCPUs in total, down from 32 on two 16-vCPU workers. The extra job keeps the report close to its original completion time. In two paired trials (run 52507425642), three 8-vCPU workers delivered the report 145 seconds sooner on average than two at an estimated additional cost of $0.04 per report. The [fallback pools](2026-07-26-ci-failover-runbook.md) keep their existing concurrency.

The third benchmark job checks the macOS and Windows layouts of the [transcript restyle benchmark](../testing/2026-12-26-transcript-restyle-counts.md) on a standard hosted runner. It starts after the build releases its runner and shortens the longest Linux job by the 200 seconds those layouts take.

Concurrency-only serialization is removed from [ci.yml](../../../../.github/workflows/ci.yml) and [ci-windows.yml](../../../../.github/workflows/ci-windows.yml):

- `publisher-isolated` sets `max-parallel: 2`, so its Linux and macOS smokes start together.
- `node-compat` sets `max-parallel: 2` and no longer needs `publisher-isolated`, so both supported Node versions start with the other lanes.
- `windows-build` no longer needs `windows-publisher`; the required `windows checks passed` verdict still needs both.

Keep dependencies that transfer artifacts or determine the verdict. Linux consumers need the [build output](../../../../docs/development.md#typescript-project-layout), Python builds need the plan and SDK wheel, and coverage reports need their shards. The Windows verdict waits for the publisher, build, coverage shards, coverage report and native tests. The [compiler decision](2026-11-28-typescript-7-native-compiler.md) describes the cost of the second type check. [Benchmark requirements](../../../../benchmarks/AGENTS.md) apply independently of the worker ceiling.

The peak covers full validation. [Draft pull requests](../../../../docs/development.md) defer coverage, web snapshots and Windows diagnostics to reduce repeated work. Benchmarks and Python checks retain early feedback on performance and runtime packaging. GitHub can count skipped jobs as successful, so draft verdicts never use the required Linux or Windows check names. A retry can include only failed jobs and their dependents. The attempt number permits deferred work but cannot establish that every job ran. The ready event therefore starts both full workflows even after a draft rerun. Converting back to draft leaves the current run alone to avoid repeating unchanged work.

## Alternatives considered

**Keep the serial edges and only raise the guard.** Rejected because the guard is inert at runtime; the queued jobs would still wait for independent jobs to finish.

**Remove every `needs` edge.** Rejected because artifact and plan dependencies carry required inputs; only edges without data were removed.

**Raise the GitHub or Blacksmith runner-concurrency allocation.** Not repository state, and it does not remove dependencies that hide independent work. It remains a separate operator action for pool saturation.

**Drop the ceiling guard.** Rejected because the guard bounds shared-runner load and makes the workflow topology reviewable.

## Consequences

The [Session upgrade report](../../../../.github/workflows/session-upgrades.yml) can add one Linux worker on pull requests that touch the catalog or its reader. Including that job, the planned peak is 24 with Blacksmith Linux and 23 on the other Linux pools. One runner builds the submitted head and runs four independent cases at a time so the report can publish failed upgrades without making the release checks depend on it.

Independent publish, compatibility, build, and Windows jobs start together, so the check list no longer waits on concurrency-only dependencies. Further additions must update the test calculation and shared-resource rationale. Necessary queues remain for artifact consumers, Python plan and wheel stages, coverage reports, and required verdicts. Queueing caused by actual runner availability is not changed by repository workflow edits.
