---
description: "Read available browser device information synchronously without an authenticated connection."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-device-info

English | [中文](README.zh.md)

## Summary

Read available browser, operating-system and device-class descriptions before or after login. The client reads the page's User-Agent and browser features on demand. The caller decides how to use or store the result.

## Table of Contents

- [Best-effort collection](#best-effort-collection)
- [Use the plugin](#use-the-plugin)
- [Interpret results](#interpret-results)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="best-effort-collection"></a>
## Best-effort collection

User-Agent rules interpret the fields the page can read. Browser features help identify iPads using a desktop Mac User-Agent. A supplied field and its `missing` entry are mutually exclusive.

<a id="use-the-plugin"></a>
## Use the plugin

The package root registers the Client plugin for Cordis Loader. The `/client` entry exposes `ctx.deviceInfo.getClientInfo()`, which reads the current page synchronously. Import the `DeviceInfoService` interface and result types from `@deepseek-ai/dsh-client-ui-device-info/types`.

The default Web app mounts the plugin alongside [Device Hub](../../host/device-hub/README.md#register-devices). Device Hub collects after browser login and uses the result to supplement its directory. Other consumers choose when to read, transmit, or display the result.

<a id="interpret-results"></a>
## Interpret results

Every result has `source: 'browser'`, a `missing` entry for each unavailable field and an `evidence` entry for each available field. Sources are `user-agent` and `browser-feature`.

The `browserName` and `browserVersion` fields describe the same recognized browser. The `formFactor` field describes a device class. Generic device names and reduced User-Agent placeholders are omitted from `model`.

<a id="model-experience"></a>
## Model Experience

### Device descriptions

#### What the model sees

`ctx.deviceInfo.getClientInfo()` returns a description to its caller without adding model messages, tools or prompt fields. A consumer owns any use of that description in a model request.

#### Token effect

Collection adds no tokens to a model request.

#### KV Cache effect

Collection does not modify model request prefixes or cache keys.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Browser disclosures are optional and can be reduced or spoofed. The limited fallback rules do not cover every browser or device, and cannot recover an exact hardware model or OS version that the available signals do not distinguish.
- Collection does not query the Host machine's hardware or operating system, and does not return serial numbers or stable device identifiers.
- Collected descriptions do not verify a remote device's identity. Authentication, device association and persistence belong to consumers.

### Dev Note

The [types module](src/types.ts) defines the browser result and its missing fields. [Browser collection](src/browser.ts) owns the read from the current page. [Device Hub](../../host/device-hub/README.md) documents the HTTP request fields used in the login device directory.
