# Agent Note: Enforce weighted approval with a required team review

Status: implemented

English | [中文](2026-11-18-weighted-approval-as-review.zh.md)

## Problem

A pending commit status makes waiting for reviewers look like unfinished CI. An ordinary one-approval requirement cannot enforce a weighted score: it accepts a review worth one point when the policy requires two.

## Decision

GitHub ruleset `27532727` requires one approval from team `20755048` for all files on covered branches. Its only member is `deepseek-ai-harness`. The [approval publisher](../../../../.github/workflows/weighted-approval-machine.yml) evaluates the score and submits a native review as that account for the evaluated commit. When the policy is unmet on a ready PR, the approval App explains the remaining requirements in a conversation comment. Neither publisher account can contribute points or delegate them.

Ruleset `20925054` does not require the `weighted approval` commit status. The workflows publish neither that status nor the `weighted approval decision` check run. Delegation still needs its own writer: the [delegation workflow](../../../../.github/workflows/weighted-approval.yml) dismisses superseded human reviews, requests reviewers, and calls the native publisher after a confirmed dismissal. See the [approval policy](../../../../.github/review-ownership/README.md) for scoring, credentials, and recovery.

## Verification

Check the required team and its membership in GitHub, not just the approval count. A current machine approval has state `APPROVED`, user ID `359032549`, and a `commit_id` equal to the PR head. A successful Actions job is not evidence of such a review.

## Alternatives considered

**Keep a required commit status or custom check run.** This would report the same decision twice. The [earlier status decision](../../archived/process/2026-10-20-weighted-approval-status-gate-with-check-run-label.md) also records why check-run association was unreliable for this purpose.

**Have the GitHub App submit the required review.** An App installation cannot join the required team. Its installation token can write the explanatory comment, but the approval must come from the machine account. The review credential belongs only in the protected environment, not in a repository secret that branch workflows could read.

## Consequences

Reviewers can distinguish waiting for approval from waiting for CI. Historical status and check entries can remain visible, and GitHub Actions still lists workflow jobs. The machine account cannot approve its own PRs, so it must not author PRs against branches covered by the team rule.

The publisher rechecks the head before submitting a review and attempts to retract its marked approvals after a scoring failure. Missed events, setup or credential failures, and failed dismissals can still leave an earlier approval in place. Inspect the reviewed commit and re-evaluate the current head rather than relying on the aggregate review decision.
