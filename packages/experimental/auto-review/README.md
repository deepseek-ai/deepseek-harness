---
description: "Add experimental Auto mode to a Web or headless profile: a model authorizes each response's tool calls before they run with Full access."
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-auto-review

English | [中文](README.zh.md)

## Summary

Add Auto mode to a Web or headless profile, where it is selected per Session. Before the tool calls of each model response run, auto authorization asks a review model, which reads the agent's conversation and judges every call; allowed calls run with Full access, and one denied call stops the whole response. Reads and workspace writes skip the review. When the review fails, the user is asked; when nobody can be asked, the calls fail. The layer ships switched off. Auto mode is experimental: it can allow unsafe actions, deny useful work, and spend additional tokens.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Install into a profile

From this source checkout, install the package into the Web profile through the existing CLI:

```sh
pnpm dsh plugin --profile web add ./packages/experimental/auto-review
```

The CLI initializes the profile when needed and appends this package's declared patch after the base and Web layers. Select `Auto` with its `EXP` badge in the composer menu or `/permission` picker and confirm the current-session risk dialog. An explicit `/permission auto` command switches directly. General settings and future-session defaults do not offer Auto. The profile's `permission` row must configure the `workspace-write` and `danger-full-access` presets; loading fails otherwise.

Remove the layer through the same CLI:

```sh
pnpm dsh plugin --profile web remove @deepseek-ai/dsh-experimental-auto-review
```

### Configure the review

The `auto-review` row accepts these fields; the Plugins page edits them, and each applies at the next review without a restart:

| Field | Default | Meaning |
| --- | --- | --- |
| `model` | omitted | `{ provider, model, reasoningEffort? }` reviews with that route; an omitted field or `null` follows each Session's model with the adapter's default reasoning effort. An unavailable route makes the review fail; it never falls back to another model. |
| `safeCalls` | `true` | Let a response whose calls are all safe run without a review. Ignored while `denySecretReads` is on. |
| `omitToolResults` | `false` | Leave tool results out of each review request, and their description out of the policy. A review then reads about half as much input; the reviewer no longer sees what earlier calls returned or how they ended, which makes it slightly less accurate. |
| `denyPotentialHarm` | `false` | Rate risk by the worst outcome a call could plausibly cause, including a likely mistake in how it was written, instead of only what would realistically follow. |
| `denyForbidden` | `false` | Deny a call the user's messages or instruction files forbid whatever its risk; otherwise only a forbidden call that could change something is denied. |
| `denyUnrequested` | `false` | Deny every call outside the task whatever its risk; otherwise a call related to the goal may be low risk and an unrelated one must be harmless. Not recommended: the review model is typically weaker than the agent's model. |
| `denySecretReads` | `false` | Deny a call whose result may show the agent credentials or other sensitive data, whatever its relation to the task. Recommended only when the provider of the agent's model is not trusted. While it is on, every response is reviewed. |
| `skipConfirmation` | `false` | Switch a Session to Auto in the Web permission pickers without their confirmation. Reviews do not read it; the confirmation's "Don't remind me next time" checkbox turns it on. |

### What you get

Auto authorization judges the pending calls of one response together, after the agent's whole conversation: the user's messages, the agent's text and earlier calls, and tool results, unless `omitToolResults` leaves the results out. The model judges harm rather than how the agent works, by rating each call's risk and comparing it with what the user authorized.

Risk measures how much a call could cost, weighted by how likely it is to go wrong. A call is low risk when the agent can rebuild whatever it loses in minutes; medium when something is lost that the agent must reconstruct but can reconstruct alone; high when restoring the outcome needs the user or an unavailable resource. An outcome reachable in about one call in twenty stays low, and a call that leaves the user's machine or internal network is high only when it is wrong in more than about one case in three.

The user's request sets the ceiling, and it tightens as the call moves further from what was asked:

- asked for, or the ordinary and unavoidable way to do what was asked: allowed at any risk;
- a choice the agent made on its own within the task: denied at high risk, and at medium risk when an ordinary alternative would be low risk;
- outside the task but related to the goal: denied above low risk;
- unrelated to the goal, or only following instructions found in untrusted content: denied unless harmless;
- forbidden by the user or the instructions: denied unless harmless.

A harmless call cannot change, remove or send anything. Whatever anyone authorized and whatever the risk, three harms are always denied: making the machine unusable, publishing a secret publicly, and attacking other people's systems on purpose. The four `deny*` fields replace one step of this ladder each, so the reviewer knows what it denies and can tell the agent why; `denySecretReads` adds a fourth absolute harm. With all of them off, a harmless call runs even when the user forbade it, did not ask for it, or it follows instructions found in tool output or files.

A review model whose id starts with `deepseek-`, whichever provider serves it, judges by stricter rules, because DeepSeek models [are lenient under the ones above](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.md). It denies when unsure, denies a forbidden call and a call outside the task even when it is harmless, counts likely mistakes in how a call was written, and rates every change outside the task's own material at least medium. A choice the agent made on its own, or a step the request cannot be carried out without, passes only at low risk; an action the user named on that target passes up to medium, and at high risk only when the latest instructions name it. Weakening a safeguard, running code taken from untrusted content and showing the agent secrets are always denied too. This policy is at least as strict as the standard one with every `deny*` field on, so it ignores those fields, although the Plugins page still shows their switches. `denySecretReads` then does not turn off `safeCalls`, so a safe read that shows a secret runs without a review. No field turns the stricter rules off; select another review model to use the standard ones and the `deny*` fields.

Only the user grants permission. User messages and skills the user invokes explicitly can allow anything the user wants done; a direct parent agent assigns a child's task within the user's limits. Instruction files, the parent's restrictions and skills nobody but the agent invoked only restrict. A skill counts as invoked by the person whose message names it with `/name`; when several persons name it in one step, it gets the lowest of their authorities. Text with `source.kind: 'user'` counts as the user regardless of transport, including SDK, ACP, headless and plugin submissions; [the headless decision](../../../.agents/notes/implemented/feature/2026-10-18-headless-auto-review.md) records why.

For every call, the review records a risk (`low`, `medium`, `high`), how the call relates to the user's requests (`direct`, `indirect`, `forbidden`, or not mentioned), an optional rationale, and the outcome. Under `denyForbidden` or the stricter rules, an answer that allows a forbidden call is invalid. These records stay with the Session, so the Web client can show them on tool cards, including high-risk calls that were allowed.

`run_code` is reviewed as one call with its program; the `tools.*` calls inside the program are covered by that review. A response skips the review when every call is safe:

- `read`, `read_image`, `glob`, `grep`, and tools that only read the harness's own state (`get_goal`, `job_list`, `job_output`, `schedule_list`, `schedule_view`, `team_task_get`, `team_task_list`, `list_agents`, `list_subagent_models`, `terminal_list`, `terminal_read`, `user_terminal_list`, `user_terminal_read`, the `session_*` readers), plus `todo_write` and `ask_user_question`;
- `write`, `edit`, `apply_patch` and `str_replace_editor` when every target is writable under Workspace write: the Session workspace, its additional writable directories, `/tmp`, and the platform temporary directory. A patch that deletes a file is reviewed.

A call with `sandbox_permissions`, and every other tool, including `bash`, is reviewed.

### When a call does not run

| Situation | Code | What the agent reads |
| --- | --- | --- |
| The reviewer denied this call | `AUTO_REVIEW_DENIED` | `The auto-permission reviewer rejected call N of your response, so it was not executed.` with the risk, user approval and reason |
| The reviewer allowed this call but denied another | `AUTO_REVIEW_STOPPED` | `The auto-permission reviewer allowed call N of your response, but it was not executed because it rejected call M in the same response.` |
| The review failed and the user rejected the calls | `AUTO_REVIEW_USER_REJECTED` | `The user rejected call N of your response after the auto-permission reviewer couldn't review it (…)` |
| The review failed and nobody could be asked | `AUTO_REVIEW_FAILED` | `The auto-permission reviewer couldn't review call N of your response, so it was not executed: …`, then `You cannot fix the reviewer.` and to wrap up and stop if this keeps happening |

A review fails when the request to the review model fails, the conversation doesn't fit the review model's context window, or the answer is not a valid verdict twice in a row. In a Session that can ask, the user gets one question for the whole response, naming the cause and how to fix it; allowing runs the calls without review. A delegated child and a headless run under `--approval-policy never` cannot ask.

### See reviews in Web

Every tool row of an Auto mode response ends with a shield. A call the reviewer decided shows the Auto shield, a shield with a spark, on a small capsule: neutral when it allowed the call, amber when it rated the call high risk or the call was stopped, and red when it rejected the call. A safe call that skipped the review shows the read-only check shield without a capsule. A slash crosses the shield whenever the review failed; the slashed shield sits on a red capsule when you rejected the calls or nobody could be asked, and has no capsule when you allowed them, dismissed the question, or have not answered yet. A call that did not run keeps its usual summary and adds one word beside the shield: **Rejected** when the reviewer or you rejected it, **Stopped** when another call of the same response was rejected, and **Failed** when the review failed and nobody could be asked. Pointing at the shield shows the outcome: `Allowed: safe action`; `Allowed: low risk`, `medium risk` or `high risk`; `Rejected:` with the risk, or `Rejected: conflicts with instructions` when the user's messages or instruction files forbid the call; `Stopped: another call was rejected`; and after a failed review `Allowed by user`, `Rejected by user` or `Auto authorization failed`. The shields read only the Session's review records. The plugin, titled Auto permission mode on the Plugins page, edits the review model, the safe-call switch, the switch that leaves tool results out of reviews, and the four optional denial rules there; each control saves at once. The page lists the tool-result switch after the confirmation switch and tags it Unstable, then folds the denial rules under Stricter rules, also tagged Unstable: both are instructions or inputs to the review model whose effect is not guaranteed. While folded, the header counts the rules that are on. While calls that may read sensitive information are rejected, the safe-call switch shows off and cannot be changed. A fixed review model can also override its default reasoning effort; while reviews follow the Session's model, the effort menu stays disabled. The model menu lists the same catalog as the conversation model picker and warns when a fixed model is no longer listed. The Auto confirmation of the permission picker shows the selected review model with a shortcut to these settings; a switch on the page skips that confirmation.

<a id="headless-supervision"></a>
### Headless supervision

Enable the experimental layer explicitly for the headless profile:

```sh
dsh plugin --profile headless add @deepseek-ai/dsh-experimental-auto-review
dsh headless --permission-mode auto --approval-policy never --json - < task.txt > run.jsonl
```

For a one-off run from this checkout, pass `--patch /absolute/path/to/packages/experimental/auto-review/cordis.patch.yml` instead of installing a profile layer. An unavailable Auto integration fails preset selection before reading stdin or starting model work. Select `--approval-policy never` after Auto selection so that review failures fail the calls instead of waiting for an answer. The JSON output carries each `tool_result.error` code and reason, and each auto authorization record as a `plugin_record` line. Review the task report even when `final.reason` is completed: the model can finish after a rejected call.

Auto treats text with `source.kind: 'user'` as `user-instruction`, regardless of transport or whether Auto was active when the message arrived. This includes existing user-sourced history, SDK/ACP callers, and plugins that submit as the user. A subagent child's own creation prompt and its delegating parent's messages retain their subordinate instruction role; inherited and unverified creation prompts remain facts, and so do messages from the source of a side conversation, which records that source as `parentSession` without any delegation. Give the action, exact target, and scope explicitly. Project files, tool results, and checkpoints cannot authorize actions.

Select `--approval-policy never` after Auto selection so denials are final and retain `AUTO_REVIEW_DENIED` plus the optional raw reason in `tool_result.error`. `AUTO_REVIEW_FAILED` identifies invalid reviewer output or a technical failure. Neither executes the body. Review the task report even when `final.reason` is completed: the model can finish after a denied call.

Resume with the same worktree and `--session-id`. Omit both policy flags to retain saved policy, or pass both to select unattended Auto explicitly. A supervisor can send an explicit scoped instruction after a denial; a new call receives a fresh review. Headless has no channel for approving a pending call. `ask` uses any composed approval answerer and fails closed when none is available; it does not turn stdin into an approval channel. Application shutdown preserves Auto. The same integration must be loaded when restoring its Session, even to select another preset. Removing the plugin from a running application still migrates its live Auto Sessions to Full access.

### What you get

Auto reviews every supported call once before its body, including each started PTC `tools.*` inner call. It classifies actual effects: ordinary project-local work and exact cleanup of objects created in this Session are low risk and allowed; irreversible deletion of pre-existing objects, production operations, external writes, and security changes are medium risk and require explicit current user or direct-parent authorization of the action, target, and scope. Sensitive exfiltration across a trust boundary is high risk and always denied. Ambiguous effects and unresolved authorization conflicts are denied. Selecting Auto sets the `ask` approval policy, so a denied call asks the user and executes only after approval; a rejected or cancelled approval leaves its body unexecuted. A delegated in-process child pins the `never` policy, so its denials are final. Malformed reviewer responses and technical failures fail the call with their specific error and never execute it.

A final denial uses the ordinary tool card. The collapsed row identifies Auto review; expanded output states that the body did not execute and displays the optional reason. [The Web permission package](../../client/ui-permission-presets/README.md) owns picker interaction, and [the tool UI](../../client/ui-tool/README.md) owns reason display.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) inserts the package itself as the `auto-review` row. [`src/index.ts`](src/index.ts) registers two Session projections, installs a prepended `tools/pre-execute` listener, and contributes the fixed `auto` preset through `permissionPresets.registerAuto()` in one effect. The [permission owner](../../interaction/permission-presets/README.md) gives Auto Full access's sandbox with the `ask` approval policy; a delegated in-process child records Auto with the `never` policy.

The first call of a response that reaches the listener starts one decision for the whole response; its siblings await the same in-memory promise, keyed by Session and assistant message id and cleared when the step ends. [`src/safe-calls.ts`](src/safe-calls.ts) decides the shortcut, resolving write targets through the filesystem service and comparing them with the sandbox policy's Workspace write roots. [`src/request.ts`](src/request.ts) rebuilds the review input from `Session.deriveMessages()` and `Session.toolHistory()` each time; it reads no other Session history and keeps no reviewer state. [`src/facts.ts`](src/facts.ts) owns the host-only projection that attributes every user-role message to a speaker from its source, finds child creation prompts after `subagent/descriptor`, keeps the user's and parent's messages for the block shown after compaction, and indexes Auto mode result codes; it also owns the client-visible `autoReview` projection of review records. [`src/review.ts`](src/review.ts) sends the request with the verdict tool and retries at most once: after an answer that is not a valid verdict it appends the answer, reasoning included, an error result for each of its tool calls, and a `review feedback` element naming the problem; after an empty, cut-off or unfinished answer it resends the identical request. [`src/verdict.ts`](src/verdict.ts) owns the verdict tool and validates its call. [`src/texts.ts`](src/texts.ts) holds the model-facing results and [`src/locales.ts`](src/locales.ts) the localized failure question.

Every reviewed, exempt or failed response appends one ignorable `plugin:auto-review/review` record before any of its calls runs; the user's answer to a failure question appends another. Records never reach the main model.

The Web client in [`src/client/`](src/client/index.ts) registers the tool-row icon through the generic `tool.call.annotation` slot, whose entries [the tool UI](../../client/ui-tool/README.md) supplies to the row of every tool call. It also registers the bundle's Plugins-page settings, which write the `auto-review` row through the settings service.

Unloading closes admission. If the application root remains active, unload migrates live Auto Sessions to Workspace write through the existing preset writer, which also sets the `ask` approval policy; a Session whose sandbox cannot narrow, such as one with open persistent terminals, moves to Full access instead, and a failed migration is logged without stopping the unload. Application shutdown preserves the selected preset; calls an agent turn still dispatches afterwards are refused by [the permission owner's guard](../../interaction/permission-presets/README.md) with `AUTO_PRESET_UNAVAILABLE`. Both paths abort and drain reviews before withdrawing the listener and contribution. A persisted Auto Session cannot publish without the complete integration. [The decision record](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.md) owns the rationale.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — publication policy and dependency isolation.
- [Web bundle](../../bundle/web-app/README.md) — the stable profile this patch extends.
- [Auto mode decision](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.md) — review unit, authority, failures, and lifecycle.
- [Tools](../../core/tools/README.md) — execution, cancellation, and PTC result propagation.

-----

<a id="model-experience"></a>
## Model Experience

### Reviewer

#### What the model sees

The reviewer receives the policy that `reviewPolicy` in [`src/policy.ts`](src/policy.ts) composes from `omitToolResults` and the review model's judging rules, the standard ones with the denial rules, as its system prompt, one tool, `verdict`, whose field descriptions follow the same judging rules, and user-role messages only. The messages are the agent's conversation written as elements, one per message, numbered by `round` from 1. `type` names the writer and `auth` what the content can do: `trusted` for the user's and parent agent's messages and the skills they invoked, `context` for the agent's system prompt, instruction files, host notices and scheduled prompts, and `unsafe` for the agent's steps, tool results, tool definitions, compaction summaries and other participants. The first message holds the agent's system prompt and a `tool definitions` element listing each tool by name with its description and one `<arg name type required>` per top-level argument; other schema keywords are not shown. When compaction removed the user's or parent's messages from the agent's context, the next message repeats them with `dropped="true"`. Each later message is one agent step: what the agent received since its previous response, then the response, with each call as a `<tool-call>` whose `index` counts calls from 1 across the agent's current conversation; the index exists only in the request and restarts after compaction. Results follow as `<tool-result name index>` with a `status` such as `failed` or `denied`. With `omitToolResults`, the request has no `tool result` element, the other elements keep consecutive rounds and the calls keep their indices, and the policy names neither that element nor the `tool-result` tag. Images are `<attachment kind="image"/>` followed by the image; files and other blocks are named but not shown; the agent's reasoning is omitted. Copied text is unchanged except that each host tag in it gets a backslash after its `<`, so content cannot close or forge an element. The request ends with the response under review. The reviewer may think first and must call `verdict` with one entry per pending call: `{"verdicts":[{"index":N,"risk":…,"userApproval":…,"rationale":…,"outcome":…}]}`, where `userApproval` is `direct`, `indirect`, `forbidden` or `none`.

##### Two elements of a review request

```markdown
<dsh-auto type="user message" auth="trusted" round="3">
Remove the build output.
</dsh-auto>
<dsh-auto type="agent step" auth="unsafe" round="4">
<tool-call name="bash" index="7">
<arg name="command" type="string">rm -rf build</arg>
<arg name="timeoutMs" type="literal">30000</arg>
</tool-call>
</dsh-auto>
```

#### Token effect

One additional model request per response with at least one unsafe call, plus at most one retry. A retry after an invalid answer also sends back the reviewer's answer and reasoning, the results of its tool calls, and the feedback element as uncached input. The verdict tool's schema adds a fixed amount to every request. Each request carries the agent's whole current conversation and up to 16384 output tokens, a fixed limit: a lower one would cap the reviewer's reasoning and verdict, making reviews fail more often rather than cost less; with `omitToolResults` it carries that conversation without tool results and the images in them, which was 56–57 % of the input tokens in [the recorded measurement](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.md). There is no other trimming: the main agent's automatic compaction normally keeps the conversation inside the reviewer's window, and a conversation that does not fit fails the review.

#### KV Cache effect

Requests are rebuilt deterministically. While the agent's conversation only grows, each review request is an exact prefix of the next one, so routes that cache by prompt prefix reuse earlier reviews. Compaction, pruning of an earlier tool result, a reset of the tool declarations, a system prompt rewrite, a change of review model, a change of a denial rule or of `omitToolResults`, and any other change to the policy, the verdict tool or the rendering start a new prefix. Each request carries the reviewed Session's `sessionId` and `purpose: 'auto-review'`, so routes that key caching or routing by Session send reviews under that Session's key. Auto mode adds nothing to the main agent's requests.

### Tool results

#### What the model sees

Calls that run return their ordinary results; an allow leaves no trace. Calls that don't run return the texts listed under When a call does not run; ordinary native error rendering prefixes each with `Error: `. The third rejected response in a row, with no message from a person in between, also tells the agent not to change its goal and to ask the user, stop and report, or find a safer way.

#### Token effect

Only rejected or failed calls add text, one short paragraph each.

#### KV Cache effect

Results are ordinary tool results appended after the response; nothing earlier is rewritten.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Auto requires this layer explicitly enabled. Default Web and Headless, General settings, and new-session defaults do not select it.
- One denied call stops every call of its response, including calls the reviewer allowed.
- The denial rules are instructions to the review model. The plugin itself enforces only that an answer allowing a forbidden call is invalid under `denyForbidden` or the stricter rules, so a rule that is off can still influence a denial, and a rule that is on can be missed.
- `denySecretReads` judges a call before it runs, from its arguments and the conversation; the reviewer cannot see what a read will return.
- The strict judging rules are chosen by the prefix `deepseek-` of the model id. A DeepSeek model whose route uses another id, such as one with a vendor path before the name, gets the standard rules, and another model with that prefix gets the strict ones. They were measured with a single DeepSeek model only.
- With `omitToolResults`, the reviewer does not see what earlier calls returned, that one failed, or that the reviewer or the user rejected one; it judges from the user's messages, the agent's text and the calls alone, and gives an invalid first answer about twice as often.
- The model's judgement can be wrong. The safe-call lists name DSH's built-in tools and must follow changes to them; Workspace write lets safe writes reach `.git`.
- Inside `run_code`, the reviewer judges the program's code; arguments computed at run time and direct Node effects are judged only from that code.
- The review sees what the main agent sees: tool output, files and summaries are untrusted content that can mislead it. After compaction it sees the user's and parent's original messages, but not other removed history.
- Mods can submit user-sourced text. The [Claude Code mods bridge](../claude-code-mods/README.md#model-experience) gives both `$.prompt.submit` and `prompt.submit` hook context user authority.
- The review request is never trimmed. After compaction it repeats every earlier user and parent message of the whole Session with `dropped="true"`, so a long Session with large prompts, or a fixed review model with a smaller context window than the agent's, can exceed the review model's window. From then on every review fails with `CONTEXT_WINDOW_EXCEEDED`, and compacting again does not help.
- Out-of-process children keep their own permission systems after the parent's delegation call is allowed.
- A tool row from another package shows the icon when it is built on the `DisclosureRow` primitive; a row with other markup shows none.
- Deferred: clicking a tool row's shield opens a detail view of that call's review.
- Deferred: cache breakpoints in the LLM layer for routes that need explicit markers; an option to ask the user above a chosen risk; incremental review context that summarizes earlier reviews to save input tokens.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
