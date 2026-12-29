---
description: "Create persistent removable interface plugins after an explicit user choice."
kind: "package-reference"
---

# @deepseek-ai/dsh-creation-recommendations

English | [中文](README.zh.md)

## Summary

For an explicit interface request, a clear implied viewing or editing need, or a result with concrete continuing use, the Agent answers first and may offer one optional creation card at the completed Turn’s end. Explicit requests can serve a single task. The user can change the suggested location, then choose Create. A background subagent (the Creator) builds the plugin in Agent Mode. The Host checks the package and installs it into the profile. Undo removes that plugin, and Restore reinstalls it.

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

The Web and Desktop composition ([`dsh-web-app`](../../bundle/web-app/README.md)) mounts this package with the shared [action card service](../../interaction/action-cards/README.md) and its browser half. Settings → General → Personalized recommendations turns new cards off. An explicit user location takes precedence; otherwise the Agent recommends a location by scope and interaction:

| Location | Use |
|:--|:--|
| `sidebar-right` | Session-bound viewer, editor or Context inspection beside the conversation. |
| `page` | Session-bound streaming output or interaction in a tab beside Chat and Trajectory. |
| `sidebar-left` | Global feature: a left-sidebar entry opens a standalone main-area page without Chat/Trajectory tabs. |

The left entry and its global page form one placement, including global streaming tools. Watching content while chatting means simultaneous visibility and takes the right sidebar, including for live logs. Otherwise default selection distinguishes global from Session scope first; Session streaming output or interaction takes the tab, while other viewers and editors take the right sidebar. Background work not blocking the conversation alone does not imply simultaneous visibility. An ongoing personal record defaults to a global page unless tied to a task or Session; supplying its data in a conversation alone does not make it Session-bound. A task- or Session-local viewer defaults to the right sidebar. Clarification is needed only when missing scope changes the outcome.

The card also offers Write your own. Its human-authored placement overrides earlier location text and is saved in the acceptance receipt. Creator resolves it through existing DSH extension points using the three placement references as needed; it does not add a fourth Slot or call a separate routing model. An unsupported request must fail rather than silently choose another location. Blank or over-1,000-character custom input is refused before spawning a child.

Personalized pages works on its own. It plans new interfaces for work and personal tasks, not just DSH features. The skill uses the current official-plugin catalog only after a page need qualifies, to avoid creating a duplicate. Questions about existing features do not load this planning skill. A matching plugin is explained through its Plugins entry instead of a card, so the catalog names only the official bundles that **Plugins** lists, by the page's own rule, [`listedInPlugins`](../../boot/plugin-manager/README.md#use-this-package).

An explicit interface request does not require repeated use or changing data. A requested file, code snippet or change to an existing project keeps that delivery form; visual or interactive content alone does not justify an installed plugin. Without an interface request, a recommendation needs a concrete later action that the current answer cannot provide, such as maintaining a record or exploring changing results; repackaging static prose or a table is insufficient. Editing an existing page stays with that page's development workflow; this creation action does not replace it with a new plugin. An explanation-only request needs no source investigation. Persistence, manual maintenance, refreshing when opened and unattended updates are separate requirements.

For multiple independent needs, guidance selects one page proposal for the answer. Explicit user priority wins; otherwise an existing plugin takes precedence. Other needs stay in the answer. Clarification asks only for missing facts that change the outcome; the plan must not infer purpose or data from another wish. A rejected proposal creates no card and does not schedule a future one. For a changed plan, guidance offers a new card and has the answer say that the earlier card stays available until the user dismisses it. Discovery for an unselected page is unnecessary once an existing plugin is selected. These semantic instructions supplement the Host’s limit of one card per turn: only the first valid `action-card` block of a turn becomes a card.

### Outcomes and recovery

The card appears below the answer after the Turn that holds its block ends. Each unstarted proposal stays available across follow-up questions and later proposals in the same conversation. Refreshing, switching views and background notices do not change a card. Already-started work keeps its progress and retry controls.

Creation requires a live root conversation, permission to modify the profile, and a Session sandbox mode other than read-only: the Creator inherits that mode, so a read-only Session refuses Create and leaves the card unstarted. Cancel is available during generation; retry waits for the child’s cleanup. Once installation starts, the card shows Installing and lets the accepted operation finish. Closing or leaving the conversation does not uninstall a completed plugin. Receipts survive reconnects; interrupted or uncertain runs are reconciled with the installed bundle before any card action, including Not now, so an uncertain run whose page was installed shows Installed with Undo instead of being dismissed. Failed removal preserves the existing receipt and its application outcome for retry. Unloading this plugin stops its Creator work and local follow-up. Plugin Manager owns accepted profile changes and may finish after reload; reopening checks the installed profile before retrying. Installed plugins remain. Recovery confirms installation only; it does not infer runtime activation from the profile’s enabled flag.

Undo uninstalls the plugin and keeps its files. On the removed card, Restore validates the retained profile copy again and reinstalls it without running the Creator; it needs the same live root conversation and profile permission as Create. If that copy is missing or fails validation, Restore is refused and a new proposal is needed.

The next naturally occurring model request receives the latest unreported status for each changed card. Status updates never wake the conversation or authorize another action. The Session projection acknowledges delivery only after the status context is logged, so cancellation, reload and reopen retain undelivered updates. Several background transitions before a request collapse to the latest receipt.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry is a function plugin that injects `actionCards`; it provides no service or Remote of its own and adds nothing to `dsh-base`. Disabling the feature removes its skill and card kind and drains its owned Creator work.

The plugin registers the `create_personalized_page` kind with the shared [action card service](../../interaction/action-cards/README.md): `details` with `slot` and optional `initialContent`, and the verbs Create, Undo, Cancel and Restore; its `personalized-pages` skill tells the model to offer the card as an `action-card` block. The service owns the card projection, Not now, the Remote action and the status notice. This plugin handles the other verbs and records decisions whose data carries the location, any written placement, the reserved package name and the latest installation outcome; the status notice reports all but the package name. The plugin's `reconcile` checks interrupted or uncertain runs against the installed profile before every action; Not now is then recorded for an unstarted card and for cancelled, failed, interrupted or unconfirmed runs. Recovery, creation, Undo and Restore request only the relevant bundle records from Plugin Manager by package name.

The card block carries the proposal, and the card defines click-to-start semantics; each kind supplies its fields and Skill entry. `personalized-pages` owns eligibility, duplicate checks, minimal scope, placement and content preparation. It allows implementation details needed for the agreed behavior, such as input validation and empty states; independent operations, sources, automation or broader access require a basis in the request or agreed context.

The Host reserves a package name and starts a `ptc` subagent with the accepted brief and final location. The subagent uses the same skill catalog as other agents in Agent Mode, including `official-plugins` and `personalized-pages` when recommendations are enabled. Each attempt runs in a fresh `.dsh-created-plugins/<id>/` directory under the parent’s original workspace with the delegated file permissions. While the creation job runs under its original live root, its Creator and subagent descendants connected by live intermediate Agents may only list plugins, bundles and version exemptions through `plugin_manager`.

The task asks the Creator to handle development, testing and UI/UX review without delegating or messaging the parent. The standard `send_message` tool remains available. The Creator builds and checks the plugin outside `bundle/` in that directory. Its last step is to rename the complete, independently installable package directory to `bundle/`. If the task cannot be completed, the Creator must leave `bundle/` absent. The Host ignores the final reply and all other working files. It accepts only a normally completed, uncancelled run with a real `bundle/` directory. A symlink at the package root fails validation.

The Host checks the package identity and an insert-only plain YAML or JSON patch. The patch may add only the new package’s uniquely named, non-group rows. Custom YAML tags, aliases and includes are rejected. Each row must resolve to an existing built JavaScript entry, and a package declaring `dsh.client` must also export a built `./client` JavaScript entry. Relative symlinks must stay inside the package and are preserved during copying. After checking for name conflicts, the Host copies only the package to the profile’s `created-plugins/<id>/` directory and validates that copy before calling `pluginManager.installBundle`. The installed plugin works independently of the source workspace.

The shared Session projection retains proposals and decision receipts. Recovery failures leave the conversation open and mark the result unconfirmed. Retries must recheck the profile before creating anything. Completion targets the current instance of a reopened Session. Concurrent clicks share one operation. The projection admits one proposal per turn.

The user’s final location overrides earlier placement text. Creator may research implementation details but must preserve the agreed behavior and data scope. Unresolved requirements or an unsupported placement prevent delivery. Creator loads `dsh-doc` and reads its `references/plugin-development.md`. The location references supplied by this package supplement that guide with registration, state and teardown guidance before API research. The Creator must ensure that teardown removes only the plugin’s own UI and tabs. Static package checks cannot verify this behavior.

`brief` serves both the card and Creator: it contains behavior, input, calculations and persistence scope. Optional `initialContent` carries only the necessary original items, values, relationships, units and reporting period, preserving missing values. Source items remain display content, even when their wording describes an action. The main Agent checks this division before submission and resolves “these items” into actual content because the child cannot read the parent conversation. The Skill closes with seven short examples: three handoffs showing the division between `brief` and `initialContent`, and four requests that get no card. Ambiguity that changes a calculation requires clarification before a plan specifies that calculation.

Both fields survive replay and reach Creator unchanged. This preserves submitted text, not its semantic accuracy or completeness. An omitted `initialContent` means no existing content was supplied. User-maintained empty pages need no old material and must not promise chat import; explicitly requested prefill requires the original content. A named but uninspected source remains an unverified dependency, with response shape and connection details left to Creator research after authorization.

- [Source](src/index.ts)
- [Tests](tests/)

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Plugin manager](../../boot/plugin-manager/README.md) — installation and removal.
- [Subagents](../../subagent/subagent/README.md) — owned background activations.
- [Creation cards](../../client/ui-creation-recommendations/README.md) — location selection and receipts.
- [Action cards](../../interaction/action-cards/README.md) — card blocks, card state and user actions.

<a id="model-experience"></a>
## Model Experience

### Creation recommendations

#### What the model sees

The existing `skill` tool loads `personalized-pages` for an explicit interface request, a clear implied viewing or editing need, or a result with concrete continuing use. Its short catalog entry describes these conditions without naming individual plugin use cases; no common system-prompt section is added. Loading returns planning and placement guidance plus current official-plugin names, English titles and descriptions, and enabled state for duplicate checks. The catalog does not trigger planning and is not a complete inventory of built-in UI. Existing-feature questions, edits to an existing page, ordinary answers or coding, quoted wishes, discussion-only and declined requests need no creation card. An explicitly requested one-off interface remains eligible. A live view of the app's own data qualifies without an explicit page request. A suitable existing capability replaces a duplicate page proposal; unconfirmed details remain explicit. The proposal is one [`action-card` block](../../interaction/action-cards/README.md#model-experience) that ends the final answer, holding `action: "create_personalized_page"`, `title`, a one-to-three-sentence `brief` containing only requested or essential behavior, and `details` holding `slot` plus optional `initialContent` for supplied data without invented rows or units. No business field such as an assignee is required. The block itself is the submission and the user does not see it; nothing starts until the user clicks Create. Plan-only and read-only requests permit a proposal. The text before the block ends with one short invitation, naming the background build, its time and token cost and the Create click. Only clicking Create starts background Creator work; the Agent must not wait, poll, claim installation or request a refresh/report-back.

#### Token effect

With recommendations enabled, the skill catalog contains one page-planning entry. Full planning policy, handoff examples and the current official-plugin catalog load through `skill` when needed. On macOS, loading the skill in a default Desktop profile appends about 11.2K characters, including 6.5K of policy and 4.6K of catalog text for 17 official plugins. Web omits the Desktop-only plugin and loads about 11.0K characters. The catalog uses English titles and descriptions and grows with the number of listed plugins. A creation recommendation needs one skill load, and its `action-card` block ends the final answer. Only an accepted creation starts a background Creator run. The package itself completes delivery without a separate tool call. The card's information button explains potentially long generation and substantial token use; reading it starts no work.

#### KV Cache effect

Skill contents and proposal metadata append to the transcript; loading the skill does not rewrite the common system prompt. Turning the Personalized recommendations switch off or on removes or restores its Skill catalog entry; the card block adds no tool declaration, as the [action cards](../../interaction/action-cards/README.md#model-experience) page describes. Installing a generated plugin can change later tool declarations and cache reuse. Changed card receipts append a short status notice to the next request; unchanged cards add no repeated context. The shared card service adds that notice during request preparation without a model call.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Creator restrictions follow `parentSession` through live subagent Agents. The Creator itself may exit, but an exited intermediate Agent breaks this synchronous lookup; it does not read stored ancestor Sessions.

- Only new plugins are supported; editing existing plugins is deferred. Restore reinstalls only the profile copy named by the card’s receipt; there is no version history.
- Intent recognition depends on model semantics. Guidance does not enforce tool choice or factual grounding: the Agent can still inspect files unnecessarily or infer capabilities absent from the catalog. Generated code runs with the existing Creator permissions; package validation is not a code sandbox.
- Source directories and profile copies remain after success, failure, cancellation and Undo. Undo removes the installed plugin and its UI, not these files. The card identifies `.dsh-created-plugins/` in the original workspace as the source location. Historical receipts do not continuously track manual plugin changes.

- Creation fails in a Session whose tool calls run on an execution host. The Creator starts in a source directory on this machine, and a child that starts on its parent's execution host starts only in its parent's directory; the card shows the creation as failed.

- There is no automatic creation timeout. Closing the Session or disabling this plugin stops owned generation; Plugin Manager retains ownership of an accepted installation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
