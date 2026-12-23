---
description: "Shared model-execution policy for session-title providers: route, bounds, cancellation, request logging, and stream assembly."
kind: "package-library"
---

# @deepseek-ai/dsh-session-title-llm

English | [中文](README.zh.md)

## Summary

`dsh-session-title-llm` executes one prepared auxiliary title request under consistent execution controls. Each provider supplies its own system instruction, user input, source-message attribution and output interpretation. This package resolves the route, caps the input, output, and end-to-end duration, keeps caller cancellation effective throughout streaming, records the exact model-visible request, and assembles the stream. Invalid or late operational results reject before a title can be replaced.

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

As a deployment, configure this policy through the [first-prompt](../session-title-first-prompt-llm/README.md) or [all-prompts](../../experimental/session-title-all-prompts-llm/README.md) provider plugin. As a provider author, build your own prepared input and execute it through the shared function.

### Executing a provider request

Register the provider on `ctx.sessionTitle` and call `bindSessionTitleModel(ctx, page)` once when the plugin starts. A second provider registration throws. Pass the returned `slot` with `system`, `input` and `messageSeqs` to `executeSessionTitleLlm` on each request.

The optional `page` tells clients where to display the title controls. The first-prompt provider uses the default `'builtin'` for its hidden bundle. Pass `'bundle'` only for a row in a visible bundle, as the all-prompts provider does.

Every request carries `currentTitle`, the latest accepted title snapshot the service captured for the call, including an accepted fallback. A provider decides whether to use it: the all-prompts provider anchors only a provider-sourced title, including one inherited from a different provider, and treats fallback, user, and absent titles as initial generation. The first-prompt provider ignores `currentTitle`.

<a id="title-model"></a>
### Route and failure contract

Both title strategies default to the shared auxiliary model and use its lowest supported reasoning effort, regardless of the shared effort setting. Set `config.model` and `config.reasoningEffort` in the [`auxiliary-model-session-title` entry](../../llm/auxiliary-model/README.md) to override that choice. An unsupported explicit title effort stops the request before dispatch.

The primary model’s route comes from the logged `request/header`. A refresh before the first request needs a model that can resolve without that route. The executor checks the complete input before dispatch, prepares the adapter call and logs the exact request as `session/title-llm-request`. The deadline includes model selection. Cancellation, timeout and operational errors reject the call, even if the adapter returns a late result. The provider receives the assembled content, model identity and `stop`, `tool-calls` or `max-tokens` finish reason.

### Configuration

<a id="configuration"></a>

Each provider requires these execution controls and its own title-length targets.

| Key | Default | Meaning |
|---|---|---|
| `maxInputBytes` | required | UTF-8 byte ceiling for the prepared user input |
| `maxOutputTokens` | required | Title output-token cap, independent of conversation requests |
| `timeoutMs` | required | End-to-end deadline within the runtime timer limit |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the generation path; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

Both providers share execution limits, model and reasoning selection, cancellation, request logging and stream assembly. Each owns prompt wording, title-length targets and output interpretation.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config schema and validation, route resolution, request bounds, dispatch, logging, and stream assembly |

### Request flow

The executor checks the complete input against `maxInputBytes`. It passes the title slot’s `configure` function to `ctx.llm.prepareCall()` to select an effort supported by the bound adapter. The function records the exact input, output cap, and resolved effort in `session/title-llm-request`, then dispatches through the same captured adapter generation under the shared deadline. `purpose: 'session-title'` supplies attribution only. The request has no agent-loop identity and does not enter conversation history. Generation failures preserve the request record. The package declares `session-title` in `LlmRequestPurposeMap`; importing its public entry loads that declaration.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the generation policy is not enough. They move from the service it plugs into to the provider plugins that consume it.

- [Session title service](../session-title/README.md) — the title service, fallback behavior, and provider registration contract.
- [Session title subsystem](../../../docs/subsystems/session-title.md) — durable title state and the auxiliary request record.
- [First-message title provider](../session-title-first-prompt-llm/README.md) — titles from the first eligible human message.
- [All-messages title provider](../../experimental/session-title-all-prompts-llm/README.md) — titles from every eligible human message.
- [Session package map](../README.md) — adjacent persistence, projection, title, and telemetry packages.

-----

<a id="model-experience"></a>
## Model Experience

### Auxiliary title request

#### What the model sees

The title model receives the provider-owned system instruction and one user message containing the provider-owned input. The executor records and dispatches those exact values without reconstruction; the framing and the output instruction belong to each provider, which the [first-prompt](../session-title-first-prompt-llm/README.md) and [all-prompts](../../experimental/session-title-all-prompts-llm/README.md) READMEs document.

#### Token effect

The title request consumes tokens for the prepared input and up to `maxOutputTokens` for reasoning and output. It leaves the main agent's history, token limit and reasoning effort unchanged.

#### KV Cache effect

No main-request invalidation. Auxiliary cache reuse is provider-specific: this executor dispatches the provider's exact system prompt and input, so reuse depends on how each provider frames successive revisions.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the accepted generation shapes. They are current package constraints.

- **Provider-interpreted output** — the executor returns assembled content blocks and the terminal finish and does not accept or reject them; each shipped provider's README owns its acceptance policy.
- **Whole-input byte ceiling** — it rejects prepared input over `maxInputBytes` rather than truncating it.
- **Reasoning budget** — the configured effort can exhaust the title output cap before the model returns text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
