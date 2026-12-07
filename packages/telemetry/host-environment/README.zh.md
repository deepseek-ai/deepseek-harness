---
description: "供遥测相关包复用的有界静态主机环境信息采集辅助库。"
kind: "package-reference"
---

# @deepseek-ai/dsh-host-environment

[English](README.md) | 中文

## 概述

`@deepseek-ai/dsh-host-environment` 在每个调用方生命周期内有界读取一次静态主机信息（操作系统名称/版本/构建号、原生与应用架构、CPU 型号与核心数、物理内存）。它不注册 Cordis 服务，也不做缓存；快照生命周期与查询上限由调用方自行持有。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

在每个上报生命周期内调用一次 `collectEnvironment({ timeoutMillis, maxOutputBytes, signal })` 并复用快照。`environmentTelemetryFields(snapshot)` 展平可用标量属性，失败原因保留在 `missing_fields` 中。

```ts
import { collectEnvironment, environmentTelemetryFields } from '@deepseek-ai/dsh-host-environment'

declare const lifetime: AbortController
const snapshot = await collectEnvironment({ timeoutMillis: 5_000, maxOutputBytes: 16_384, signal: lifetime.signal })
const attributes = environmentTelemetryFields(snapshot)
```

字段包括：`os_name`、`os_version`（Windows 为 `major.minor.build.UBR`，不可用时回退 `win32 <release>`；其它平台为 `<platform> <release>`）、`os_version_full`、`os_build`、`os_arch`、`app_arch`、`cpu_model`、`cpu_logical_count`、`cpu_physical_core_count`、`memory_total_bytes` 与 `missing_fields`。

<a id="model-experience"></a>
## 模型体验

无，因为本包仅读取静态主机信息，不注册面向模型的内容。

#### KV Cache 影响

无；采集不会修改模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **平台查询仅覆盖 Windows 与 macOS** — 其它平台将 `os_version_full`、`os_build`、`os_arch` 与 `cpu_physical_core_count` 标记为 `unsupported`。
- **有界且无缓存** — 缓存由调用方负责；超出 `timeoutMillis` 或 `maxOutputBytes` 或被主机策略拦截时，仅省略对应字段。

### 开发备注

<a id="dev-note"></a>

无。
