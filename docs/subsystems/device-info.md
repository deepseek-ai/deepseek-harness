# Device information

English | [中文](device-info.zh.md)

The optional [device-info plugin](../../packages/host/device-info/README.md) collects available descriptions from the current browser or local operating system. The [collection principles](../../packages/host/device-info/README.md#best-effort-collection) define how it combines available signals and represents missing fields. Consumers own transmission, device association and persistence.

The [package reference](../../packages/host/device-info/README.md#interpret-results) defines field meanings, source limitations, direct collection entries and cancellation behavior. The service interface below is shared by Host and Client implementations.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [CollectedDeviceInfo](../../packages/host/device-info/README.md#interpret-results)

Source: [`packages/host/device-info/src/types.ts`](../../packages/host/device-info/src/types.ts)
<!-- END GENERATED cordis-surface -->
