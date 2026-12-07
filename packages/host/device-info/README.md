---
description: "Collect available browser device information without an authenticated connection."
kind: "package-reference"
---

# @deepseek-ai/dsh-device-info

English | [中文](README.zh.md)

## Summary

Collect available browser, operating-system and device-class descriptions before or after login. Collection runs on the client using browser APIs and User-Agent rules, or reads HTTP request headers sent by a browser; it never queries the Host machine's hardware or operating system. Each result identifies its source and explains missing fields. Collection is on demand and does not store or transmit the result.

## Table of Contents

- [Best-effort collection](#best-effort-collection)
- [Collect information](#collect-information)
- [Use the plugin](#use-the-plugin)
- [Interpret results](#interpret-results)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="best-effort-collection"></a>
## Best-effort collection

The collector uses available browser signals to return the most complete description they support. Browser interpretation uses local User-Agent rules and standard browser APIs, without a User-Agent parsing library, device-model database or remote lookup. A supplied field and its `missing` entry are mutually exclusive; an unavailable source does not discard fields obtained elsewhere. Reported names and inferred device classes retain their meanings and do not establish a physical device's identity.

<a id="collect-information"></a>
## Collect information

The direct entry works without a Cordis context. Import `collectBrowserInfo` from `@deepseek-ai/dsh-device-info/browser` in a browser. The shared result types are exported from `@deepseek-ai/dsh-device-info/types`.

```ts
import { collectBrowserInfo } from '@deepseek-ai/dsh-device-info/browser'

const controller = new AbortController()
const description = await collectBrowserInfo(controller.signal)
```

The `/browser` entry also exports `readBrowserRequestInfo(headers)` for synchronous collection from an HTTP request's User-Agent and Client Hints. It accepts Fetch `Headers` or lowercase Node request headers. Use `BROWSER_DEVICE_HINTS` for the `Accept-CH` response value when requesting more detailed hints. The result may include a Chrome OS build from the User-Agent and identifies which fields were advertised or inferred.

Browser cancellation rejects promptly and discards a late Client Hints response; the browser API itself cannot be cancelled.

<a id="use-the-plugin"></a>
## Use the plugin

The package root registers the Client plugin for Cordis Loader without adding Host behavior or Host device queries; `/client` loads the browser plugin. The browser plugin exposes `ctx.deviceInfo.collect(signal)` with the `DeviceInfoCollector` interface. Disposing the plugin cancels its outstanding collections and waits for their settlement.

The plugin is optional and has no default profile mount. Consumers decide when to collect and how to transmit or display the result.

<a id="interpret-results"></a>
## Interpret results

Every result has `source: 'browser'` and includes a `missing` map containing fixed reasons for unavailable fields, plus an `evidence` entry for each available field: `client-hints`, `user-agent` or `browser-feature`.

Client Hints take priority. Limited User-Agent matching supplements missing browser, OS and Android model information; hardware and OS details are used only when the platform agrees. Browser features distinguish iPads that report a desktop Mac User-Agent. The raw User-Agent is used locally and is not returned. Unsupported or denied Client Hints do not prevent these fallbacks; fields filled by a fallback identify that source in `evidence`.

The `browserName` and `browserVersion` fields describe the same recognized browser; `formFactor` describes a device class, not a model. Generic device names and recognized reduced-UA placeholders are omitted from `model`. The `osVersion` field interprets supported version signals at their available precision, while `platformVersion` retains the raw Client Hint. In particular, a Windows platform hint is an API contract version, not a Windows release. The low-entropy `mobile` flag and both brand lists remain as reported; brand lists may contain fictitious GREASE entries, so their first entry is not a preferred browser name.

See the [Client Hints API](https://developer.mozilla.org/en-US/docs/Web/API/NavigatorUAData/getHighEntropyValues) and [platform-version specification](https://wicg.github.io/ua-client-hints/#sec-ch-ua-platform-version) for the browser-defined field meanings.

<a id="model-experience"></a>
## Model Experience

### Device descriptions

#### What the model sees

`ctx.deviceInfo.collect(signal)` returns a description to its caller without adding model messages, tools or prompt fields. A consumer owns any use of that description in a model request.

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
