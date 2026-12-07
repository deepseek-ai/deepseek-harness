---
description: "Bounded static host environment metadata helpers shared across telemetry packages."
kind: "package-reference"
---

# @deepseek-ai/dsh-host-environment

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-host-environment` reads bounded static host metadata (OS name/version/build, native and binary architecture, CPU model/core counts, and physical memory) once per caller lifetime. It registers no Cordis service and caches nothing; each caller owns its snapshot lifetime and query bounds.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Call `collectEnvironment({ timeoutMillis, maxOutputBytes, signal })` once per reporting lifetime and reuse the snapshot. `environmentTelemetryFields(snapshot)` flattens available scalar attributes while keeping failure reasons on `missing_fields`.

```ts
import { collectEnvironment, environmentTelemetryFields } from '@deepseek-ai/dsh-host-environment'

declare const lifetime: AbortController
const snapshot = await collectEnvironment({ timeoutMillis: 5_000, maxOutputBytes: 16_384, signal: lifetime.signal })
const attributes = environmentTelemetryFields(snapshot)
```

Fields: `os_name`, `os_version` (Windows `major.minor.build.UBR` with `win32 <release>` fallback; `<platform> <release>` elsewhere), `os_version_full`, `os_build`, `os_arch`, `app_arch`, `cpu_model`, `cpu_logical_count`, `cpu_physical_core_count`, `memory_total_bytes`, and `missing_fields`.

<a id="model-experience"></a>
## Model Experience

None, as this package reads static host metadata and registers nothing model-facing.

#### KV Cache effect

None; collection does not modify model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Platform queries are Windows and macOS only** — other platforms mark `os_version_full`, `os_build`, `os_arch`, and `cpu_physical_core_count` as `unsupported`.
- **Bounded, uncached queries** — callers own memoization; commands that exceed `timeoutMillis` or `maxOutputBytes`, or fail under host policy, omit only dependent fields.

### Dev Note

<a id="dev-note"></a>

None.
