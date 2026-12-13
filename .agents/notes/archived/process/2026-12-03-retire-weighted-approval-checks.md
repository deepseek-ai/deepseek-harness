# Agent Note: Retire the weighted approval status and check run

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-03-retire-weighted-approval-checks.zh.md)

## Problem

The [machine-review pilot](2026-11-18-weighted-approval-as-review.md) kept the commit status until a required team review could enforce the two-point policy. With the team requirement in force, publishing the score as a commit status and a check run reports the same decision in Checks and makes waiting for reviewers look like unfinished CI.

## Decision

Ruleset `27532727` requires one approval from team `20755048`, whose only member is `deepseek-ai-harness`. Ruleset `20925054` does not require the `weighted approval` status. The workflows publish neither that status nor the `weighted approval decision` check run. The native publisher still submits or dismisses its marked review and explains an unmet policy in a PR comment. The [delegation workflow](../../../../.github/workflows/weighted-approval.yml) still dismisses superseded human reviews, requests reviewers and calls the native publisher after a confirmed dismissal; it does not need `statuses: write` or `checks: write` for these operations.

## Alternatives considered

**Keep the status and check run as advisory results.** Neither enforces the score once the team review is required. Both duplicate the native result and require additional write permissions.

**Delete the delegation workflow.** This would also remove the writer for delegated dismissals and review requests. The native publisher manages its own reviews, not human reviews.

## Consequences

Existing statuses and check runs are not deleted; Actions jobs still appear in Checks. This change does not modify rulesets, team membership or App installation grants. Repositories that still require either entry must establish equivalent enforcement and remove the obsolete requirement before deploying this change. A successful workflow job is not an approval: follow the [approval policy’s verification steps](../../../../.github/review-ownership/README.md#verification-and-recovery) to check both the evaluation of the current head and the latest decisive machine review.

## Rollback

To restore publication, restore the legacy publisher and its scoped App token requests on the trusted default branch. Keep the required team review in force. Before requiring the status again, verify that the intended App can publish pending and final statuses and that each covered open PR has a freshly evaluated status on its current head. Bind the required status to that App, not to any integration; confirm that a below-threshold PR remains blocked before removing the team requirement. Restoring workflow code alone does not change branch protection.
