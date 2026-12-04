---
description: "Retrieve remote settings with persistent fallback and bounded requests."
kind: "package-reference"
---

# @deepseek-ai/dsh-remote-config

English | [中文](README.zh.md)

## Summary

Keep the latest validated remote settings available across requests and restarts. Failed requests retain the last usable settings; a first launch without a cache uses conservative defaults. Retrieval runs in the background and never changes the selected update channel or enables plugins itself.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The private Desktop Host bundle is hidden from the plugin manager and enables `remote-config` by default. Set `disabled: true` in a profile patch to stop retrieval. The npm CLI composition does not include this plugin. A custom composition requires `storageDomain` with a configured backend.

Only the fixed configuration endpoint receives identity headers. `X-Harness-Anonymous-User-Id` carries the Harness-home UUID. When the account profile ID is available, `X-Harness-User-Hash` carries the lowercase hexadecimal SHA-256 digest of its original UTF-8 string. Each refresh reads the current identity and omits unavailable fields.

```yaml
- id: remote-config
  disabled: false
  config:
    endpoint: https://harness.deepseek.com/api/v0/config
```

Requests accept YAML with `schema_version: 1`, a nonempty `revision`, and `features`. Supported feature fields are optional `recommended_update_channel` (`stable`, `develop`, `nightly`) and `auto_enable_experimental_plugins` (default `false`). Unknown fields are ignored. Without a usable configuration there is no channel recommendation. Revisions are opaque identifiers, not sortable versions.

Read `ctx.remoteConfig.get()` after declaring a `remoteConfig` injection. Reads return immutable snapshots without disk or network I/O. Consumers own all resulting product behavior. No detection event is emitted.

| Setting | Default | Meaning |
|---|---|---|
| `refreshIntervalMs` | 1200000 | Delay after a successful request |
| `retryIntervalsMs` | [120000, 300000, 600000, 1200000, 1800000] | Failure delays; the last repeats |
| `jitterRatio` | 0.1 | Symmetric fractional scheduling jitter |
| `timeoutMs` | 10000 | Complete-response deadline |
| `maxResponseBytes` | 65536 | Maximum decoded bytes before YAML parsing |

Redirects, non-200 responses, unsupported schema versions and invalid fields count as failures. One request runs at a time. Shutdown cancels requests and waits for pending storage work.

<a id="reading-and-subscribing"></a>
### Reading and subscribing

Different clients, or the same client at different times, may receive different settings. Each call to `get()` reads the current immutable snapshot. Each subscription immediately receives that snapshot, then receives the first usable configuration and changes to known feature values. Changes to revision, source or retrieval time alone do not trigger another callback. A failed refresh retains the last usable settings.

For example, an update plugin can pass the current recommendation to its own update UI. Here `recommendations.setTarget` represents consumer code; an absent channel clears the target.

```typescript
ctx.effect(() => ctx.remoteConfig.subscribe(({ features }) => {
  recommendations.setTarget(features.recommended_update_channel)
}))
```

Consumers own the effect lifetime and user decisions. A new subscription after restart delivers the current snapshot again. An update UI can remember a dismissed target channel and consult that decision before showing another prompt.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [controller](src/controller.ts) loads the cache once, publishes usable values in memory, and schedules the next request after completion. The [request adapter](src/request.ts) bounds the complete response before parsing. Equality compares normalized supported fields and revision, so unchanged responses update only in-memory retrieval time.

The [storage adapter](src/cache.ts) uses domain `remote_config`, local version 1. With the default JSON backend it writes `$DSH_HOME/storages/remote_config/snapshots/current.json`. The saved endpoint must match the configured endpoint. Cache data has no expiry. The JSON backend backs up records that fail configuration validation and treats malformed JSON or unsupported record versions as absent. The next successful fetch writes a fresh record. A failed save retains the new in-memory configuration and retries persistence after a later successful fetch.

The [logger bridge](src/logger.ts) accepts structured records and defaults to the owning Cordis logger. Configuration changes, recovery and distinct failures are logged; identical successes and repeated identical failures are suppressed. Bodies and raw errors are excluded. A failed external logger emits one independent warning. The bridge does not itself provide a file sink or log rotation.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Storage domains](../../storage/storage-domain/README.md) — persistent typed data.
- [Application boot](../app-boot/README.md) — profile patches.
- [Desktop](../../../apps/desktop/README.md) — private composition.

<a id="model-experience"></a>
## Model Experience

None, as configuration retrieval adds no model messages or tools.

#### KV Cache effect

This package changes no model request tokens or reusable prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Desktop consumers for channel recommendations and experimental plugin preferences are pending.
- Cache lookup uses the endpoint alone. After an account switch, a restored snapshot can belong to the previous account. Before serving account-specific configuration, scope cached snapshots and in-flight responses to the requesting identity.
- A cached configuration can remain stale indefinitely while retrieval fails. Applications requiring expiration must define that policy before consuming it.

<a id="dev-note"></a>
### Dev Note

None.
