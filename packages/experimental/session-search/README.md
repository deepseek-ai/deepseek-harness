---
description: "Give agents tools to search and read earlier sessions from the current workspace."
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-session-search

English | [中文](README.zh.md)

## Summary

Give agents five read-only tools to search and read earlier sessions in the current workspace. Search uses the Host's session search index. Web and Desktop include this experimental plugin and leave it off by default.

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

In **Plugins**, expand **Experimental**, select **Session search**, and choose **Enable**. DSH uses the shipped copy without a download. **Disable** removes the profile layer and leaves the plugin listed under **Experimental**.

To enable the bundle through a [profile](../../boot/app-boot/README.md#profiles), add `@deepseek-ai/dsh-experimental-session-search` to `dsh.profile.bundles` in the profile's `package.json`. If HMR is off, restart the application to apply changes.

With HMR enabled, switching the bundle on or off registers or removes the five session search tools in the running Host. The built-in `chat` preset excludes these tools. In the other built-in presets, including `minimal`, the change takes effect on the next model request.

This bundle enables Agent search tools. The sidebar searches the same index without it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) inserts the Host group `optional-session-search`, which registers the tools in the global tool layer. Later profile patches can override its rows by id. The [profile composer](../../boot/app-boot/README.md) owns patch ordering and errors.

The group mounts only the tools. They search through the Host's `ctx.sessionSearch` and read traces and events through the Host's `ctx.sessionQuery`, so switching the bundle off releases no index.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Capability implementation](../tool-session-query/README.md)

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [capability implementation](../tool-session-query/README.md), which owns model context and results.

#### KV Cache effect

The layer adds no request content directly; the capability implementation owns cache effects from tools, prompts, and results. If toggling the bundle changes a live Session’s tool list, it invalidates that Session’s cached request prefix once.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Search remains restricted to authorized workspaces.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
