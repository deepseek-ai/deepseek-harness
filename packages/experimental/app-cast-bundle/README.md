---
description: "Compose application casting with native CUA and Desktop frame forwarding."
kind: "package-bundle"
---

# @deepseek-ai/dsh-app-cast-bundle

English | [中文](README.zh.md)

## Summary

This optional Desktop experiment automatically previews windows accessed during the current turn using CUA and GPU frame forwarding.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The [patch](cordis.patch.yml) is a profile composition for Desktop development. Native helpers and Desktop shared-texture modules must be built for the running platform. [Application casting](../app-cast/README.md) owns preview controls, configuration and capture lifetimes.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The patch uses the existing CUA row identities and one shared frame-forwarding row. macOS and Windows providers are selected by platform. The application casting plugin consumes the provider’s authorized window targets without changing model screenshot dimensions.

</details>

<a id="model-experience"></a>
## Model Experience

### Application operations

#### What the model sees

The [CUA composition](../cua-bundle/README.md#model-experience) supplies application operations. The preview adds no tools or images; `cua_run_code` remains the application-operation tool.

#### Token effect

CUA tools and explicit screenshots retain their normal token costs. Preview frames add none.

#### KV Cache effect

Preview updates do not modify cached request prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- This development experiment has no qualified packaged release. Windows capture requires validation on Windows hardware.

<a id="dev-note"></a>
### Dev Note

Installation and resource qualification are pending.
