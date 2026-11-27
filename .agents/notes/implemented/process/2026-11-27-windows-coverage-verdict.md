# Agent Note: Require coverage through the Windows verdict

Status: implemented

English | [中文](2026-11-27-windows-coverage-verdict.zh.md)

## Problem

Passing the Windows build and native process tests does not establish that each supported file meets its coverage threshold on Windows. A successful required check must not allow a pull request to merge while coverage is pending or after it fails.

## Decision

The [Windows workflow](../../../../.github/workflows/ci-windows.yml) makes `windows-coverage` a direct dependency of `windows checks passed`. This supersedes only the coverage exception in the [native Windows CI decision](2026-08-08-native-windows-pull-request-ci.md). The observational steps in the build job still report warnings without failing that job.

## Alternatives considered

**Require the coverage job separately in branch protection.** This also blocks a merge on coverage failure, but ties the ruleset to a job name that includes the Node version. When the ruleset requires only the stable verdict for Windows coverage, renaming the coverage job does not require a ruleset change.

## Consequences

The verdict waits for coverage even when all other required Windows jobs have passed. The coverage job retains its own result and logs for diagnosis; its failure also fails the verdict.
