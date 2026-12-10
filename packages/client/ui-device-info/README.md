---
description: "Read available browser device information synchronously without an authenticated connection."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-device-info

English | [中文](README.zh.md)

## Summary

Read available browser, operating-system and device-class descriptions before or after login. The client reads the page's User-Agent and browser features on demand. The request parser reads headers from one browser request. Both return synchronously and leave storage and transmission to the caller.

## Table of Contents

- [Best-effort collection](#best-effort-collection)
- [Collect information](#collect-information)
- [Use the plugin](#use-the-plugin)
- [Interpret results](#interpret-results)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="best-effort-collection"></a>
## Best-effort collection

Local User-Agent rules interpret the fields exposed by each source. The page reader checks browser features that distinguish iPads using a desktop Mac User-Agent. A supplied field and its `missing` entry are mutually exclusive.

<a id="collect-information"></a>
## Collect information

The direct entry works without a Cordis context. Import `getClientInfo` from `@deepseek-ai/dsh-client-ui-device-info/browser` in a browser. The shared result types are exported from `@deepseek-ai/dsh-client-ui-device-info/types`.

```ts
import { getClientInfo } from '@deepseek-ai/dsh-client-ui-device-info/browser'

const description = getClientInfo()
```

The `/browser` entry also exports `readBrowserRequestInfo(headers)` for synchronous collection from an HTTP request's User-Agent and Client Hints. It accepts Fetch `Headers` or lowercase Node request headers. Use `BROWSER_DEVICE_HINTS` for the `Accept-CH` response value when requesting more detailed hints. The result may include a Chrome OS build from the User-Agent and identifies which fields were advertised or inferred.

<a id="use-the-plugin"></a>
## Use the plugin

The package root registers the Client plugin for Cordis Loader. The `/client` entry exposes `ctx.deviceInfo.getClientInfo()` through the `DeviceInfoService` interface. Each call reads the current page synchronously.

The plugin is optional and has no default profile mount. Consumers decide when to collect and how to transmit or display the result.

<a id="interpret-results"></a>
## Interpret results

Every result has `source: 'browser'`, a `missing` entry for each unavailable field and an `evidence` entry for each available field. Browser results mark fields as `user-agent` or `browser-feature`. Request results mark fields as `client-hints` or `user-agent`. In a request, Client Hints supplement the User-Agent and can override its platform. Hardware and OS details from the User-Agent are used only when the platform agrees. Neither result returns the raw User-Agent.

The `browserName` and `browserVersion` fields describe the same recognized browser. The `formFactor` field describes a device class. Generic device names and reduced User-Agent placeholders are omitted from `model`. In a request, `platformVersion` retains the raw Client Hint, which on Windows is an API contract version. The request also retains both reported brand lists and the `mobile` flag. The brand lists can include fictitious entries.

See the [platform-version specification](https://wicg.github.io/ua-client-hints/#sec-ch-ua-platform-version) for the meaning of the request hint.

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

The [types module](src/types.ts) defines the browser result fields and reasons for missing data. [Browser collection](src/browser.ts) and [User-Agent rules](src/browser-ua.ts) interpret those fields.
