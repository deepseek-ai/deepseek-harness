---
description: "Configure a shared auxiliary model and override the model and reasoning effort for individual tasks."
kind: "package-reference"
---

# @deepseek-ai/dsh-auxiliary-model

English | [中文](README.zh.md)

## Summary

Choose the shared default model and reasoning effort under **Settings → Models**. Set task overrides on the corresponding page in **Plugins**. Titles, translation and Timeline reports default to the shared auxiliary model. Auto review defaults to the primary model. Tasks cannot reference one another.

Auxiliary requests can send user content to a different provider and incur charges. Select **Use primary model** to keep a task with the current conversation’s provider. Bing and Google use their own translation services. These choices leave the primary model unchanged. See [auxiliary models and session log uploads](../../../docs/user/guide/providers.md#auxiliary-models).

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

Set `model`, `reasoningEffort` and `candidates` directly in the [shared configuration](../../../docs/config-catalog.md#deepseek-aidsh-auxiliary-model) on the `auxiliary-model` row. Each operation reads the current settings once at the start.

The base bundle keeps a separate `auxiliary-model-<task>` preference row for each built-in task, even while its plugin is disabled. The task names are `session-title`, `timeline-report`, `translation` and `auto-review`. A later patch replaces the target row’s entire `config`. Set the task’s `model` to `primary` for the current conversation’s model, `auxiliary` for the shared model or a provider and model pair for a fixed choice. Omit it to follow the task’s declared default. Tasks cannot reference other tasks.

```yaml
- id: auxiliary-model
  config:
    model: automatic
    candidates:
      - { provider: deepseek-account, model: deepseek-flash }
      - { provider: deepseek-official, model: deepseek-flash }
- id: auxiliary-model-session-title
  config: { model: auxiliary, reasoningEffort: 'off' }
- id: auxiliary-model-timeline-report
  config: { model: primary }
- id: auxiliary-model-translation
  config:
    model: { provider: deepseek-official, model: deepseek-flash }
```

The shared `model` accepts `automatic` (the default) or a provider and model pair. Automatic checks the exact pairs in `candidates` in order. The example shows the default order. Only an absent provider or missing listing advances to the next candidate. If none match, the task uses the primary model. An adapter error or inference failure stops the operation. The DeepSeek adapter can use a cached or bundled catalog if its remote listing fails. A missing required primary model raises `AUXILIARY_MODEL_UNAVAILABLE`.

An explicit task `reasoningEffort` applies to every model source. If unsupported, preparation fails with `UNSUPPORTED_REASONING_EFFORT` before dispatch. Without a task override, titles and translation use the lowest supported level and ignore the shared effort. Timeline and Auto review inherit the shared effort only when following the auxiliary model. An unsupported inherited level produces a warning and leaves the adapter default in effect.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Declare a task at activation with `AuxiliaryModel.bindSlot(ctx, { id, label, defaultModel, defaultEffort })`. The `lowest` policy uses the selected model’s lowest supported effort. The `inherit` policy permits the shared effort. Controls appear on the declaring bundle’s Settings tab. Pass `'builtin'` as the third argument for a hidden or standalone plugin. Matching declarations share a single listing until their last owner unloads. Conflicting declarations fail.

A third-party bundle supplies its own preference row with `name: '@deepseek-ai/dsh-auxiliary-model/slot'`. Its ID must be `auxiliary-model-` followed by the declared task ID. Profile overrides apply only while that row is active. For a plugin mounted by the Loader, resolving a task with a missing or disabled preference row emits a warning and uses the declared defaults.

The caller supplies the primary provider and model directly or through a lazy reader. Call `slot.resolve(primary, signal)`, then pass the returned `route` and `configure` to `ctx.llm.prepareCall(route, signal, configure)`. The bound adapter supplies the supported efforts. Without the service, the slot uses the primary model. Cancellation ends the caller’s wait. Concurrent tasks share an in-flight lookup for the same pair until the adapter or catalog changes. Unload waits for pending lookups.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [LLM service](../llm/README.md) — model discovery, preparation, and streaming.
- [Live configuration forms](../../../docs/cookbook/adding-a-settings-card.md) — persistence and live configuration updates.
- [LLM capability family](../README.md) — provider adapters and related services.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the selected model route; callers own model-visible inputs and request controls.

#### KV Cache effect

The resolver sends no model input. A changed selection can change the provider or model used by subsequent auxiliary requests; each caller owns the request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Availability is provider-owned** — selecting a route does not verify credentials, quota, or exact-model support; request preparation and the provider own those checks.
- **Fallback requires caller context** — the resolver cannot infer the primary model from a Session. The caller must provide it when the task needs that route.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
