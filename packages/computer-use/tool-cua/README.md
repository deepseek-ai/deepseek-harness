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

Add this row to the preset's `config.plugins` list. Omitting the row leaves Computer use off. With the row present, `config.enabled` defaults to `true`. Computer use requires both this setting and the profile switch on the Plugins page. Set it to `false` to turn off the tool, guidance and skill for this preset alone. Toggling the profile switch preserves each preset's setting.

```yaml
- id: tool-cua
  name: '@deepseek-ai/dsh-tool-cua'
  config:
    enabled: true
```

Set [`config.mode`](../../../docs/config-catalog.md#deepseek-aidsh-tool-cua) to `raw` to expose `cua` directly or as `tools.cua` inside `run_code`. Standard, Creator and the MCP server use the default `program`. PTC uses `raw`. Chat and Minimal omit the row. Chat also limits native tools to web search and fetch. To enable Computer use in a copy of Chat, also add the selected tool name to the [native registry allowlist](../../core/tool-registry-native/README.md).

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
