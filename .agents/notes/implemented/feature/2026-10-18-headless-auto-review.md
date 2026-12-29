# Agent Note: Headless caller authority for Auto mode

Status: implemented

English | [中文](2026-10-18-headless-auto-review.zh.md)

## Problem

Headless, SDK, and ACP admit tasks with `source.kind: 'user'`. Auto must recognize those tasks as instructions without requiring a browser RPC identity. The message role alone is insufficient: injected context also uses the user role but names its own source.

## Decision

The [experimental Auto layer](../../../../packages/experimental/auto-review/README.md#headless-supervision) supports explicit headless selection. Default profiles remain unchanged. [The Auto mode decision](2026-11-10-auto-review-response-review.md) owns the review unit, policy, failures, and lifecycle.

The reviewer presents user-sourced text as the user speaking, including existing history and tasks admitted before Auto was selected. The user may be a human or a supervising caller. Both can define the task and authorize actions. The current child's creation prompt and direct-parent messages keep the parent's subordinate authority; inherited and unverified creation prompts are evidence only. Files, instruction files, compaction summaries, images, and tool results do not acquire the user's authority. Input producers own the source attribution; task text never selects its source. The message types and persisted fields remain unchanged.

Headless applies an explicit `--approval-policy` after selecting the permission preset. Saved policy continues when both options are omitted on resume. Pass `--permission-mode auto --approval-policy never` to select unattended Auto explicitly. Review failures then fail their calls instead of waiting for a human answerer. `ask` follows [the Auto mode decision](2026-11-10-auto-review-response-review.md); it does not add a CLI approval transport. Application shutdown preserves the saved Auto selection. Restoring it requires the integration even when selecting another preset; removing the plugin while the application remains active migrates live Sessions to Workspace write.

The JSON projection includes existing durable error fields under its normal output bounds. A final denial carries `AutoReviewDeniedError` / `AUTO_REVIEW_DENIED` and optional reviewer detail, allowed siblings stopped by a denied call in the same response carry `AutoReviewStoppedError` / `AUTO_REVIEW_STOPPED`, and a technical or parsing failure carries `AutoReviewFailedError` / `AUTO_REVIEW_FAILED`. None executes the tool body. Completed agent execution does not imply that every requested action succeeded.

## Alternatives considered

**Reuse a browser RPC id.** A headless invocation is not a browser request. Faking that identity would couple authorization to a different transport and misdescribe the persisted source.

**Add a headless admission marker.** The existing user source already identifies task input. A transport-specific marker adds persisted metadata and reader rules without changing the required authority decision.

**Promote every user-role message.** Plugins also supply user-role context. The existing source discriminator distinguishes admitted user input from injected content.

**A live caller-approval channel.** Headless consumes stdin as one task. Approving a suspended call needs a bidirectional protocol with correlation, disconnect and cancellation handling, and an answerer lifecycle. A later invocation can instead supply scoped authorization and receive a fresh review, without claiming to approve the earlier call.

## Consequences

A supervisor can use Auto for implementation and gates, inspect structured denials, and resume with revision instructions. Every call outside the safe-call lists is reviewed, and a `run_code` program is reviewed as one call; direct Node effects inside PTC are judged only from the program's code. The reviewer remains a fallible model with full-access consequences, and the integration remains experimental and opt-in. Custom producers that use the user source are treated as the user; background context must use its own source.
