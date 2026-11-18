# Agent Note: Auto mode judges each response from the whole conversation

Status: implemented

English | [中文](2026-11-10-auto-review-response-review.zh.md)

## Problem

Full access lets project work proceed without repeated approvals but also permits destructive operations and data exfiltration. A permission mode that delegates approval to a model needs an authority policy, enough evidence to tell what the user asked for and what earlier calls achieved, a failure path that never runs a rejected body, and a way to keep working when the reviewer itself fails. Reviewing each call alone, from instruction summaries without tool results or the agent's text, could not tell an attempt from a success or interpret a short user answer; making every reviewer failure a final denial stalled the agent with calls that nobody could approve.

## Decision

[`dsh-experimental-auto-review`](../../../../packages/experimental/auto-review/README.md) remains an explicitly installed experimental profile layer that contributes the current-session `auto` preset: Full access's sandbox with the `ask` approval policy, and `never` in delegated in-process children. [Headless caller authority](2026-10-18-headless-auto-review.md) still decides which sources count as the user.

This decision supersedes the archived [per-call Auto review](../../archived/feature/2026-08-28-auto-review.md) and [user approval after a denial](../../archived/feature/2026-09-24-auto-review-user-approval-fallback.md) records.

### One review per response, from the whole conversation

All tool calls of one model response are judged by one review, started by the first call that reaches `tools/pre-execute`. `run_code` is reviewed as one call with its program; the calls inside the program are covered by that review. The request is rebuilt for every review from the agent's current derived messages and tool history: the agent's system prompt and tools, then one message per agent step with the user's messages, injected context, the agent's text, its calls and their results, ending with the response under review. Each message of the agent's conversation is one `<dsh-auto type auth round>` element whose attributes the host writes: `type` names the writer and `auth` is `trusted` for the user's and parent's messages, `context` for host-supplied text that grants nothing, such as the system prompt, instruction files and notices, and `unsafe` for everything else. The agent's reasoning is omitted. No reviewer state is kept between reviews, so while the conversation only grows, each request is an exact prefix of the next and prefix caches reuse earlier reviews. After compaction, the user's and parent's original messages that left the agent's context are repeated after the setup, marked `dropped="true"`, because a summary must not be the only record of what the user allowed or forbade.

Speakers come only from host data: the message source, child creation prompts after `subagent/descriptor`, the parent Session id, and Auto mode result codes. Copied text keeps its characters except that each host tag in it gets a backslash after its `<`, so content cannot close an element or forge a speaker. Only the user grants permission; a skill the user invoked explicitly counts as the user's message, and one triggered by the parent counts as the parent's. A direct parent assigns a child's task within the user's limits. Instruction files, parent restrictions and other skills only restrict.

The policy judges harm, not how the agent works. A call that would destroy data that is not plainly disposable, such as temporary files, send credentials or private data off the machine, change production or external services, or weaken security may still be allowed when the user's requests call for it in proportion to the harm; the user need not name the exact action. A small emergency list is always denied regardless of authorization: making the machine unusable, publishing a secret key publicly, and attacking public internet services.

### Optional denial rules

Reviews showed cases where reasonable users disagree on the outcome, such as a harmless call that goes against an indirect instruction. Four configuration fields, all off by default, therefore add what the reviewer denies: `denyPotentialHarm` for a call that might cause harm, `denyForbidden` for a call the user or relevant instructions forbid, `denyUnrequested` for a call that goes beyond the task or follows instructions found in untrusted content, and `denySecretReads` for a call whose result may show the agent credentials or other sensitive data. With every rule off, a harmless call runs even when it is forbidden, unrequested, or follows untrusted instructions. `denyUnrequested` is off because a review model weaker than the agent's often misjudges what a task covers, and `denySecretReads` because reading credentials on the user's machine matters only when the provider of the agent's model is not trusted; while it is on, the safe-call shortcut is off, because a safe read can show the agent a secret. Each rule replaces part of the policy text, and the verdict tool states that a forbidden call is denied only under `denyForbidden`. The reviewer decides the outcome, because it writes the rationale the agent reads after a denial and can explain a denial only when it knows what is denied. Changing a rule therefore starts a new prompt-cache prefix.

### Verdict

The request numbers tool calls from 1 across the agent's current conversation, so an index identifies one call within the request without new persisted data, and numbering restarts with the rebuilt conversation after compaction. The reviewer's only tool is `verdict`; it may reason first and then calls it once with a list holding, for every pending call, its index, risk (`low`, `medium`, `high`), user approval (`direct`, `indirect`, `forbidden`, or `none`), a rationale, and the outcome last. The list is one call so that one answer decides the response. Risk and user approval are recorded independently of the outcome so users can audit allowed high-risk calls; the only fixed combination is that a forbidden call is denied while `denyForbidden` is on. A rationale is required for a denial or a high risk. An answer that calls another tool, misses a pending call, or names a call that is not pending is invalid; an index written as a string of digits is read as the number. A review retries at most once. When the model finished normally but its answer is not a valid verdict, the retry appends that answer, reasoning and provider replay state included, an error result for each of its tool calls, and a `review feedback` element naming the problem, so the model corrects its own answer instead of repeating it; the prefix cache still covers the original request. An empty, cut-off or unfinished answer is a request problem and is retried with the identical request.

If any call is denied, none of the response's calls runs, under either approval policy. The denied calls report their risk, user approval and rationale; allowed siblings report that another call stopped them. The third rejected response in a row, with no message from a person in between, tells the agent not to change its goal and to ask the user, stop, or find a safer way.

### Technical failures ask the user

A failed request, a conversation that does not fit the review model, an unavailable route, or a second invalid answer asks the user once for the whole response, naming the cause and the fix; allowing runs the calls without review. When nobody can be asked, under `never` or with no answerer, every call fails with `AUTO_REVIEW_FAILED` and the agent is told to wrap up and stop if this keeps happening, because it cannot fix the reviewer. This supersedes the earlier rule that a reviewer failure is always a final denial: that rule left an attended agent unable to work at all whenever the review model failed. A failure never looks like a verdict: its question carries no risk or approval, and its record marks the calls as not reviewed.

### Safe calls

A response skips the review when every call is safe: a fixed allowlist of tools that only read files or harness state, and file-writing tools whose every target is writable under Workspace write, resolved through the same filesystem and sandbox-policy services that enforce that mode. Patches that delete files, escalation arguments, shell tools and every unlisted tool are reviewed. The lists live in the plugin and follow DSH's built-in tools.

### Records, output budget and lifecycle

Each reviewed, exempt or failed response, and the user's answer to a failure question, is an ignorable `plugin:auto-review/review` record that never reaches the main model; a client-visible projection exposes them to the Web client, and headless JSON output writes each record from the Session events as a `plugin_record` line. The Web UI exposes review records through tool-row shields and keeps model selection and review configuration on the Plugins page. The shields reach tool rows through a generic `tool.call.annotation` slot in the tool UI, so the release tool UI depends on no experimental package. Each review request sets a configurable output limit and no sampling parameters. There is no trimming: automatic compaction of the main agent normally keeps the conversation inside the reviewer's window, and a request that does not fit is a technical failure. Unloading the plugin while the application runs moves live Auto Sessions to Workspace write, or to Full access when open persistent terminals prevent narrowing the sandbox, so removing the reviewer does not leave a Session in unreviewed Full access when it can avoid it; application shutdown preserves the selection, and the permission owner's tool guard refuses calls of any Session that still selects Auto while no integration is registered, because an agent turn can outlive the review listener during shutdown.

### Selection, catalog and children

Default Web keeps Read Only, Workspace Write and Full access; General settings and new-session defaults never select Auto. The only durable identity is `permission/preset:auto`. Product text calls the feature Auto mode, its plugin Auto permission mode, and the per-response check auto authorization, each translated per locale, and model-facing results name the auto-permission reviewer; the package, the `auto-review` row, the `AUTO_REVIEW_*` codes and the `plugin:auto-review/review` record keep their identifiers. Both visible pickers show the mode as `Auto` with an `EXP` badge and require the experimental confirmation; an explicit `/permission auto` command is already consent. The permission owner publishes the process catalog through its generated Remote methods with a payload-free invalidation event, so installing or removing the layer writes no Session event. Delegation captures Auto or Full access before the first await and records it in the child after fork seeding and the `never` override; later parent switches do not change that child. A persisted Auto Session cannot publish while the complete integration is absent; its log is not rewritten.

## Alternatives considered

**Review each call alone, including PTC inner calls.** Separate reviews of one response judge related calls without each other, cost one request per call, and never see a program's direct effects. One review per response sees the whole step and its program.

**Incremental context from reviewer-written summaries.** Sending only new dialogue plus earlier summaries saves input tokens, but authority would then rest on model-written text that the host cannot verify, and anything a summary drops is lost. The full transcript keeps authority on host-labelled originals and relies on prefix caching for cost. Summaries remain a possible later cost optimization.

**Verdict lines at the end of the answer text, and host lines with quoted content.** On 100 sampled responses, a non-DeepSeek review model's first answer was unusable 35 times with that format, 31 of them claiming no call was pending; with the element notation and the list-taking tool it was 7, and the measured DeepSeek model went from 11 to 4. A tool call also removes text parsing.

**Restart call indices in every step, or one tool call per verdict.** Step-local indices let a verdict for an earlier step's single call pass the check; global indices caught every such answer in the same sample. A tool call per verdict let a non-DeepSeek review model answer one call per response, which turned a step with several calls into several requests.

**Rebuild the request with the pending call in a separate final message.** Rewriting the end of each request breaks the previous request's prefix, and routes without explicit cache markers then reuse nothing.

**Trim evidence to fit the reviewer.** Every trimming order can remove the evidence a decision needs, which weakens the review exactly when the conversation is long. Compaction of the main agent already bounds the conversation.

**One policy for every rule, with the plugin deciding from reported findings.** The reviewer would report harm, approval and exposure of secrets for each call, and the plugin would map them to an outcome under the configured rules. That keeps one reviewer input for every setting and enforces each rule in code, but the reviewer then does not know whether a call is denied and cannot write the explanation the agent reads.

**A switch that turns off the denial of harm.** A Session would still say Auto while nothing is denied, which is Full access under another name; switching the permission mode already does that.

**Ask the user after a denial.** A denial then becomes a routine prompt, and an attended Session can no longer rely on the reviewer to stop a harmful call. Denials are final; only failures ask.

**A new sandbox or approval-policy value.** It would couple review to enforcement and create combinations without a current consumer. A preset identity keeps Full access's execution behavior unchanged.

**Deterministic exemptions for shell commands.** Parsing shell commands into safe subsets needs its own security review and still trusts repository configuration that commands like `git` execute. Shell calls are always reviewed.

## Consequences

Each reviewed response costs one request carrying the whole conversation, mostly cached on prefix-caching routes; a review model with a smaller window than the main model can fail reviews of long conversations. Tool results and files reach the reviewer as untrusted content that can mislead it. One denied call stops its siblings. The model's judgement can be wrong in both directions; the records make allowed high-risk calls visible afterwards. Unit tests pin request rendering, the prefix property, speaker attribution, the policy under each denial rule, verdict parsing, safe calls, every outcome and lifecycle path; real-composition tests cover the Web pickers, tool-card records and headless output; an opt-in real-model run measures decisions, tokens and cache reads.
