---
kind: upgrade-guide
description: Custom persistent PTC providers must report state loss to preserve the model reminder after a host reset.
---

# State-loss notifications from persistent PTC providers

English | [中文](guide.zh.md)

## Change

Previously, `PtcToolRegistry.reset(agent)` queued a model reminder whenever the provider's `release(agent)` succeeded. The registry now delivers the reminder on `ptc-runtime/state-lost`. The built-in Node provider emits this event.

## Migration

1. In a custom `PtcRuntime` with `retainsState` enabled, call `ctx.emit('ptc-runtime/state-lost', this, owner)` once when a previously usable environment becomes permanently unavailable. Pass the exact `stateOwner` supplied to `run`.
2. Verify that releasing an environment with retained variables adds a reminder to the Agent's next model request. Releasing the same owner again should add none.
