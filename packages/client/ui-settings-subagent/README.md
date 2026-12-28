---
description: "The Subagent settings page on the dsh web client's Plugins page: delegation depth and capacity over the subagent namespace, and the default Subagent model and the models agents may choose over subagent-model-selection, on one page with one save."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-subagent

English | [中文](README.zh.md)

## Summary

Open **Plugins** in the sidebar and select **Subagent** in the Official group to set how deep and how wide delegation may go, which model subagents use by default, and which models agents may choose for their subagents. The page groups the two Host namespaces, `subagent` and `subagent-model-selection`, under one save; it exists while the Host serves either and shows the sections it serves.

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

**Limits** holds **Maximum recursion depth** and **Subagent parallelism limit** side by side, stacking on narrow screens; the information button beside each label discloses its rule — a two-row depth example, and the count that capacity bounds — and a draft that is not a whole number in range blocks the save and says so under the field. Depth yields to a tool's own maximum; capacity counts every live subagent under one main agent across all levels, the main agent excluded.

**Model selection** starts with **Allow agents to choose models for Subagents**. Turning it on shows the list of authorized models. Turning it off hides the list and retains the selections. If model selection is already enabled in an older configuration, **Save** is available once to apply the default model authorization. Opening the page writes nothing.

**Default Subagent model** stays on the second row in both modes. It applies when the agent omits a model and the delegation tool has no model of its own. Choose **Same as parent agent** to clear the override.

The first checkbox, **Same as parent agent**, belongs to no provider. It follows the calling Agent's current model. The default is always checked and locked, even when it is the parent model. You can save with just the default. Choosing another default restores the previous item's manual selection, including after saving and reopening the page.

Each provider starts expanded. Click its name or arrow to collapse or expand its models. When providers share a display name, the group headings and default model menu append their provider IDs in parentheses. Each row shows the model ID followed by the display name when it differs. **Select all** and **Deselect all** work even when the group is collapsed. They affect only that provider’s available, unlocked models. They leave the parent option and other providers unchanged.

The authorization list shows saved models that providers no longer advertise under **Saved but currently unavailable**. You can uncheck any model in this group unless it is the current default, in which case you must first choose another default. An unavailable model appears in the default model menu only if it is the saved default or the default selected in the current draft.

If one provider fails to load, the page reports the failure and keeps the other groups visible. If the catalog fails to load, choose **Retry** in the default model menu in either mode. The menu stays open and shows a spinner in place of **Retry** for at least 800 ms.

One **Save** writes both sections through their own namespaces, each fenced by the revision its draft read. The writes are independent: a section the Host refuses keeps its draft with the failure reported while the other lands, and a model draft a newer Host revision superseded is reported as a conflict to discard rather than overwriting the newer routes. Leaving the page drops every draft.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row the client module system serves the browser half for. The browser half binds each namespace through `ctx.configForms.get`: `SubagentLimitsCardController` stages the limits over the shared `SettingsFormModel` of `ui-primitives`, with a field spec that admits safe whole numbers at or above each field's floor; `SubagentModelSelectionCardController` keeps its own draft because its selections save as one revision-fenced `mutate` (clearing the default route unsets it), loads `remote.models.catalog()` once the form is ready, joins the stored routes with it, and re-reads the catalogue on `llm/adapters-updated` and `settings/document-updated` while a connection reset drops its draft. `subagentCardFace` composes the two into the one face `SubagentCard` renders inside the shared `SettingsForm`, whose save validates both and writes the dirty ones. The page registers into the Plugins page's `plugins.item` slot through `ctx.configForms.whileServed` over both namespaces.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-plugin-manager](../ui-plugin-manager/README.md) — the Plugins page and the `plugins.item` slot the page registers into.
- [ui-settings](../ui-settings/README.md) — the settings scope and the served-namespace watch the page rides.
- [ui-primitives](../ui-primitives/README.md) — the settings form model and fields the limits section renders.
- [tool-subagent](../../subagent/tool-subagent/README.md) — the delegation tools that register both namespaces.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings surface that registers no model surface.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Clearing the default restores the deployment value** — **Same as parent agent** removes the user override; a composition that sets its own `defaultModel` falls back to that route, which the page reports as a failed save.
- **The catalogue re-reads on three signals only** — adapter changes, document commits, and reconnects; a provider that starts advertising without any of them shows up on the next of those or on **Retry**.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
