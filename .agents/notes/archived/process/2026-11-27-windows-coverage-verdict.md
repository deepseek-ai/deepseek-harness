# Agent Note: Require coverage through the Windows verdict

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-27-windows-coverage-verdict.zh.md)

## Problem

Passing the Windows build and native process tests does not establish that each supported file meets its coverage threshold on Windows. A successful required check must not allow a pull request to merge while coverage is pending or after it fails.

## Decision

The [Windows workflow](../../../../.github/workflows/ci-windows.yml) makes both the `windows-coverage` matrix and `windows-coverage-report` direct dependencies of `windows checks passed`. The two shards run the tests; the report merges their results and enforces 100% coverage per file. This supersedes only the coverage exception in the [native Windows CI decision](2026-08-08-native-windows-pull-request-ci.md). The observational steps in the build job still report warnings without failing that job.

## Alternatives considered

**Require each coverage check separately in branch protection.** This also blocks a merge on coverage failure, but ties the ruleset to check names that include the Node version and shard numbers. With one stable verdict, changing these names does not require a ruleset update.

## Consequences

The verdict waits for coverage even when all other required Windows jobs have passed. If either shard fails, the verdict fails even if the report is skipped. If both shards pass but the report rejects a file’s coverage, the verdict also fails. The shard and report logs identify which check failed.
