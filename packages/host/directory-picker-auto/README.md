---
description: "Adaptive directory picker: samples the web GUI host's situation when its Host face activates, mounts the matching native or browse backend, and advertises that choice to its browser half, which fills the workspace directory flows with the matching surface Factory."
kind: "package-reference"
---

# @deepseek-ai/dsh-host-directory-picker-auto

English | [中文](README.zh.md)

## Summary

`dsh-host-directory-picker-auto` chooses one directory-picking interaction each time its Host face activates, normally once per boot. In that activation the Host face samples the host's situation and mounts the matching native or browse backend as an in-memory Loader entry. It advertises that choice to every rendered page as one structured global. Its browser face then selects between two always-registered surface Factories and fills `ui-workspace`'s three directory-flow holes through the unified `directory.browser`. No picker request is added. That choice is fixed for the activation; a later Host-face activation samples again, while pages already open keep the advertisement they received.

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

Compose this one row when the same web-app composition must serve hosts that differ: local workstation sessions where a native chooser works, and remote or headless sessions where only the in-app browser works. The Host face samples the host when it activates and mounts the matching backend; the browser face reads that decision without a request.

### How the choice is made

`native` requires every signal that the operator can see the host display and the native backend can serve it: no remote-authority trust (`allowsRemoteAuthorities` is false), a loopback-only bind (read from the injected `webServer`), no SSH launch (the shared [launch-environment](../../util/launch-environment/README.md) predicate checks only inherited non-empty `SSH_CONNECTION`/`SSH_TTY`), and a servable display session — assumed on darwin and win32; on linux, `DISPLAY`/`WAYLAND_DISPLAY` plus a zenity or kdialog binary on `PATH`; never on any other platform. Anything ambiguous resolves to `browse`, which works everywhere. Sampling happens exactly once per activation of the Host face.

### No runtime override

The interaction is a launch decision sampled from host facts; there is no Config field or other runtime switch for it. A test or deployment that needs a particular interaction arranges the host facts that select it. Composing a concrete backend row directly is still supported for Host-only consumers of `ctx.directoryPicker`; it brings no browser face, because the picking surfaces are registered only by the static web-app roster. Composing the adaptive row together with a backend row fails loud (duplicate `directoryPicker` service).

### What the browser does with the decision

Both `ui-directory-picker-browse` and `ui-directory-picker-native` are rows of the web-app browser roster, so both register their Factory in every browser regardless of which backend exists. This package's browser face then:

- reads the advertisement synchronously during activation;
- registers the unified Factory `directory.browser`, whose definition forwards each occurrence to `directory.browser.web` or `directory.browser.native`;
- registers one ordinary occupant into each of `conversation.hero.workspace.directoryFlow`, `sidebar.workspaces.directoryFlow`, and `workspace.picker.directoryFlow`, so `ui-workspace` shows its add-workspace affordance exactly while the flow is available.

No advertisement or an unknown kind leaves every hole empty while both provider Factories stay registered. Access behavior is per provider and unchanged: browse occupies for every Peer; native occupies only while the current Peer may invoke `directoryPicker/pick`.

### Observable failures

A wrong `native` choice degrades to the backend's existing retryable failure dialog rather than a broken composition.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The package separates three questions that used to be fused into one runtime mount: which interaction code is registered in the browser (always both), which interaction the Host serves this boot (one, decided on the Host), and who fills the workspace holes (one selector that knows both answers). The Host face is a pure decision plus a backend mount; the Client face is a synchronous selection over already-registered Factories. Neither `workspace-controller`, `ui-workspace`, `ui-renderer`, nor `ui-slots` participates in the decision.

### Boot advertisement contract

`src/advertisement.ts` is shared by both faces and owns the entire wire contract:

```ts
export const DIRECTORY_PICKER_BACKEND_KEY = '__DSH_DIRECTORY_PICKER_BACKEND__'
export interface DirectoryPickerAdvertisement { readonly kind: 'native' | 'browse' }
```

The Host face appends `{ kind: 'global', name: DIRECTORY_PICKER_BACKEND_KEY, value: { kind } }` through a `webserver/index-inject` listener, so the value travels with every rendered index page ahead of later script rows, like `__DSH_BOOT__`. It is JSON-serializable and fixed for one activation of the Host face. `__DSH_DIRECTORY_PICKER__` is the desktop preload's bridge object and must never be reused for it.

### Browser selection lifecycle

`src/client/index.ts` injects `slots` and `remoteAccess`. It maps the advertised kind to a provider name and registers the `directory.browser` Factory and, per hole, a `ctx.slots.inject(hole, () => ctx.slots.register({ name: hole }, DirectoryFlowOutlet))` controller. Browse installs them unconditionally, as its provider always has. Native installs them through `ctx.remoteAccess.whenAccess('directoryPicker/pick', …)` — the owner-only endpoint every picker verb shares — so it occupies holes only while the current Peer may pick, the same gate its provider definition follows. All installations are effects of this fiber: unloading the plugin withdraws the unified definition and every occupancy, while the provider packages keep their own definitions. A provider definition that is temporarily absent renders nothing inside the unified occurrence and recovers when its package re-registers.

### The resolution table

| Condition | Backend |
|---|---|
| A `trustedHosts` entry admits a non-loopback authority | `browse` |
| Bind host is not loopback (`isLoopbackHost`) | `browse` |
| `SSH_CONNECTION` or `SSH_TTY` present | `browse` |
| darwin or win32 | `native` |
| linux with a chooser binary and a display | `native` |
| anything else | `browse` |

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host plugin entry: `BACKEND_PACKAGES`, advertisement listener, backend mount and teardown |
| [`src/advertisement.ts`](src/advertisement.ts) | Page-global key and advertisement value type shared by both faces |
| [`src/resolve.ts`](src/resolve.ts) | `resolveDirectoryPickerBackend` — the pure boot-time decision |
| [`src/probe.ts`](src/probe.ts) | Host probes: `hasLinuxChooserBinary`, `canExecute` |
| [`src/types.ts`](src/types.ts) | `DirectoryPickerKind`, shared by both faces |
| [`src/client/index.ts`](src/client/index.ts) | Browser plugin entry: reads the advertisement, selects the provider, registers the unified Factory and occupants |
| [`src/client/flow.tsx`](src/client/flow.tsx) | `directory.browser` definition: the renderless router forwarding to the selected provider |
| [`src/client/outlet.tsx`](src/client/outlet.tsx) | Ordinary occupant registered into each directory-flow hole |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the chooser's contract is not enough: the seam definition first, then the two backends and the surfaces it selects between.

- [Directory-picker seam](../directory-picker/README.md) — the capability contract the Host backends implement.
- [Directory-picker capability seam decision](../../../.agents/notes/archived/architecture/2026-07-28-directory-picker-capability-seam.md) — why backends differ in interaction shape.
- [Always-registered surfaces decision](../../../.agents/notes/implemented/architecture/2026-12-03-directory-picker-surfaces-and-boot-advertisement.md) — why browser registration, Host resolution, and hole occupancy were separated.
- [Native backend](../directory-picker-native/README.md) and [browse backend](../directory-picker-browse/README.md) — the two capabilities this package mounts.
- [ui-directory-picker-native](../../client/ui-directory-picker-native/README.md) and [ui-directory-picker-browse](../../client/ui-directory-picker-browse/README.md) — the provider Factories the browser half selects between.

-----

<a id="model-experience"></a>
## Model Experience

None, as the GUI host's directory-selection chooser mounts a backend row and publishes a page boot fact, registering nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the boot-time sample can misjudge the host, and what always-registered surfaces cost. They are current package constraints, not a task backlog.

- **Detection infers operator location from launch context, which no launch-side signal can prove** — a tmux session detached from its SSH launch loses the `SSH_*` markers; a Darwin process outside an Aqua session still counts as displayed; and a workstation-local launch later reached through `ssh -L` arrives from `127.0.0.1`, resolves `native`, and opens the chooser on the unattended workstation. A wrong `native` choice degrades to the backend's existing retryable failure dialog; such deployments should arrange host facts that resolve to `browse`, because there is no runtime override.
- **The Linux chooser probe reads `PATH` only** — a zenity/kdialog reachable some other way still resolves `browse`; installing either binary on `PATH` restores `native` eligibility at the next boot.
- **Boot-time only, no override** — each activation samples launch facts once and serves that decision to every rendered page; the browser selects from the advertised fact at activation and does not re-read it later. A Loader restart of the Host face samples again, and pages already open keep the advertisement they booted with. Per-connection adaptivity (native for a local browser, browse for a remote one, same server) would extend the advertisement value and the client selection policy with browser-local facts and is not implemented.
- **A loopback-presenting proxy hides a remote browser** — a reverse proxy that rewrites both the request `Host` and `Origin` to a loopback authority passes the browser-trust fence, so a remote browser still resolves `native` and opens the chooser on the host display; host facts that resolve to `browse` avoid it.
- **Both surfaces always load** — every web-app page downloads and registers the browse dialog bundle, its stylesheet, and its dictionaries, and the native driver, whichever backend is mounted. That is the cost of registering both implementations unconditionally.
- **A roster missing a provider package is not detected** — the advertisement still selects it and the holes are occupied, but the unified occurrence renders nothing. The static web-app roster always contains both providers and its tests pin that; no public SlotRegistry API reports definition liveness without extending the renderer.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
