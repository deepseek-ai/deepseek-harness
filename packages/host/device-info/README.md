---
description: "Collect available browser and local system information without an authenticated connection."
kind: "package-reference"
---

# @deepseek-ai/dsh-device-info

English | [中文](README.zh.md)

## Summary

Collect available device, browser and operating-system descriptions before or after login. System collection reads operating system and hardware information from the machine running the collector. Browser collection interprets signals exposed to the current page. Each result identifies its source and explains missing fields. Collection is on demand and does not store or transmit the result.

## Table of Contents

- [Best-effort collection](#best-effort-collection)
- [Collect information](#collect-information)
- [Use the plugin](#use-the-plugin)
- [Interpret results](#interpret-results)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="best-effort-collection"></a>
## Best-effort collection

The collector uses available system and browser signals to return the most complete description they support. Browser interpretation uses local rules, without a User-Agent parsing library, device-model database or remote lookup. A supplied field and its `missing` entry are mutually exclusive; an unavailable source does not discard fields obtained elsewhere. Reported names and inferred device classes retain their meanings and do not establish a physical device's identity.

<a id="collect-information"></a>
## Collect information

The direct entries work without a Cordis context. Import `collectBrowserInfo` from `@deepseek-ai/dsh-device-info/browser` in a browser, or `collectSystemInfo` from `@deepseek-ai/dsh-device-info/system` in Node. The shared result types are exported from `@deepseek-ai/dsh-device-info/types`.

```ts
import { collectBrowserInfo } from '@deepseek-ai/dsh-device-info/browser'

const controller = new AbortController()
const description = await collectBrowserInfo(controller.signal)
```

The `/browser` entry also exports `readBrowserRequestInfo(headers)` for synchronous collection from an HTTP request's User-Agent and Client Hints. It accepts Fetch `Headers` or lowercase Node request headers. Use `BROWSER_DEVICE_HINTS` for the `Accept-CH` response value when requesting more detailed hints. The result may include a Chrome OS build from the User-Agent and identifies which fields were advertised or inferred.

```ts
import { collectSystemInfo } from '@deepseek-ai/dsh-device-info/system'

const controller = new AbortController()
const description = await collectSystemInfo({
  timeoutMillis: 5000,
  maxOutputBytes: 16384,
  signal: controller.signal,
})
```

System queries have explicit execution and output limits, applied separately to each command or metadata-file read. Each limit must be an integer from 1 through 2147483647; direct calls reject invalid limits with `DEVICE_INFO_INVALID_LIMIT`. Cancellation rejects system collection after its started processes and file streams close. Browser cancellation rejects promptly and discards a late Client Hints response; the browser API itself cannot be cancelled.

<a id="use-the-plugin"></a>
## Use the plugin

The package root loads the Host service; `/client` loads the browser plugin. Both expose `ctx.deviceInfo.collect(signal)` with the shared `DeviceInfoCollector` interface. The Host service uses `queryTimeoutMillis` (default 5000) and `queryMaxOutputBytes` (default 16384) as per-query bounds. Disposing either plugin cancels its outstanding collections and waits for their settlement.

The plugin is optional and has no default profile mount. Consumers decide when to collect and how to transmit or display the result. The service reads its own execution environment: a collector running on a remote Host describes that Host, not its connected browser.

<a id="interpret-results"></a>
## Interpret results

Narrow the `CollectedDeviceInfo` union by `source`: `system` describes the local machine and `browser` describes the page's environment. Both include a `missing` map containing fixed reasons for unavailable fields. Each available browser field also has an `evidence` entry: `client-hints`, `user-agent` or `browser-feature`.

### System results

System results distinguish the kernel release, OS product version, native architecture and process architecture. Hardware `model` is the system-reported product code or name; `modelName` is a separately reported friendly name. The `cpuModel` field describes the processor. Empty values and recognized OEM placeholders are omitted.

| Platform | Hardware description sources |
|---|---|
| macOS | `sysctl hw.model` supplies `model`, with `system_profiler SPHardwareDataType` as a fallback. The profiler also supplies `modelName`. `manufacturer` is unsupported. |
| Windows | `Win32_ComputerSystem` CIM properties supply `manufacturer` and `model`. `modelName` is unsupported. |
| Linux | DMI files `sys_vendor` and `product_name` under `/sys/class/dmi/id` supply `manufacturer` and `model`. If no model is obtained, `/proc/device-tree/model` is tried. Its text is retained without splitting out a manufacturer. `modelName` is unsupported. |

macOS OS product fields come from `sw_vers`; Windows fields come from the Registry. Native architecture and physical core count use macOS `sysctl` or Windows CIM. Other Node platforms supply available Node OS fields and mark these queries unsupported. If macOS omits its native-architecture query value, `architecture` remains absent; collection does not infer it from the process architecture.

### Browser results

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
- Hardware names depend on the reporting system and may be incomplete or describe a virtual machine. Collection does not return serial numbers or stable device identifiers.
- Collected descriptions do not verify a remote device's identity. Authentication, device association and persistence belong to consumers.

### Dev Note

The [result types](src/result-types.ts) define each source's fields and reasons for missing data. [System collection](src/system.ts) and [browser collection](src/browser.ts) interpret those fields.
