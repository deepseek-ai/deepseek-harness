---
description: "Configure a shared auxiliary model and override the model and reasoning effort for individual tasks."
kind: "package-reference"
---

# @deepseek-ai/dsh-auxiliary-model

English | [中文](README.zh.md)

## Summary

Choose a shared default model and reasoning effort in your profile’s `cordis.patch.yml`. Session titles, model translation and Timeline reports default to the shared auxiliary model. Auto review defaults to the conversation model. You can override the model and reasoning effort for each task independently.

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

The base bundle provides `auxiliary-model`. Set [preferences](../../../docs/config-catalog.md#deepseek-aidsh-auxiliary-model) in the profile’s `cordis.patch.yml`. Each operation reads the current settings once at the start.

Each task has an independent `auxiliary-model-<task>` row. The base bundle supplies rows for `session-title`, `timeline-report`, `translation` and `auto-review`. Patch only the row you need. A later patch for the same row replaces its entire `config`. Omit `model` to follow the task’s declared default.

```yaml
- id: auxiliary-model
  config:
    default: { model: automatic }
- id: auxiliary-model-session-title
  config: { model: auxiliary, reasoningEffort: 'off' }
- id: auxiliary-model-timeline-report
  config: { model: conversation }
- id: auxiliary-model-translation
  config:
    model: { provider: deepseek-official, model: deepseek-flash }
```

`automatic` looks for the exact `deepseek-flash` model on `deepseek-account`, then `deepseek-official`. Only an absent provider or missing listing advances to the next candidate. If neither offers Flash, the task uses the conversation model. An error returned by the adapter or an inference failure stops the operation. The DeepSeek adapter can return its last known or bundled catalog when its remote listing fails. A missing required conversation model raises `AUXILIARY_MODEL_UNAVAILABLE`.

An explicit task effort applies to any model selection. Only tasks following the auxiliary model inherit its effort when they have none. Otherwise the caller chooses the effort. If an inherited model lacks the requested effort, the service warns and leaves the choice to the caller. An unsupported effort on a model pinned to the task fails the request.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Plugins call `AuxiliaryModel.bindSlot(ctx, { id, label, defaultModel })` on activation. Call `resolve(conversation, signal)` on the returned handle. Pass the returned `route` to `llm.prepareCall` and use `effortFor(model)` in its configuration callback. This checks effort against the adapter that will send the request. Disabling a plugin unregisters its task and preserves saved choices. Compositions without the service use the conversation model. Cancellation ends the wait immediately. Concurrent tasks share a pending Flash lookup until the adapter or catalog changes. Unload waits for admitted lookups, so an adapter that never settles can delay shutdown.

To make a new task configurable, insert one row in the plugin’s bundle patch. Set `name` to `@deepseek-ai/dsh-auxiliary-model/slot` and `id` to `auxiliary-model-` followed by the declared task name. Providers that implement the same task share one row.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [LLM service](../llm/README.md) — model discovery, preparation, and streaming.
- [Model configuration](../../../docs/user/guide/providers.md) — provider setup and model selection.
- [LLM capability family](../README.md) — provider adapters and related services.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the selected model route; callers own model-visible inputs and request controls.

#### KV Cache effect

The resolver sends no model input. A changed selection can change the provider or model used by subsequent auxiliary requests; each caller owns the request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Availability is provider-owned** — selecting a route does not verify credentials, quota, or exact-model support; request preparation and the provider own those checks.
- **Fallback requires caller context** — the resolver does not infer a Session or select a chat model when the caller supplies none.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
