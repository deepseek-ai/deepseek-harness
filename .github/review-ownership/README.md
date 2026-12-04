# Pull-request approval policy

## Summary

On branches covered by ruleset `27532727`, GitHub requires one approval from team `20755048` for all files. Its only member, `deepseek-ai-harness`, approves the evaluated commit when the weighted score reaches two points, the PR is ready, and no eligible reviewer has an outstanding change request. Do not use the machine account to author PRs on these branches: GitHub does not allow self-approval, and another account cannot satisfy the team requirement.

Ruleset `20925054` does not require the `weighted approval` commit status. The approval workflows publish neither that status nor the `weighted approval decision` check run. Existing statuses and check runs remain attached to evaluated commits. Open PRs continue to display those entries on their current heads until a push changes the head commit. A native approval without a new push does not update those entries: `gh pr checks` can still report the old status as pending and the old check as failed. No deployment step neutralizes or deletes them. GitHub Actions still lists workflow jobs in Checks; a successful job does not count as a review.

## Table of Contents

- [Approval scoring](#approval-scoring)
- [Delegating points](#delegating-points)
- [Native review and status comment](#native-review-and-status-comment)
- [Security](#security)
- [Verification and recovery](#verification-and-recovery)

## Approval scoring

The [scoring policy](approval-policy.json) lists two-point reviewers; other reviewers start at one point. Only an effective `APPROVED` review from an account with current `write` or `admin` permission contributes. An effective `CHANGES_REQUESTED` from an eligible reviewer blocks approval regardless of points. A dismissal clears that reviewer's standing decision; a pending or comment-only review does not replace it. The PR author, approval App bot, and machine publisher cannot contribute reviewer points.

A one-point reviewer receives `min(2, 1 + 4 × ownedLines / totalLines)` points. The [classifier](blame-production.py) counts changed or deleted old production-code lines, not additions, blank lines, comments, documentation, or tests. Eligible paths contain `src/` under `packages/`, `apps/`, `python/`, or `native/`, or belong to `apps/desktop/renderer/`, `packages/experimental/code-runtime-python/py/`, `python/sdk-runtime/runtime-bootstrap.mjs`, or `packages/experimental/webworker-packer/bin.js`. The classifier accepts supported source extensions and excludes test, fixture, snapshot, documentation, vendor, generated, and build-output paths. Attribution uses Git blame at the merge base of the current base and evaluated head. Owning 12.5% of the counted lines gives 1.5 points; 25% or more gives two. No counted lines means no increase.

Separately, the author receives `min(100, mergedPRCount) × 11 / 1000` points for their other merged PRs in this repository, matched by immutable author account ID. The exception is `@turtle2099`, who receives a fixed 0.2 points. Author credit cannot satisfy the threshold alone or be delegated. The publisher skips a history lookup when reviewer points already suffice or a draft or change request blocks approval. It measures ownership only when needed and uses unrounded scores for the decision (tolerance: `1e-12` points).

## Delegating points

Post `/delegate @username` as the entire text of a PR conversation comment. Both participants need write or admin permission; neither may be the PR author or a publisher account. Your points count only while the recipient has an effective approval. You transfer your own weight, not points delegated to you. Other reviewers' change requests still block approval.

The newest surviving eligible command wins, in comment creation order. Editing or deleting a command recomputes delegation; deleting the latest command can restore an earlier one. An edited command counts only if GitHub identifies its author as its latest editor. A subsequent submitted review, including a comment-only review, reclaims your points; a pending review does not. GitHub's inline “Add single comment” submits a comment-only review and therefore also reclaims your points. Dismissing a review that reclaimed your points does not restore the delegation; post a new command to delegate again. If the recipient's approval is dismissed or replaced by a change request, your delegated points stop counting, but the delegation remains active for their next effective approval. You can also post `/delegate @your-own-username` to cancel. Quoted commands, review bodies, and inline comments are not delegation commands.

On ready PRs the [delegation workflow](../workflows/weighted-approval.yml) dismisses the sender's superseded approvals and change requests, then requests review from recipients who have not already approved or been requested. It leaves other review requests alone. A dismissal failure stops new requests; a request failure is logged and can be retried on the next evaluation. A confirmed dismissal triggers native re-evaluation even if a later step fails. This workflow does not calculate or publish an approval score.

## Native review and status comment

The [native publisher](../workflows/weighted-approval-machine.yml) reacts to open, reopen, head updates, base-branch changes, draft transitions, and submitted or dismissed reviews via the [review-event workflow](../workflows/weighted-approval-review-event.yml). It also reacts when a conversation comment's current or previous text contains `/delegate`, except for the approval App's own comments. Title, description, and review-body edits alone do not change the score. Production uses `DSH_APPROVAL_REVIEW_SCOPE=all`; an unset variable disables native publication and a canonical decimal PR number restricts it to that PR. Changing the variable does not change GitHub's team requirement.

| Evaluated state | What appears on the PR |
| --- | --- |
| Ready and policy met | `deepseek-ai-harness` approves the evaluated head unless its latest marked review already approves that commit. The publisher removes the status comment after confirming approval. |
| Ready but below threshold or blocked | The publisher dismisses its marked approvals. `dsh-weighted-approval[bot]` creates or updates a conversation comment with the score, missing points and blocking or outstanding reviews. |
| Draft | The publisher dismisses its marked approvals and removes the status comment. |

The publisher recognizes its conversation comment by the App bot's numeric user ID (`345756341`) and the first-line marker `<!-- weighted-approval -->`. A copied marker does not give another account ownership. Before any comment write, the publisher requires `COMMENT_TOKEN` and `COMMENT_APP_SLUG` from the same mint and rejects a slug other than `dsh-weighted-approval`. Before submitting a review, the publisher rechecks that the PR is open, ready, and at the evaluated head; it verifies the returned review's author, state, and commit.

## Security

Both workflows execute the policy from the trusted default branch, never code checked out from the PR head. They declare `permissions: {}` and use a read-only approval App installation token (`contents: read`, `pull-requests: read`) for checkout and repository reads. Separate App tokens request only `pull-requests: write` for delegation or status-comment mutations. Neither weighted workflow requests `statuses: write` or `checks: write`. This restriction does not revoke permissions from the shared App installation or other workflows using its key. The shared App still grants `statuses: write`; an administrator can remove that grant separately after confirming no remaining consumer needs it. Keep `checks: write`: the [review policy workflow](../workflows/pr-check-after-approve.yml) uses the same App to publish `Policy / Reviewer Check`.

Only the native publisher uses `DSH_APPROVAL_BOT_TOKEN`, the machine user's PAT, to verify its identity and submit or dismiss its marked reviews. Keep the PAT only in the protected `weighted-approval` environment, not in a repository or organization secret accessible to branch workflows. Restrict that environment to deployments from `master`, with no tag rule or administrator bypass. The publisher verifies the account ID and login before the first review write; it does not fall back to the job token. A missing write credential does not authorize another identity to write in its place.

## Verification and recovery

Check the native review, not an old status or the aggregate approval count: the review must be `APPROVED` by user ID `359032549` (`deepseek-ai-harness`) and name the current head in `commit_id`. Neither active ruleset dismisses approvals on push or requires the latest push to be approved. Even without a workflow failure, an earlier approval can remain effective while the new head awaits evaluation. A scoring failure attempts to retract marked approvals, but missed events, setup or credential failures, or a failed dismissal can leave a previous approval in place. For a native publication failure, fix the cause and dispatch the native workflow from the default branch with `pull_number` set to the open PR number. To retry a failed delegation dismissal or reviewer request, rerun the delegation workflow instead. Confirm that the latest evaluation ran for the current head and verify the review’s `commit_id`; the score comment does not identify a commit.

The [review pilot](../../.agents/notes/implemented/process/2026-11-18-weighted-approval-as-review.md) explains the team and credential choices. The [retirement decision](../../.agents/notes/implemented/process/2026-12-03-retire-weighted-approval-checks.md) covers removal of the status and check run and how to restore them.
