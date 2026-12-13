# Agent Note: Render review-area coverage in the weighted approval comment

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-08-review-coverage-in-weighted-approval.zh.md)

## Problem

Review-area coverage lived in the `Policy / Approve Check` job, whose action published `Policy / Reviewer Check`. While files awaited review it showed `action_required`, which GitHub renders as a failed check, and the advisory result duplicated event wiring outside the weighted approval machine. The job had absorbed the review check in place of the head-diff approval check its `MERGE_POLICY_HEAD_DIFF` mode was meant to control, so the approval-allow enforcement for files changed after an approval no longer ran. The machine's status comment also named no reviewers even though the check repository computed them, so a pull request waiting for review had both a failing CI row and a comment that did not say whom to ask.

## Decision

The weighted approval machine runs the check repository's `review` action in a separate read-only `review_coverage` job. The job mints the approval App read token with `contents: read` and `pull-requests: read`, checks out the trusted default branch for its resolver, resolves the target PR from the triggering event, checks out only the head as git data, and calls the action with `publish-check-run: false`. It holds no PAT, environment secret, or write token. Its failure does not skip `evaluate`, which then reports coverage as unavailable.

The action owns the rules, computation, and Markdown rendering. It exposes a single-line `review_result` output with `schemaVersion` 1, `complete`, and `markdown`; the Markdown is localized and contains no `@` mentions. The coverage job is serialized per pull request and passes the resolver's head with the result. The publisher accepts only that version and fields when the head still matches the evaluated pull request, treats a mismatch or anything else as unavailable, strips `@` defensively, and inserts the Markdown without interpreting areas, files, or reviewers. The output contract belongs to the check repository action docs.

Every non-draft evaluation runs the coverage steps; draft events skip its head checkout, Node setup, and action while still removing the status comment. The status comment always includes the weighted score and the current review block; incomplete coverage keeps the comment after the native approval, and missing or mismatched-head results appear as unavailable. Coverage is advisory: it never changes points, blockers, or the approval decision. The evaluate job uses `!cancelled()` so it still runs after a failed or skipped coverage job but not after a cancelled run. The legacy Policy job is restored to the action's `head-diff` mode under `MERGE_POLICY_HEAD_DIFF`: `report` keeps its CI job successful while annotating a failed approval check, `block` fails the job, and `off` skips it. It publishes no review check run, and no new switch controls either reviewer display or the approval check.

## Alternatives considered

**Keep the separate check run and neutralize its icon.** Rejected: a neutral row still duplicates a second workflow and leaves the status comment without the reviewer guidance the machine is expected to provide.

**Gate the native approval on coverage.** Rejected: the weighted points rule alone decides approval; review coverage informs reviewers but does not change merge rules through this workflow.

**Run the action inside the evaluation job.** Rejected: the evaluation job holds the machine PAT and App key; running another repository's action before publishing would let that code alter the publisher or read the PAT.

**Port the review rules and computation into the harness repository.** Rejected: it duplicates the rules and the local rule tooling; the check repository remains the single owner of computation and rendering, and the harness consumes only the versioned envelope.

## Consequences

Review coverage costs a second job with checkout, history fetch, and action time on every evaluation, and the job failure cannot fail the weighted decision. A missing or malformed result shows as unavailable while a comment exists; a successful approval with complete or unavailable coverage removes the status comment. No workflow path calls the check-run API for reviewer coverage, so new evaluations create no `Policy / Reviewer Check` row; old check runs remain on old commits. The restored head-diff job is a normal Actions `Approve Check` check: its failure is visible in Checks, while merge protection still depends on the repository requiring that check. The harness uses a minimal frozen contract; changing `markdown` presentation or review internals does not require harness changes unless the envelope changes version.

## Verification

`pnpm run test:approval-policy` covers result parsing, unavailable and mismatched-head handling, comment rendering without mentions, comment retention after approval, and resolver outputs for every trigger. `scripts/ci-workflow.spec.ts` pins the read-only job's tokens, no PAT, action inputs, output wiring, per-PR concurrency, draft-skipped steps, conditions, `!cancelled()` evaluation, `REVIEW_RESULT_JSON` and head inputs, and the `head-diff` Approve Check with no token mint or check-run permission. The check repository suite covers the action output and `publish-check-run: false`.
