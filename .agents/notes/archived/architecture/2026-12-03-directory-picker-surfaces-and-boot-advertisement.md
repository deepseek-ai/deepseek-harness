# Agent Note: Always-registered directory-picker surfaces with a boot-time backend advertisement

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-03-directory-picker-surfaces-and-boot-advertisement.zh.md)

## Problem

The [adaptive directory picker](../../archived/feature/2026-07-29-directory-picker-adaptive-default.md) shipped as a Host-only chooser that mounted one backend together with its browser half as runtime Loader entries. Browser code therefore existed only for the backend the Host happened to resolve: the unselected interaction was never fetched or registered, a failed backend mount rolled its browser entry back, and no browser could choose an interaction from what it could actually reach.

The three `directory-flow` holes declared by `ui-workspace` carry one owner conversation (`DirectoryFlowOwnerProps`) and one occupant each. Making both interactions available at once required separating three questions that the paired mounting had fused: which interaction code is registered in the browser (always both), which interaction the Host serves this boot (one, decided from host facts), and who fills the holes (one selector that knows both answers).

## Decision

### Both client surfaces are always registered Factory providers

`ui-directory-picker-browse` and `ui-directory-picker-native` are static rows of the web-app browser roster. Their client halves no longer register anything into the directory-flow holes. Each installs one named [Component Factory](../../../../docs/subsystems/slots.md) definition through `ctx.slots.registerFactory()` and nothing else:

| Package | Factory name | Definition | Input props |
|---|---|---|---|
| `dsh-client-ui-directory-picker-browse` | `directory.browser.web` | in-app directory dialog driving `list`/`createDirectory` | `DirectoryFlowOwnerProps` |
| `dsh-client-ui-directory-picker-native` | `directory.browser.native` | renderless driver of the desktop bridge or Host OS chooser | `DirectoryFlowOwnerProps` |

Both definitions live for their own plugin fiber, whether or not any backend is mounted and whether or not any occurrence renders them. The native definition keeps its existing access gate: `ctx.remoteAccess.whenAccess('directoryPicker/pick', …)` registers it only while the current Peer may invoke the picker at all. Each package declares its Factory in `SlotFactoryMap`; other packages read that declaration with `import type` only and never runtime-import a surface's values.

### `directory-picker-auto` is a dual-face package; its Host half mounts only the backend

The package keeps its name and Loader row. `src/index.ts` is the Host face, `src/client/index.ts` the browser face declared through the package's `dsh.client` manifest; both compile from one source tree with separate Host and Client compiler leaves and one `clientBundle(…, { hostPhase: true })` build. The Host face no longer mounts any client entry and exports no surface package map.

The boot decision is unchanged: `resolveDirectoryPickerBackend` samples host facts once and anything ambiguous resolves to `browse`. The Host face reads only host facts; there is no Config field or other runtime override for the interaction. Tests and deployments arrange the facts that select the interaction they need. The Host face mounts exactly one backend as an ordinary in-memory Loader entry and owns only that entry's teardown. Each activation samples once: these are launch facts, so a different environment means a new Host process, and a Loader restart of the Host face samples again while already-open pages keep the advertisement they booted with.

### The boot advertisement is one page global, not a Remote call

The Host face registers a `webserver/index-inject` listener that appends one structured row to every rendered index page:

```ts
const advertisement = { kind: 'global', name: '__DSH_DIRECTORY_PICKER_BACKEND__', value: { kind: 'native' } }
```

The key and value type are owned by `packages/host/directory-picker-auto/src/advertisement.ts`, shared by both faces. `__DSH_DIRECTORY_PICKER__` is already the desktop preload's directory-picker bridge object, so the advertisement must never use that name. The value is a boot fact computed from launch facts at activation, is JSON-serializable, and carries no filesystem data. It arrives with the page exactly like `__DSH_BOOT__` and `__DSH_REMOTE_ACCESS__`, so the browser half reads it synchronously during plugin activation and boot ordering is unchanged: no request, no promise, no pending state.

`workspace-controller`, its `DirectoryPickerController`, and the generated `ctx.remote.directoryPicker` namespace are untouched. The operational verbs remain the only picker traffic on the wire.

### The browser half selects at activation and fills the holes through one unified Factory

`packages/host/directory-picker-auto/src/client/index.ts` activates only after `slots` and `remoteAccess` exist. It synchronously reads the advertisement global, maps `browse → directory.browser.web` and `native → directory.browser.native`, and treats an absent global or an unknown kind as "no usable interaction": nothing is registered and every hole stays empty, so the workspace surfaces show no add affordance.

When a kind maps, the browser half installs two kinds of effects on its own fiber. Browse installs them unconditionally, exactly as its provider definition always has. Native installs them only while `ctx.remoteAccess.whenAccess('directoryPicker/pick', …)` allows picker use for the current Peer (always true for the owner), the same gate its provider definition follows:

1. It registers the unified Factory `directory.browser`. Its definition is a renderless router: it takes the same `DirectoryFlowOwnerProps` input and forwards each occurrence through `renderFactorySlot(selectedProvider, owner, { fallback: null })`. The selection travels as the definition's `inject` face (`{ surface }`); the definition name contains no backend word.
2. For each of `conversation.hero.workspace.directoryFlow`, `sidebar.workspaces.directoryFlow`, and `workspace.picker.directoryFlow` it calls `ctx.slots.inject(hole, () => ctx.slots.register({ name: hole }, DirectoryFlowOutlet))`. `DirectoryFlowOutlet` is an ordinary occupant that knows only the unified name and renders `renderFactorySlot('directory.browser', owner, { fallback: null })`.

Access behavior is per provider and unchanged: browse occupies for every Peer, while native stays hidden from Peers that may not pick. The three holes remain ordinary `single` slots, so `ui-workspace` derives occupancy and shows its add affordance exactly as before, and any third party may still contribute its own occupant.

## Lifecycle and failure behavior

| Situation | Result |
|---|---|
| Advertisement `browse`, provider definition live, any Peer | Unified definition registered unconditionally, three holes occupied, each occurrence opens the in-app dialog |
| Advertisement `native`, provider definition live, picker access allowed | Unified definition registered, three holes occupied, each occurrence drives the native chooser |
| Global absent or unknown kind | Nothing registered; holes empty; both provider definitions remain registered |
| Advertisement `native`, picker access denied | Nothing installed by the browser half or by the native provider; holes empty while the browse provider definition stays registered |
| Auto browser half unloaded or replaced | Unified definition and every occupant registration leave with its fiber |
| Selected provider definition unloaded or re-registered (surface HMR) | The renderer's nested occurrence already subscribes to definition versions: it renders `null` while absent and recovers on re-registration; occupancy is unaffected. A provider momentarily hidden by a revoked native access grant renders nothing |
| A surface package is missing from the composition | The advertisement still arrives and the holes are occupied, but the nested occurrence has nothing to render. No public SlotRegistry API reports definition liveness without a renderer change, so this is a silent composition fault covered by the static roster and its tests |

## What deliberately does not change

`ui-renderer`, `ui-slots`, `ui-workspace`, `workspace-controller`, and the seam and backend packages `dsh-host-directory-picker`, `-native`, and `-browse` are untouched. No renderer primitive such as a definition-liveness hook was added: the unified Factory exists exactly when the selector accepts the advertisement, and nested `renderFactorySlot` already provides the rest.

## Alternatives considered

**Keep `auto` mounting the selected Host/client pair.** This is the state that motivated the change; it makes browser registration a function of Host resolution and backend mount success.

**Add `ctx.slots.injectFactory(name, cb)` to the renderer.** It would tie occupancy to the selected provider definition's liveness. The unified Factory registered by the selector already scopes availability to a usable advertisement, and composition guarantees both providers, so the new renderer API bought little for a framework-wide surface change. Withdrawn.

**Advertise through a Typert Remote on the auto package (`directoryPickerAuto/state`) or add `describe()` to `DirectoryPickerController`.** Both work, but each adds wire surface and, for the auto package, generated Host/Client artifacts for one enum. Adding it to `workspace-controller` would make the API controller carry a composition fact; a Remote owned by the feature adds a request at boot where a page global already travels. Rejected.

**Synced volatile plugin Config.** Client Modules syncs configured volatile Config fields, not arbitrary runtime state a plugin decides during activation. Rejected.

**Self-occupying surfaces with the selector taking priority.** Occupancy would claim an interaction even when the other one was selected, unknown kinds could not hide the affordance, and two owners would race during HMR. Rejected.

**Let `ui-workspace` render the unified Factory directly and drop the ordinary holes.** That breaks the published hole contract, its occupancy-derived add affordance, and third-party occupants for no gain. Rejected.

## Consequences

Both interactions' browser bundles, the browse dictionaries included, now load on every web-app page; that is the price of registering both implementations unconditionally. In exchange, composition no longer depends on runtime Loader mounting for browser code, the browser alone decides which registered interaction fills the workspace flow, and no controller, renderer, or workspace package gained knowledge of the adaptive chooser. Composing a backend row directly still serves Host-only consumers of `ctx.directoryPicker`, without any browser face; there is no config-level override of the adaptive interaction. A future per-client policy can change which factory name the selector forwards to without touching either provider or the advertisement contract beyond adding fields to its value.
