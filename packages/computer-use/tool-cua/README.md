---
description: "Choose which Agent presets can operate authorized desktop applications and how they call native Computer use."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-cua

English | [中文](README.zh.md)

## Summary

Enable Computer use for one Agent preset while the Host's native provider is running. Choose a standalone program or a raw tool for PTC. Other presets keep their own settings and application grants remain on the Host.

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

Add this row to the preset's `config.plugins`. Omit the row or set `disabled: true` alongside `name` to disable the tool, instructions and skill for this preset. Turning off Computer use on the Plugins page withdraws it from every preset and preserves each preset's choice.

```yaml
- id: tool-cua
  name: '@deepseek-ai/dsh-tool-cua'
  config:
    exposedTool: cua_run_code
```

Legacy mode and the MCP server use the default [`config.exposedTool`](../../../docs/config-catalog.md#deepseek-aidsh-tool-cua) value of `cua_run_code`. Agent Mode selects `cua` for `tools.cua` inside `run_code`. A native preset can select `cua` for direct calls. Chat and Minimal omit the row. Chat also limits native tools to web search and fetch. To enable Computer use in a copy of Chat, also add the selected tool name to the [native registry allowlist](../../core/tool-registry-native/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details</summary>

[The plugin](src/index.ts) subscribes to the Host's optional `cuaTools` service in the preset scope. Unloading the provider withdraws the contributions from every preset. Updating a preset affects new Agents while existing Agents retain their preset revision.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Computer use](../cua/README.md) covers permission settings, runtime requirements and operation instructions.
- [Agent presets](../../preset/agent-preset/README.md) describes plugin lists.

<a id="model-experience"></a>
## Model Experience

### Computer use

#### What the model sees

The selected tool, its [operation instructions](../cua/README.md#model-experience) and the optional `computer-use` skill belong to the same scope.

#### Token effect

Omitting the plugin removes the tool schema, instructions and packaged skill listing from the preset.

#### KV Cache effect

Changing tool availability can change the request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The Host must enable native Computer use. A provider configured with `agentPreset: false` supplies only the raw form.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context</summary>

None.

</details>
