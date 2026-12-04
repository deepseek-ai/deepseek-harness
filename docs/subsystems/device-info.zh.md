# 设备信息

[English](device-info.md) | 中文

可选的 [device-info 插件](../../packages/host/device-info/README.zh.md)从当前浏览器或本机操作系统采集可用的描述。[采集原则](../../packages/host/device-info/README.zh.md#best-effort-collection)定义如何组合可用信号及表示缺失字段。消费方负责传输、设备关联和持久化。

[包参考](../../packages/host/device-info/README.zh.md#interpret-results)定义字段含义、来源限制、独立采集入口和取消行为。以下服务接口由 Host 和 Client 实现共用。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdeviceinfo--deviceinfocollector"></a>

### `ctx.deviceInfo` — `DeviceInfoCollector`

On-demand collection in the current execution environment, without storage or transmission.

```ts cordis-catalog
/**
 * Collect a fresh description from the current browser or local operating system.
 * @param signal - cancellation of this collection, combined with the plugin lifetime.
 * @returns available information and fixed reasons for unavailable fields.
 * @throws when cancelled; source-specific failures otherwise omit dependent fields.
 */
collect(signal: AbortSignal): Promise<CollectedDeviceInfo>
```

Types: [CollectedDeviceInfo](../../packages/host/device-info/README.zh.md#interpret-results)

Source: [`packages/host/device-info/src/types.ts`](../../packages/host/device-info/src/types.ts)
<!-- END GENERATED cordis-surface -->
