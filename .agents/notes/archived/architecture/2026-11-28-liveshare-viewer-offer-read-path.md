# Agent Note: LiveShare viewer offer read path

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-28-liveshare-viewer-offer-read-path.zh.md)

## Problem

The `share-viewer` policy computes its bindings for every reader call, for every Session row an `allows()` filter checks in `session/list`, `session/search`, `workspace/follow`, and the `session/control` baseline, and for every Session notification the Gateway forwards to a reader. Every computation read the [plugin method catalog](../feature/2026-11-02-liveshare-plugin-method-catalog.md) to intersect the platform's offer with the share's selection, and the catalog was rebuilt from the Typert registry each time.

The rebuild also read display metadata. For each registered method whose package no bundle title named, it resolved the package and read its `package.json` and up to eight `locale/*.json` files synchronously, once per method rather than once per package. A reader's Session list over S owner Sessions therefore cost S rebuilds on the Node main thread. On a local disk one reader opening the page blocked the owner for seconds; a network filesystem multiplies each read by its round trip. The decision itself never used that data: it reads only plugin keys and endpoint names, and the package name and titles exist for the owner's share dialog.

Bundle titles were absent in practice. The host read the plugin manager once, at mount, only when it was already active, so on a Host where it started later every component grouped by its namespace and no component of a core profile bundle was recognized.

## Decision

Both readers of the catalog in [`shareable-catalog.ts`](../../../../packages/experimental/liveshare/src/host/shareable-catalog.ts) group the registry through one `PluginGroupingReader`, which answers from the bundle list the plugin manager reported:

- `shareableEndpointOffer` returns plugin keys and endpoint names. The `share-viewer` policy and the owner's `setCapabilities` check read it through the share host's `offeredEndpoints`, so a selection is accepted against exactly what a decision can expose.
- `shareableViewerCatalog` returns the same rows with the package name, localized titles, and method descriptions for `liveshareShares/capabilities`. Its separate metadata reader runs at most once per row package per call; a component no bundle title names reads its own title files when the owner opens the dialog.

`EndpointOfferCache` keeps the offer together with the registry snapshot and grouping reader it was built from. The registry hands out the same descriptor objects for as long as a registration lives, so an element-wise comparison of the current snapshot detects a registration, a withdrawal, or a re-registration in one pass, and a new grouping reader regroups.

The share host reads the bundle list through `ctx.inject(['pluginManager'])`, each time a plugin manager becomes available. Until one has reported, the offer and the catalog are empty: no plugin method is offered while core components cannot be told apart. A listing that settles after its manager went away applies nothing, and a failed listing leaves the offer empty and is logged. A report, a registry change, or a withdrawal calls `remoteAccess.invalidate()`, so open reader snapshots match the next decision.

The policy reads the offer only for a share whose global switch is not `none`.

## Alternatives considered

**Memoize the existing catalog, titles included.** This removes the repeated reads but keeps the decision's answer tied to display metadata it does not use, and the first build after every change still reads the disk on the decision path.

**Invalidate the cache through the registry's `subscribe()`.** The cache would trust a notification it cannot verify; comparing the snapshot costs one pass over the descriptors per decision and cannot miss a change. The host still subscribes, but only to recompute open reader snapshots.

**Offer namespaces until the bundle list arrives.** That is the behavior that exposed core components; an empty offer for the moments before the plugin manager answers costs a reader nothing it was entitled to.

**Store the offered endpoints on the share record.** This removes the read entirely but freezes an offer that must follow the installed plugins: an endpoint a plugin stops registering would keep being granted.

**Make `remote-access` policies asynchronous.** A policy could then await a cached refresh, but that widens a public interface every non-owner principal uses to fix one caller, and moves latency into the decision.

## Consequences

A reader decision performs no filesystem call, whatever the composition installs. Its offer cost is one registry snapshot and one pass over it; grouping and sorting run only after the registry or the bundle list change. The cache retains one snapshot array and the offer rows built from it.

A Host without a plugin manager, or whose plugin manager cannot list its bundles, offers share viewers no plugin method. A stored selection that names a namespace row which a reported bundle now groups exposes nothing until the owner saves it again.

## Testing

[`host-viewer-capabilities.spec.ts`](../../../../packages/experimental/liveshare/tests/host-viewer-capabilities.spec.ts) mounts the share host on a real Typert registry and remote-access service. It registers a method from a package no bundle title names after the share exposed every method, so decisions rebuild the offer, and observes that `existsSync`, `readFileSync`, and `statSync` are never called. It follows the reader's own access snapshot and observes it recompute when a method registers, when it withdraws, and when a plugin manager that started after the host reports its bundles; core components stay out of the offer. Further cases cover a replaced plugin manager, a listing that settles after its manager went away, and a failed listing. [`shareable-catalog.spec.ts`](../../../../packages/experimental/liveshare/tests/shareable-catalog.spec.ts) covers offer and catalog parity, one metadata read per package, and cache reuse and invalidation; [`viewer-access-policy.spec.ts`](../../../../packages/experimental/liveshare/tests/viewer-access-policy.spec.ts) covers the policy not reading the offer for a share that exposes no plugin method.
