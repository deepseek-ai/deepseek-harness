---
description: "In-app directory-browsing surface: provider of the directory.browser.web Component Factory, the Miller-column Select Workspace Directory dialog used by workspace directory flows."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-directory-picker-browse

English | [中文](README.zh.md)

## Summary

This package provides the in-app directory-browsing surface for the Web GUI as the reusable Component Factory `directory.browser.web`: a Select Workspace Directory dialog that lists, navigates, and creates folders through the Host, with no operating-system chooser involved. The web-app roster registers the Factory in every browser independently of which backend the Host mounted; [`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.md)'s browser half selects it and fills the three directory-flow holes declared by `ui-workspace`. Choose the browse interaction when the browser is remote or in-process and no local OS chooser exists; local deployments may prefer [`-native`](../ui-directory-picker-native/README.md).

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

Compose the web-app bundle only. Its roster already carries this Factory; the adaptive `directory-picker` row inside the bundle mounts a backend and the browser half of [`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.md) selects this Factory on a host that resolves to `browse`. Adding a concrete backend row beside the adaptive row fails loud (duplicate `directoryPicker` service). The same dialog is also registered as the reusable `directory.browser.dialog` Factory for an owner with its own directory source: the owner renders it through the slot renderer with its listing call, optional creation, state, and callbacks, and the Factory injects this package's translated labels. When a workspace flow opens a directory request, the user sees the in-app dialog: a header with the path breadcrumb and an editable path zone, then a single full-width level until a row is selected, after which the row splits into level and children columns.

### Navigating and creating

Step through folders, edit the path directly, or filter the last pane by prefix; a Host-flagged hidden entry stays hidden until the footer toggle reveals it. **New folder** opens a nested create dialog targeting the selected folder and selects what it creates; **Open** adopts the selected folder, falling back to the listed level. Confirming a directory is the picked path; dismissing the dialog is the cancellation.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The dialog is this package's `DirectoryBrowser.tsx`, a 680×500 Miller-column view (clamped on short or narrow viewports) built from ui-primitives atoms; the owner supplies the listing call and optionally child creation, and workspace picks reach the Host `listDirectory` and `createDirectory` primitives through `ctx.uiWorkspace`. Its copy lives in this package's `directory-browser` locale namespace, whose typed dictionaries in `locales.ts` register in one call. `ctx.slots.registerFactory()` installs two definitions: `directory.browser.web`, with `DirectoryFlowOwnerProps` as input props and `BrowseFlowInjected` (the listing/creation callbacks and translated copy) as its injected face, and `directory.browser.dialog`, which accepts any owner's listing source and optional creation call while injecting this package's translated labels. An owner whose source the dialog's own title does not describe, such as another machine, passes a localized `title`, which replaces the dialog's heading and accessible name. Both depend on no parent declaration and live for this plugin's fiber. Browse failures stay inside the dialog's own alert surfaces, so neither definition drives the owner's `onError` arm. The node half is an empty `apply` that keeps the plugin on the host roster.

The New folder and Cancel actions use the shared [Button](../ui-primitives/README.md)'s inset hairline, which preserves their layout border and keeps the stroke complete at fractional button widths.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the picking surface is not enough. They move from the browser half to the host backend and the slots it fills.

- [dsh-host-directory-picker-browse](../../host/directory-picker-browse/README.md) — the directory-listing backend this surface drives.
- [ui-workspace](../ui-workspace/README.md) — declares the directory-flow slots and owns the picking conversation.
- [ui-directory-picker-native](../ui-directory-picker-native/README.md) — the native OS-chooser alternative for local deployments.
- [Web client architecture](../../../docs/subsystems/web-client.md) — how browser plugin rows load and register slots.

-----

<a id="model-experience"></a>
## Model Experience

None, as the directory browser is browser chrome; nothing here reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the current browse surface. They are current package constraints, not a general file-browser comparison or a task backlog.

- **No search, no multi-select, and no rename or delete** — the dialog lists and creates directories; a target is reached by navigating, editing the path, or filtering the last pane by prefix.
- **Hidden-entry filtering is client-side** — the Host always lists hidden entries and flags them, so the toggle changes only what the dialog renders.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
