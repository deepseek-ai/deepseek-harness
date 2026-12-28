# Pull-request approval policy

## Summary

On branches covered by ruleset `27532727`, GitHub requires one approval from team `20755048` for all files. Its only member, `deepseek-ai-harness`, approves ready PRs when the weighted score reaches two points, no eligible reviewer has an outstanding change request, all applicable Tech and Product reviews are satisfied, and the Operator of a [shared PR](#shared-pr-author) has approved. A new head does not require a new machine review if the existing approval body still matches. Do not use the machine account to author PRs on these branches: GitHub does not allow self-approval, and another account cannot satisfy the team requirement.

Ruleset `20925054` does not require the `weighted approval` commit status. The weighted approval workflows publish neither that status nor the `weighted approval decision` check run; the machine carries reviewer-area coverage in the same conversation comment. The legacy [Policy workflow](../workflows/pr-check-after-approve.yml) keeps `Policy / Approve Check` as the head-diff approval check: it verifies that files changed after a current approval match the approval allow rules, follows `MERGE_POLICY_HEAD_DIFF` (`off` skips, `report` annotates without failing the job, `block` fails it), and no longer calls the review check or publishes `Policy / Reviewer Check`. The current ruleset does not require `Approve Check`; a failing job blocks merging only after that check is configured as required. Existing statuses and check runs remain attached to evaluated commits. Open PRs continue to display those entries on their current heads until a push changes the head commit. A native approval without a new push does not update those entries: `gh pr checks` can still report the old status as pending and the old check as failed. No deployment step neutralizes or deletes them. GitHub Actions still lists workflow jobs in Checks; a successful job does not count as a review.

## Table of Contents

- [Shared PR author](#shared-pr-author)
- [PR title keywords](#pr-title-keywords)
- [Approval scoring](#approval-scoring)
- [Team approvals](#team-approvals)
- [Delegating points and team approval](#delegating-points-and-team-approval)
- [Native review and status comment](#native-review-and-status-comment)
- [Security](#security)
- [Verification and recovery](#verification-and-recovery)

## Shared PR author

The shared bot `turtle2099` (user ID `324794412`) opens PRs for different people. Put one plain line such as `Operator: @login` or `Operator： @login` at the top of the PR description. Both forms ignore case. The [PR template](../pull_request_template.md) can keep its opening HTML comment. Put the declaration before code fences and HTML blocks. Other accounts’ PRs ignore it.

The Operator must be a GitHub user distinct from the shared bot and approval publisher. An edited description passes verification only if GitHub identifies the bot as its latest editor. GitHub can identify the editor, but only the bot knows who operated it. A wrong declaration could let the actual Operator’s own approval count. Check the name before review.

After another account, including the Operator’s, edits the description, verification fails even when the edit leaves the declaration unchanged, because the workflows’ [read-only tokens](#security) lack the `issues` permission that GitHub requires for reading earlier revisions. If verification fails, have the bot save the correct description again, changing at least one character; GitHub records no edit when a save leaves the text unchanged.

The Operator receives author credit for merged PRs opened by their own account. A mutable description cannot establish an immutable author ID for past shared PRs. Throughout this policy, the author exclusions apply to both the bot and the Operator. Neither can contribute reviewer points, satisfy team review, reinstate a waived requirement or participate in delegation. A change request from either account is not a blocking change request. A corrected declaration changes which account is excluded. The previous Operator’s existing reviews, delegations and requests can then count.

A ready shared PR also requires an effective `APPROVED` review from the Operator. The bot’s own review does not satisfy this requirement. The review confirms the declaration from the Operator’s account. It adds no points, satisfies no team review and needs no `write` permission. A later change request from the Operator or a dismissal withdraws it. A corrected declaration requires the new Operator’s approval. Until the Operator approves, the machine withholds or retracts its approval and the status comment names the Operator.

GitHub still records the bot as the author. Native counts and team rules can accept the Operator’s vote, and a native change request can still block merging. Keep the independent machine review requirement active. GitHub does not apply description edits and review writes atomically. Wait for reevaluation after each edit before relying on a review or merging. See [Verification and recovery](#verification-and-recovery) for existing PRs.

## PR title keywords

PR authors can put either or both bracketed keywords anywhere in the title. Matching ignores case. GitHub labels, the PR description and unbracketed text have no effect. Each keyword waives only its team's review. The other team's path exemptions still apply. Every PR still needs two points and must have no blocking change requests.

| Title keyword | When to use it | Reviewer's check |
| --- | --- | --- |
| `[no-product-changes]` or `[no-product-change]` | Technical changes leave product behavior unchanged. | A Tech Approver checks for product impact and requests Product review if needed. |
| `[no-tech-changes]` or `[no-tech-change]` | Copy, documentation or other edits leave technical logic unchanged. | A Product Approver checks for logic changes and requests Tech review if needed. |

For example, a PR titled `[no-tech-changes] Fix a typo in the guide` that changes only `docs/guide.md` needs neither team's approval. The file already falls outside the Product paths.

Removing the last occurrence of either spelling for a team restores its normal path check. While a keyword is present, a reviewer from the other team or [their delegate](#delegating-points-and-team-approval) can restore the team approval requirement by requesting the waived team or one of its members on GitHub. The bot checks current team membership and considers requests since the keyword was last added, including at PR creation. It ignores requests from the author. Switching between singular and plural, unrelated title edits and comment-only reviews preserve the request.

## Approval scoring

The [scoring policy](approval-policy.json) lists two-point reviewers; other reviewers start at one point. Only an effective `APPROVED` review from an account with current `write` or `admin` permission contributes. An effective `CHANGES_REQUESTED` from an eligible reviewer blocks approval regardless of points. A dismissal clears that reviewer's standing decision; a pending or comment-only review does not replace it. The PR author, approval App bot, and machine publisher cannot contribute reviewer points.

A one-point reviewer receives `min(2, 1 + 4 × ownedLines / totalLines)` points. The [classifier](blame-production.py) counts changed or deleted old production-code lines, not additions, blank lines, comments, documentation, or tests. Eligible paths contain `src/` under `packages/`, `apps/`, `python/`, or `native/`, or belong to `apps/desktop/renderer/`, `packages/experimental/code-runtime-python/py/`, `python/sdk-runtime/runtime-bootstrap.mjs`, or `packages/experimental/webworker-packer/bin.js`. The classifier accepts supported source extensions and excludes test, fixture, snapshot, documentation, vendor, generated, and build-output paths. Attribution uses Git blame at the merge base of the current base and evaluated head. Owning 12.5% of the counted lines gives 1.5 points; 25% or more gives two. No counted lines means no increase.

Separately, the author receives `min(100, mergedPRCount) × 11 / 1000` points for their other merged PRs in this repository, matched by immutable author account ID. Author credit cannot satisfy the threshold alone or be delegated. The publisher skips a history lookup when reviewer points already suffice or a draft or change request blocks approval. It measures ownership only when needed and uses unrounded scores for the decision (tolerance: `1e-12` points).

## Team approvals

The [approval policy](approval-policy.json) lists ordered path globs for each team. The [classifier](product-approval.mjs) applies `*`, `?`, `**` and leading `!` negation in order. Unless a team is exempt, a matching change requires an effective `APPROVED` review from a current team member with `write` or `admin` permission or [their delegate](#delegating-points-and-team-approval). The same rule applies when a cross-team review request restores a waived requirement. The author cannot self-approve.

**Tech approval** applies to the default branch and `release/*`, excluding `release/*-to-master` and `release/session-log-*`. The policy names the `tech-approvers` team in `techApprovalTeam` and uses `techApprovalPaths` for all file types, including comment-only changes.

**Product approval** uses `productApprovalPaths` and the team named by the `DSH_PRODUCT_APPROVAL_TEAM` repository variable. Leaving that variable unset disables Product approval.

Two kinds of edits can qualify for an exemption. Both compare the PR head with the merge base and require a regular file that keeps its path and mode (`100644` or `100755`). Additions, deletions, renames, mode changes and symlinks on matching paths require review.

**Package manifests.** For `packages/*/*/package.json` within the Product paths, the classifier compares `name`, `description`, `icon`, the presence of `dsh.bundle`, and the following bundle fields.

- `listedByDefault` defaults to `true`. Removing `listedByDefault: false` requires Product approval.
- `patch` lists configuration files in application order. A single path and a list containing just that path are equivalent.
- `platforms` lists supported platforms. Order matters because Plugins displays the names in that order.

If these fields match, other edits alone are exempt from Product approval. Examples include versions, dependencies, `exports`, `dsh.client` and formatting. Tech rules still apply independently.

Both manifests must be UTF-8 JSON objects of at most 1 MiB each. When present, `dsh` and `dsh.bundle` must be objects, display fields must be strings, and `listedByDefault` must be a boolean. A bundle requires a patch path or a nonempty list of paths. A declared platform list must be nonempty. Each path and platform must be a nonempty string. The classifier requires Product approval if either manifest fails these checks.

**Scripts.** Non-JSX JavaScript and TypeScript files (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`) qualify when only comments (`//`, `/* */`, `/** */`) and whitespace change. Changes to TypeScript triple-slash directives (`/// <reference ... />`, `/// <amd-module ... />`, `/// <amd-dependency ... />`), binary files, invalid UTF-8 and unclosed lexical constructs require review. The exemption does not apply to `.tsx` or `.jsx` files.

The publisher reads team members from GitHub. A malformed slug, missing team token, failed lookup or empty team fails evaluation and triggers retraction of stale approvals. The publisher skips the diff for teams that have already approved or are exempt. When either team needs a path check, it fetches the base branch and head once into an isolated temporary bare Git repository with `--filter=blob:none`, prefetches missing script and manifest blobs in one batch and removes the temporary directory afterward.

When team approval is missing, `deepseek-ai-harness` withholds or retracts its approval. The status comment lists up to 20 matched files per team and the overflow count, or identifies the reviewer who requested approval.

## Delegating points and team approval

Post `/delegate @username` as the entire text of a PR conversation comment. Both participants need current `write` or `admin` permission. The PR author, Operator and publisher accounts cannot participate. Your points count while the recipient has an effective approval. Other reviewers’ change requests still block approval.

The recipient’s approval satisfies each Tech or Product requirement you could satisfy yourself. The recipient can be outside the team. For example, if a Tech member delegates to a writer outside both teams, the writer’s approval satisfies Tech. If Product approval is also required, a Product member or their delegate must approve. A new machine review identifies the member and the delegate.

The recipient can also [request the other team’s review](#pr-title-keywords) before approving. A Tech delegate can require Product review on a PR with `[no-product-changes]`, and a Product delegate can require Tech review on a PR with `[no-tech-changes]`. The request must be at or after the delegation comment’s creation or latest edit. The publisher rechecks active delegations each time. When the delegation ends, a request that depended on it no longer overrides the waiver.

You can delegate only your own points and team authority. If the recipient delegates their own review, they cannot exercise your cross-team request authority, and their earlier approval stops satisfying team requirements immediately. It can still contribute your points until GitHub dismisses it. The score breakdown identifies these points. The weighted policy uses current team membership. Existing delegations count the next time the publisher evaluates the PR. GitHub’s separate native review requirements still apply.

The newest surviving eligible command wins, in comment creation order. Editing or deleting a command recomputes delegation. Deleting the latest command can restore an earlier one. An edited command counts only if GitHub identifies its author as its latest editor. Your next submitted review, including a comment-only review, ends your delegation. A pending review has no effect. GitHub's inline “Add single comment” submits a comment-only review and therefore also ends the delegation. Dismissing that review does not restore the delegation. Post a new command to delegate again. If the recipient's approval is dismissed or replaced by a change request, both the delegated points and team approval stop counting. The delegation remains active for the recipient’s next effective approval. You can also post `/delegate @your-own-username` to cancel. Quoted commands, review bodies, and inline comments are not delegation commands.

On ready PRs the [delegation workflow](../workflows/weighted-approval.yml) dismisses the sender's superseded approvals and change requests, then requests review from recipients who have not already approved or been requested. It leaves other review requests alone. A dismissal failure stops new requests; a request failure is logged and can be retried on the next evaluation. A confirmed dismissal triggers native re-evaluation even if a later step fails. This workflow does not calculate or publish an approval score.

## Native review and status comment

The [native publisher](../workflows/weighted-approval-machine.yml) reacts to open, reopen, head updates, base-branch changes, draft transitions, and submitted or dismissed reviews via the [review-event workflow](../workflows/weighted-approval-review-event.yml). It reevaluates the PR when a title edit adds or removes a keyword and when someone requests review on a PR with a keyword. It also reacts when a conversation comment's current or previous text contains `/delegate`, except for the approval App's own comments. Other title edits, description edits outside [shared PRs](#shared-pr-author) and review-body edits alone do not trigger evaluation. Production uses `DSH_APPROVAL_REVIEW_SCOPE=all`; an unset variable disables native publication and a canonical decimal PR number restricts it to that PR. Changing the variable does not change GitHub's team requirement.

The same workflow runs reviewer-area coverage in a separate read-only job for every non-draft evaluation. That job checks out the trusted default branch for its resolver, resolves the evaluated pull request, checks out only its git data, runs the `deepseek-harness-check` action's `review` mode with check-run publication disabled, and passes its single-line `review_result` output (`schemaVersion`, `complete`, and `markdown`) plus the resolved head and author to the publisher. The job is serialized per pull request. The publisher accepts that result only when the head and author match the current evaluation. It validates the envelope, strips any `@` markers defensively, and displays its Markdown under `(Optional) Review coverage`, replacing the leading `### Review coverage` heading when present without interpreting areas, files, or reviewers. A missing, mismatched, malformed, or unsupported result is reported as unavailable. Review coverage is advisory: it never changes points, blockers, or the native approval decision, and its failure does not skip the evaluation job.

The status comment uses level-two headings for the weighted score, a missing Operator approval, blocking change requests, missing team approvals, and `(Optional) Review coverage`. Delegation waits and ignored-reviewer details remain in the weighted-score section; the blocking-change-request section lists only blocking reviewers. Only review coverage is optional; reaching the score threshold does not waive blocking reviews, required team approvals or the Operator approval.

| Evaluated state | What appears on the PR |
| --- | --- |
| Ready and policy met | The publisher ignores `COMMENTED` and `PENDING` reviews. It submits no review if the latest decisive machine review is a marked `APPROVED` review and has the same body as the current approval (ignoring trailing whitespace). Outside shared PRs, a marked approval for the evaluated head also suffices. Otherwise it approves the evaluated head with the current score breakdown. In either case, it updates or creates the status comment with the approval state and advisory coverage when coverage is incomplete, and removes the comment when coverage is complete or unavailable. |
| Ready but below threshold or blocked | The publisher dismisses its marked approvals. `dsh-weighted-approval[bot]` creates or updates a conversation comment with the score, missing points, blocking or outstanding reviews, a missing Operator approval, and the current advisory review coverage. |
| Draft | The publisher dismisses its marked approvals and removes the status comment. |

The publisher recognizes its conversation comment by the App bot's numeric user ID (`345756341`) and the first-line marker `<!-- weighted-approval -->`. A copied marker does not give another account ownership. Before any comment write, the publisher requires `COMMENT_TOKEN` and `COMMENT_APP_SLUG` from the same mint and rejects a slug other than `dsh-weighted-approval`. Before submitting a review, the publisher rechecks that the PR is open and ready with the same head, base branch, title keywords and, on shared PRs, description. It verifies the returned review's author, state, and commit. The evaluation step receives the coverage result only through `REVIEW_RESULT_JSON`; a missing result never blocks publication of the native approval.

## Security

For shared PRs, the head-diff and advisory coverage checks use the Operator as `pr-author`. The enabled [Approve Check](../workflows/pr-check-after-approve.yml) runs on all PR edits. For shared PRs it reads the resolver from a sparse checkout of the default branch and supplies the read-only job token as `READ_TOKEN`. The resolver checks the user, the description and its latest editor through GraphQL. If resolution fails, `report` annotates the failure and `block` fails the job. Shared drafts need no declaration and skip head-diff until they are ready for review.

Both weighted workflows execute policy from the trusted default branch and declare `permissions: {}`. The evaluation job never checks out pull-request code. The coverage job checks out the trusted default branch for its resolver, then the evaluated head with only `README.md` present and only reads its Git history; it runs the check repository's action from `master`, never pull-request code, and holds no PAT, environment secret, or write token—only a read-only approval App installation token (`contents: read`, `pull-requests: read`). The evaluation job uses the same read-only token for checkout and repository reads, and mints a separate read-only App installation token (`members: read`) used only to list approver team members (deleted from `process.env` before evaluation and stripped from child environments). A separate App token requests only `pull-requests: write` for delegation or status-comment mutations. Neither weighted workflow requests `statuses: write` or `checks: write`, and the Policy `Approve Check` job requests only `contents: read` and `pull-requests: read` and publishes no check run. No workflow in this repository requests checks write for the shared approval App, so that grant can be removed after confirming no external consumer remains.

Only the native publisher uses `DSH_APPROVAL_BOT_TOKEN`, the machine user's PAT, to verify its identity and submit or dismiss its marked reviews. Keep the PAT only in the protected `weighted-approval` environment, not in a repository or organization secret accessible to branch workflows. Restrict that environment to deployments from `master`, with no tag rule or administrator bypass. The publisher verifies the account ID and login before the first review write; it does not fall back to the job token. A missing write credential does not authorize another identity to write in its place.

## Verification and recovery

After deploying this policy, dispatch the [native publisher](../workflows/weighted-approval-machine.yml) from the default branch for each open shared PR. Set `pull_number` to its PR number. Verify the Operator and score in the latest machine review on each approved PR. A shared PR that its Operator has not approved loses its machine approval in that evaluation. If evaluation fails on a shared PR, the publisher attempts to retract its marked approvals and remove its stale status comment. Check the workflow log for the cause and any cleanup failure.

Keep the machine approval requirement in ruleset `27532727` active. Ruleset `29399602` has a minimum of zero for Tech approval. The weighted policy enforces Tech approval independently.

Confirm that the native workflow evaluated the current head successfully and that its score and blockers satisfy the policy. Check the latest decisive machine review from user ID `359032549` (`deepseek-ai-harness`), not an old status or the aggregate approval count. Ignore `COMMENTED` and `PENDING` reviews. The decisive review must be `APPROVED` and contain the publisher’s marker. A later `CHANGES_REQUESTED` or `DISMISSED` review from that account supersedes an earlier approval even without the marker. A newly submitted review names the evaluated head in `commit_id`; a retained review can name an earlier head if its body matches the current approval. Neither active ruleset dismisses approvals on push or requires approval of the latest push.

An existing approval does not establish that the current head was evaluated. A scoring failure attempts to retract marked approvals, but missed events, setup or credential failures, or a failed dismissal can leave an earlier approval in place. The status comment does not identify a commit, and its score and advisory coverage can both be stale after a missed event. For a missed or failed native evaluation, fix any failure and dispatch the native workflow from the default branch with `pull_number` set to the open PR number. To retry a failed delegation dismissal or reviewer request, rerun the delegation workflow instead.

The [archived review pilot](../../.agents/notes/archived/process/2026-11-18-weighted-approval-as-review.md) records the team and credential choices. The [archived retirement decision](../../.agents/notes/archived/process/2026-12-03-retire-weighted-approval-checks.md) records removal of the status and check run and how to restore them.

The [archived review coverage decision](../../.agents/notes/archived/process/2026-12-08-review-coverage-in-weighted-approval.md) records why the advisory reviewer-area result moved into the status comment and the check repository's action envelope.
