---
description: "Native directory-picker surface: provider of the directory.browser.native Component Factory, the renderless driver of the local Desktop or Host OS chooser for workspace-directory flows."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-directory-picker-native

English | [中文](README.zh.md)

## Summary

This package provides the native directory-picking surface as the reusable Component Factory `directory.browser.native`. Its renderless definition opens the operating system's own chooser on the local machine for each workspace directory request and reports one outcome: a picked path, a cancellation, or a failure. The web-app roster registers it in every browser; [`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.md)'s browser half selects it and fills the three directory-flow holes declared by `ui-workspace` when the Host serves native picking.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Compose the web-app bundle only. Its roster already carries this Factory; the adaptive `directory-picker` row inside the bundle mounts a backend and the browser half of [`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.md) selects this Factory on a host that resolves to `native`. Adding a concrete backend row beside the adaptive row fails loud (duplicate `directoryPicker` service). When a workspace add or picker flow opens a directory request, the user sees the operating system's folder dialog; the picked path is adopted by the workspace flow, and cancelling closes the dialog.

In the local Electron application, this flow uses the narrow preload directory-picker bridge. Cancellation and failure never retry through the Host chooser. Ordinary Web uses the Host call; the separate browse composition always lists Host directories.

### When to choose it

Choose this surface when the browser runs on the same machine as the Host, so an OS dialog can open there. Choose the [`-browse`](../ui-directory-picker-browse/README.md) surface when the browser is remote or in-process and no local chooser exists. Both provider Factories are always registered, and the adaptive picker's browser half chooses between them from host facts at boot; switching the interaction is not a composition change.

Access: the Factory definition is registered only while the current Peer may call `directoryPicker/pick`. The owner always has access. The package itself occupies no slot; without a selector such as the adaptive picker's browser half, the definition simply has no caller.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`ctx.slots.registerFactory()` installs the definition under the `remoteAccess.whenAccess('directoryPicker/pick', …)` grant; withdrawing the grant unregisters it and the next grant registers it again. The definition declares `DirectoryFlowOwnerProps` as its input props and `NativeFlowInjected` as its injected face, and takes the local Desktop preload bridge when present or the Host remote call otherwise. It arms once per rising `open` edge, so re-renders never launch a second chooser; settlements ride a ref so the answer reaches the owner's latest handlers. An unmount (HMR replacing the definition) discards the settlement wholesale: the wire carries no per-request abort, so the native chooser survives until answered and its answer lands nowhere. The node half is an empty `apply` that keeps the plugin on the host roster.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the picking surface is not enough. They move from the browser half to the host backend and the slots it fills.

- [dsh-host-directory-picker-native](../../host/directory-picker-native/README.md) — the OS chooser backend this surface drives.
- [ui-workspace](../ui-workspace/README.md) — declares the directory-flow slots and owns the picking conversation.
- [ui-directory-picker-browse](../ui-directory-picker-browse/README.md) — the in-app browsing alternative for remote and in-process deployments.
- [Web client architecture](../../../docs/subsystems/web-client.md) — how browser plugin rows load and register slots.

-----

<a id="model-experience"></a>
## Model Experience

None, as the directory chooser is browser chrome; nothing here reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the native chooser fits. They are current package constraints, not a general picker comparison or a task backlog.

- **No cancellation of an open chooser** — the wire has no per-request abort, so a chooser already on the local display cannot be closed from the browser; a discarded settlement is ignored.
- **Local carriers only** — the Electron dialog selects local paths; ordinary Web opens the Host chooser. Remote-browser and in-process deployments use the `-browse` composition. Platform failures surface through the owner's retryable folder dialog.
- **Linux automatic selection** — without zenity or kdialog, the Host selects browse even in Desktop; the Electron dialog is not used.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
