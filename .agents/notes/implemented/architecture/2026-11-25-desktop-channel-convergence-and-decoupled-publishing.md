# Agent Note: Converge Desktop update channels on stable and decouple target publication

Status: implemented

English | [中文](2026-11-25-desktop-channel-convergence-and-decoupled-publishing.zh.md)

## Problem

Early Desktop builds embedded `nightly` as the default update channel, wrote unversioned `userData/desktop/settings.json` files without distinguishing implicit defaults from deliberate developer opt-in, exposed **Update channel** directly in General Settings, and bound CI publication and rollout to the single channel embedded at build time. Shipping aggressive experimental builds on `nightly` under those rules would push experimental payloads to ordinary installations whose packaged default or unversioned preference pointed at `nightly`, while delivering the same signed release to both `stable` and `nightly` required building and notarizing two separate packages.

Converging ordinary users onto `stable` while keeping `nightly` usable for opt-in testing requires separating the build-embedded channel marker, the target publication channel, the client's unlocked selection state, and the feed metadata headers that allow an update gateway to distinguish locked legacy requests from explicit opt-in requests.

## Decision

The [Desktop settings rules](../../../../apps/desktop/README.md#local-desktop-settings) distinguish public channels `stable` and `develop` from opt-in `nightly`. Legacy files lack evidence of a deliberate nightly choice. Migration must preserve explicit consent without inferring it from a package marker or a version suffix.

[Packaging](../../../../apps/desktop/packaging/README.md) defaults `DSH_DESKTOP_UPDATE_CHANNEL` to `stable`. The publisher selects the feed independently of the signed package marker. Rollback uses `DESKTOP_PUBLISH_ROUTE.channel` rather than `manifest.source.channel` so it restores the route that actually received the release.

Startup writes `"version": "1"` to new settings and migrates valid unversioned settings in place. It removes unversioned `updates.channelUnlocked` and resets an unversioned `nightly` selection to `stable`. Malformed or unsupported documents remain untouched. Version `"1"` and `updates.channelUnlocked: true` together permit `nightly`. Choosing a public channel neither grants nor revokes this eligibility.

`DesktopUpdateProvider` subclasses `electron-updater`'s `GenericProvider` and attaches non-secret source headers (`x-dsh-config-version`, `x-client-update-channel`, `x-client-channel-source`, `x-client-version`, `x-client-bundled-dsh-version`, `x-client-platform`, `x-client-arch`, and `x-client-device-id` from `<userData>/.updaterId`) exclusively on `.yml` feed requests while keeping `.zip`, `.exe`, and `.blockmap` payload downloads header-free.

## Channel vocabulary and feed routing

The package marker, publication target, effective channel and feed URL serve different purposes. With no saved channel a `develop` package defaults to `develop` and other packages default to `stable`. A stable feed can carry an RC or alpha release. Automatic downgrades remain disabled. External routing for legacy nightly requests depends on the source headers below.

| Feed endpoint | Request condition | Served metadata |
|---|---|---|
| `stable[-mac].yml` | Any request | Current `stable` channel metadata |
| `nightly[-mac].yml` | Missing `x-dsh-config-version: 1` or `x-client-channel-source: explicit` | Current `stable` channel metadata |
| `nightly[-mac].yml` | Both `x-dsh-config-version: 1` and `x-client-channel-source: explicit` | Current `nightly` channel metadata |

Un-unlocked `nightly[-mac].yml` requests receive the live same-platform `stable` feed object rather than a third frozen baseline YAML, so `stable` publications, staged rollouts, and rollbacks apply uniformly to `stable[-mac].yml` and un-unlocked `nightly[-mac].yml` callers while CDN and gateway caches separate locked and unlocked responses.

## Distribution constraints

- **External feed gateway routing (#9204)**: Edge or update-service routing for `/dsh-desk/feeds/<target>/<feed>.yml` enforces the header table above outside this repository before `nightly` stops mirroring `stable` builds; client startup, migration, and channel switching do not depend on gateway cutover timing.
- **Website distribution.** The website installer requires a `stable` package marker independently of which feeds carry the package.
- **Account-scoped rollout headers (#9204)**: Reporting an authenticated user identifier header on feed requests remains separate work until a dynamic update distribution backend consumes it.

## Alternatives considered

**Use a separate channel for each version suffix.** That would multiply feeds and signing choices without distinguishing legacy defaults from user consent. A release label does not select an update audience.

**Use separate settings versions for upgrades and new installs.** Once the ambiguous nightly default is removed, both use the same eligibility check. A second schema version would introduce a branch with no distinct behavior.

**Build separate signed installers per target channel.** Rebuilding and re-notarizing identical source commits solely to flip `dshDesktopUpdateChannel` doubles macOS notarization and Windows EV signing work and prevents promoting a verified build across channels; decoupling target publication channels from the retained package's embedded marker eliminates duplicate builds.

**Attach source headers to every updater HTTP request.** Putting custom client headers onto `updater.requestHeaders` forwards them to COS/CDN `.zip`, `.exe`, and `.blockmap` range downloads, risking cache fragmentation and cross-origin header rejections; scoping headers to `.yml` requests inside `DesktopUpdateProvider.httpRequest` keeps binary delivery unchanged.

**Return HTTP `204 No Content` when no update applies.** `electron-updater` 6.8.9 `GenericProvider` parses `.yml` bodies unconditionally and treats empty `204` responses as invalid update metadata errors; feeds instead return valid YAML whose version is less than or equal to the client's installed version when no upgrade applies.

## Consequences

- Users can switch between `stable` and `develop` without accepting nightly builds. Unlocking `nightly` requires the separate warning confirmation.
- Legacy installations upgrade to `"version": "1"` as higher releases become available on their current feed without enabling automatic downgrades; keeping unversioned migration logic in `DesktopSettingsFile.initialize()` covers installations that skip intermediate releases.
- Feed promotion and rollback follow the chosen publication route. Website downloads remain subject to the separate package marker check.
- Every `.yml` check carries explicit versioned source metadata (`x-dsh-config-version: 1` and `x-client-channel-source: explicit` after unlock) so an external gateway can isolate `nightly` experiments from un-unlocked `nightly[-mac].yml` callers without changing binary download caching.
- `userData/desktop/settings.json` validation rejects unsupported `version` strings loudly instead of silently overwriting newer or corrupted configuration files.
