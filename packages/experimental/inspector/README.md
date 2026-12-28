---
description: "Experimental Chrome DevTools inspection for Host and browser Client Cordis runtimes, including Console evaluation, Sources, Network capture, Elements trees, and a CDP-independent query API."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-inspector

English | [中文](README.zh.md)

## Summary

Inspect one running dsh Host and its browser Clients in Chrome DevTools: Host and Client Console contexts, Host Sources and debugging, captured Host fetches, and a shared Cordis tree, with all CDP state in a Worker. It also records Host main-thread stalls as CPU profiles that open in the DevTools Performance panel.

The optional [Developer tools bundle](../inspector-profile/README.md) enables both NodeJS inspector and Session log, including Host fetch capture. Web startup does not require or accept `--inspect`.

## Table of Contents

- [Use this package](#use-this-package)
- [Runtime layout](#runtime-layout)
- [Configuration](#configuration)
- [Configuration on the Plugins page](#plugins-page-configuration)
- [Observation API](#observation-api)
- [Cordis tree inspection](#cordis-tree-inspection)
- [Host fetch capture](#host-fetch-capture)
- [Host stall capture](#host-stall-capture)
- [Security](#security)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

For trusted local development, `pnpm run demo:inspector` explicitly mounts the source overlay through the normal Web profile. The Host prints a debugging URL; Chrome is required to inspect that target. Fetch capture includes secrets, and the local debugging endpoint permits arbitrary code execution.

The bundle sets `experimental-inspector` to `disabled: false` with `captureFetch: true`. The Host's optional `--inspect` argument hook only opens an external Chrome window; it does not control whether the Inspector runs.

When this component is enabled, **Ctrl/Cmd+Shift+.** toggles **NodeJS inspector** in the full-width bottom panel without requiring a selected Session. The header is an accessible tab strip: the built-in NodeJS inspector tab is active by default, contributed tabs follow in slot ledger order, and capture requests select the NodeJS tab. Drag its top edge to resize it, taking space from the content above; the selected height is retained across collapse and navigation. The focused divider also accepts Up/Down, Home and End. Its iframe loads on the first open and remains mounted while collapsed, across tab switches, and across Session or main-panel navigation; inactive contributed tab bodies unmount, and unloading the component resets the frontend. The X button and shortcut restore the opening control's focus when that control remains connected. The iframe automatically connects to this Host and opens Console; the manual Connection panel is omitted. Each embedded frontend shows Host and only its embedding page's Client in Console, Sources and the Cordis tree. The printed `devtools://` URL shows all Clients.

### Contribute a Developer tools tab

The Inspector is the single root-scoped `shell.bottom` occupant. Its Client entry exports `DEVTOOLS_TAB_SLOT`, the `DevtoolsTabSlot` and `DevtoolsTabProps` types, and the `SlotMap` row for the Inspector-declared, root-scoped list slot `devtools.bottom.tab`. Import the Client declarations so the registration type-checks, then contribute through `ctx.slots.inject`:

```ts ignore-check
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-experimental-inspector/client'
import type { DevtoolsTabProps } from '@deepseek-ai/dsh-experimental-inspector/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DEVTOOLS_TAB_SLOT } from '@deepseek-ai/dsh-experimental-inspector/client'
import { NS, dictionaries } from './locales.ts'
import { SlotsView } from './SlotsView.tsx'

type SlotsViewProps = DevtoolsTabProps & PropsLocale<typeof NS>

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, dictionaries))
  const t = ctx.locale.bind(NS)
  ctx.slots.inject(DEVTOOLS_TAB_SLOT, () => ctx.slots.register({
    name: DEVTOOLS_TAB_SLOT,
    id: 'slots',
    label: () => t('tab.title'),
    locale: NS,
    inject: () => ({}),
  }, SlotsView))
}
```

Each entry requires a unique `id`; `order` follows the slot ledger's list ordering. The `label` thunk is resolved on each render, so changing the active locale updates the tab strip. Only the active contributed tab's component is mounted. A contributed tab that fails to render is reported through the slot entry boundary; the panel keeps its tab strip usable, keeps that tab selected, and shows a localized notice with Retry. Retry rebuilds the panel entry so the contribution mounts again while the selected tab is retained. A failure in the panel host itself shows a localized notice in the panel root, and its Retry rebuilds the panel entry, resetting the panel's local height.

The Host serves the mirrored DevTools frontend at the application-relative `inspector/devtools/devtools_app.html` path, requiring WebServer admission and an owner Peer. The `inspector/devtools` prefix redirects to that entry; GET and HEAD serve files, missing resources return 404, and other methods return 405. Its `cdp` WebSocket route requires an owner Peer before opening the upstream connection and forwards only to this Inspector's Worker page target. The bottom panel supplies its claimed `clientSourceId` to the entry and automatic WebSocket endpoint; the selection follows that logical Client across reconnects. An absent selector includes all Clients, an unavailable selected Client leaves Host visible, and empty or repeated selectors reject the upgrade with 400. Explicit `ws` or `wss` query parameters override the automatic endpoint, including its selection.

The build compiles the official `chrome-devtools-frontend@1.0.1638082` TypeScript sources with the root workspace's pinned [Vite dependency](../../../package.json). This npm snapshot is an ancestor of the Chromium 150 release branch, not an exact copy of its later stable release. The [source configuration](scripts/devtools/source.ts) and package manifest fix the version. Normal npm installation supplies the source and toolchain; building needs no appspot access, browser download, browser launch, or PAK extraction. Neither workspace installation nor published-package installation runs a DevTools download hook.

The [distribution build](scripts/build-devtools.ts) emits ESM entries, shared chunks, explicit Workers, injected scripts, and runtime assets into `lib/devtools`. It preserves original module-relative resource URLs, including deployment prefixes. CSS text modules, image variables, and minimal English locale constants replace GN-generated inputs without modifying npm sources. The frontend uses English UIStrings directly from upstream modules, with no translation files or dictionary generator. Other language preferences resolve to English. All upstream panels, including Lighthouse, remain included. Memory retains its parser Worker; Performance records Host CPU. Published packages contain the built assets, integrity manifest, and Chromium license, not the build-time npm source or Vite dependencies.

The frontend uses browser runtime adapters and excludes Node-only transports at build time, without an import map. Its same-origin connection bootstrap and capture loader precede the application entry; a page opened with `dshProfile` skips the live connection. The bottom panel adds `disableLocaleInfoBar=true`; the bootstrap sets DevTools' own `disable-locale-info-bar` preference without changing its language. Updating the frontend requires changing the npm pin and source configuration together, then rerunning the panel and Worker checks; incompatible source edits fail the build.

<a id="runtime-layout"></a>
## Runtime layout

The Worker never accesses live Cordis objects: the shared Host/Client collector projects them into validated snapshots before transport. Cordis owns plugin composition, `ctx.inspector` registration, bootstrap injection, and disposal. A late-loading Client fetches its bootstrap through an authenticated Host route, which the Host registers before it starts the Worker: a request waits for Worker readiness and then receives the bootstrap, or `503` when startup fails; an aborted request stops waiting even if garbage collection runs during startup. When the platform cannot run the Worker and reports Node's `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`, such as the browser preview's Worker host, the Host logs one warning and the plugin still starts with only that route, which answers `503`; it provides no `ctx.inspector`, DevTools routes, bootstrap injection, or `devtools://` URL. Any other startup error still rejects the plugin. Bootstrap transport and source-setup failures warn and retain connection-reset recovery for both injected and fetched startup; invalid bootstrap data or service-registration failures reject startup. Source replacement joins old service-consumer cleanup before claiming another source, and unloading an active plugin cancels its pending bootstrap refresh.

The Host plugin starts the Worker and connects a dedicated `MessagePort`. After startup the Host sends the Worker two control messages: a replacement of the stall limits, and shutdown. The Client uses injected or fetched browser-source parameters to open an authenticated WebSocket directly to the Worker; it receives no DevTools URL. Chrome DevTools connects to the Worker's CDP WebSocket. A private `node:inspector.Session` per DevTools connection attaches from the Worker to the Host main thread, so Host debugging remains available while Host JavaScript is paused.

The source tree follows those execution environments: `client/` and `host/` provide mirrored adapter entry paths, `worker/` contains only Worker-thread orchestration and Chrome protocol state, and `shared/` contains environment-independent Cordis and network models, normalized realm backend interfaces, and the internal bridge protocol. Worker-side Client and Host adapters are mirrored under `worker/realms/`; a Client adapter in that directory still executes in the Worker.

Host and Client producers send internal observation records rather than CDP messages. Records contain a source generation, sequence, source-clock timestamp, topic, and JSON payload. The Worker validates every process or network frame, owns source state and retention, and translates recognized topics to standard CDP domains.

Client sources declare typed Runtime, Console, and read-only Sources capabilities. `Runtime.enable` publishes only the default Host execution context and one synthetic context for every connected Client included in that DevTools connection; Node's internal and additional VM contexts are not listed. Selecting a Client context routes evaluation, property access, function calls, promise awaiting, and object release to that browser realm. Client Console arguments use the same session-local object table, while `Debugger.enable` publishes the built `lib/client.js` catalog and `Debugger.getScriptSource` reads bounded content chunks. Source-map URLs come from the loaded script's `sourceMappingURL` trailer, including combo URLs and deployment prefixes. Client-script breakpoints, step, and call frames remain unsupported; target-wide pause and resume control the Host debugger only.

A Client synchronously closes its source on `pagehide` and reconnects with the same logical identity on `pageshow` after a cached-page restore. Switching a live page to the background does not disconnect it. Closed generations cannot publish delayed execution contexts or script catalogs.

Both plugin faces run the same browser-safe Cordis collector. It converts reachable Context and Fiber objects into a versioned `CordisTreeSnapshot`; the Worker stores that CDP-independent representation and projects each Host or Client source into the Elements panel.

<a id="configuration"></a>
## Configuration

The Host plugin injects `webServer` and `connection` and accepts these fields:

| Field | Default | Live | Meaning |
|---|---:|:---:|---|
| `host` | `127.0.0.1` | no | Worker endpoint bind address; only loopback is accepted |
| `port` | `9230` | no | First Worker endpoint port; occupied ports advance upward, while `0` requests an OS-assigned port |
| `clientOrigins` | `[]` | no | Additional exact browser origins accepted by `/ingest`; loopback origins remain accepted |
| `captureFetch` | `true` | yes | Wrap `globalThis.fetch` and publish every later call |
| `maxRequestBodyBytes` | 8 MiB | no | Per-request captured request-body prefix |
| `maxResponseBodyBytes` | 32 MiB | no | Per-request captured response-body prefix |
| `maxBodyChunkBytes` | 48 KiB | no | Raw bytes carried by one body record before base64 encoding |
| `maxJournalBytes` | 256 MiB | no | Worker-retained request and response body bytes |
| `maxRetainedRequests` | `2000` | no | Active and completed requests retained by the Worker |
| `maxSourceFrameBytes` | 128 KiB | no | Encoded source-frame limit; values below 5121 bytes fail at load because they leave no room for the Cordis tree snapshot |
| `maxSourceRecordsPerFrame` | `128` | no | Records in one source batch |
| `maxQueuedRecords` | `2048` | no | Per-producer records waiting for transport |
| `maxQueuedBytes` | 16 MiB | no | Per-producer queued encoded bytes |
| `startupTimeoutMs` | 10 seconds | no | Worker readiness deadline |
| `stopTimeoutMs` | 5 seconds | no | Graceful Worker shutdown deadline before termination |
| `clientReconnectBaseMs` | 250 ms | no | First Client reconnect backoff cap |
| `clientReconnectMaxMs` | 5 seconds | no | Maximum Client reconnect backoff cap |
| `clientRuntimeTimeoutMs` | 30 seconds | no | Deadline for one Worker-to-Client Runtime or Sources command |
| `queryTimeoutMs` | 10 seconds | no | Deadline for one non-CDP semantic query |
| `maxClientRuntimeObjects` | `10000` | no | Live Client object handles retained per DevTools connection |
| `maxClientRuntimeProperties` | `2000` | no | Property descriptors returned by one Client object inspection |
| `maxClientSourceBytes` | 8 MiB | no | Maximum encoded bytes read from one Client script or source map |
| `maxCordisNodes` | `2048` | no | Context and Fiber nodes admitted from one realm snapshot before truncation |
| `maxDisconnectedCordisTrees` | `8` | no | Last disconnected realm trees retained as non-live snapshots |
| `profileStalls` | `true` | yes | Keep a rolling Host main-thread CPU profile and retain the profile covering each stall |
| `stallThresholdMs` | 200 ms | yes | Host heartbeat gap that counts as a stall |
| `stallHeartbeatIntervalMs` | 50 ms | yes | Host heartbeat and Worker polling interval; smaller than `stallThresholdMs`. A stall shorter than `stallThresholdMs` plus this interval can go uncaptured, and a reported duration can exceed the stall by up to two intervals |
| `stallSamplingIntervalUs` | 5000 µs | no | V8 sampling interval of the stall profile |
| `stallWindowMs` | 10 seconds | yes | Stall-free profile length after which the profile restarts |
| `stallMaxCaptureMs` | 10 seconds | yes | Stall length at which an ongoing stall is captured |
| `maxStallProfiles` | `20` | yes | Captures retained by the Worker, at most 20 |
| `traceSkill` | `true` | yes | Register the `inspector-trace` skill while a skill registry exists |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-experimental-inspector) is the exhaustive source for accepted fields and their declarations.

Fields marked **Live** are declared `.volatile()`: a change, from the [Plugins page](#plugins-page-configuration) or a configuration file, applies to the running Inspector without restarting the Worker or remounting the plugin. Every other field is fixed in the Worker and in the Client bootstrap when the Worker starts, so changing one restarts the Inspector. `stallSamplingIntervalUs` is not live because V8 rejects a sampling interval change while a profile is recording, and the rolling profile is always recording.

The Host applies live changes in arrival order, and applies fetch capture, the stall limits, and the trace skill independently: a failure of one is logged and does not skip the others. While the plugin runs, a configuration candidate in which `stallHeartbeatIntervalMs` is not smaller than `stallThresholdMs` is rejected with an `InspectorError` of code `INSPECTOR_INVALID_CONFIG` before it is applied: a settings write fails without being stored, and for a configuration file edit the Loader logs the error and keeps the running values. Such a file still fails the next Inspector start with the same error. Config validation likewise rejects a `maxStallProfiles` above 20.

The Host logs a `devtools://` URL after the Worker listens. The same Worker serves `/json`, `/json/list`, `/json/version`, the target WebSocket under `/devtools/page/<id>`, and the Client source at `/ingest`.

<a id="plugins-page-configuration"></a>
## Configuration on the Plugins page

The Client half registers the configuration of the bundle row `experimental-inspector` in the Plugins page's `plugins.row.config` slot, under the key `@deepseek-ai/dsh-experimental-inspector-profile#experimental-inspector`, while the Host serves the form of the profile entry `experimental-inspector`. The row on the Developer tools bundle's page then has a **Configure** control that opens the page; Settings does not list it. The page needs the `slots`, `locale`, and `configForms` services and loads as its own chunk; it does not need a connected Worker. The Host plugin registers `configure({ auto: false })` with an available Settings service, because this page replaces a generated one.

The page groups the eight live fields under **Network** (`captureFetch`) and **Stall capture** (`profileStalls`, the five whole-number limits, and `traceSkill`). Edits are staged: **Save** writes them in one revision-fenced mutation, and leaving the page drops unsaved edits. A number field shows whether a stored override exists and offers **Reset to default**; an empty field saves as that reset. The page marks a number below 1 and a `maxStallProfiles` above 20 as invalid, marks both the heartbeat interval and the stall threshold when the interval is not smaller than the threshold, and disables **Save** while any of them is staged.

<a id="observation-api"></a>
## Observation API

Both plugin faces provide the same service:

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { InspectorJsonValue } from '@deepseek-ai/dsh-experimental-inspector'

declare const ctx: Context
declare const topic: string
declare const jsonPayload: InspectorJsonValue

ctx.inspector.publish(topic, jsonPayload)
await ctx.inspector.cordis.getTree()
```

Publishing validates lossless JSON and schedules delivery without waiting for the Worker. Each source has a bounded queue. Overflow is reported as a sequence gap and never delays the observed application operation. `cordis.getTree()` reads the Worker's latest detached semantic snapshot without creating a CDP session or enabling Runtime, Debugger, or Sources.

<a id="cordis-tree-inspection"></a>
## Cordis tree inspection

The Elements document has fixed `<host>` and `<clients>` containers. `<host>` contains the Host root Context; `<clients>` contains one `<client>` per Client source, and each `<client>` contains that realm's root Context. The Cordis root Fiber is omitted. After removing Cordis service-call `shadow` wrappers, every other Fiber is a child of `fiber.parent`, owns exactly one Context child for `fiber.ctx`, and carries only `uid="<Cordis Fiber.id>"`; Context elements have no attributes. Context-only `extend()`, `isolate()`, and `intercept()` layers remain direct Context descendants.

Host and Client publish the same nested `CordisTreeSnapshot` type. Context and Fiber nodes carry opaque object handles for realm-local object lookup; Fiber nodes additionally store `fiber.id` in the snapshot's `uid` field. The Worker composes those realm snapshots into one `{ host, clients }` inspection tree. It assigns `BackendNodeId` values per source generation; each DevTools connection assigns its own `NodeId` values; `DOM.resolveNode` asks the owning Host or Client Runtime for a connection-local `RemoteObjectId`. `DOM.requestNode` maps that object id back to the same Elements node. `ctx.inspector.cordis.getTree()` and `DSHInspector.getCordisTree` read the detached consumer-neutral tree without routing handles or CDP ids.

Node delivery is depth-limited per DevTools connection: `DOM.getDocument` serves three document levels when the caller omits `depth`, withheld levels advertise `childNodeCount`, and expansion fetches them through `DOM.requestChildNodes` (`depth: -1` for a whole subtree). Repeated expansion requests deliver only missing child lists, preserving existing frontend node objects and deeper loaded descendants. NodeIds leaving through `DOM.performSearch`, `DOM.requestNode`, or `DOM.pushNodesByBackendIdsToFrontend` first push the not-yet-sent ancestor levels as `DOM.setChildNodes` events.

Sources publish complete snapshots, while the Worker compares stable backend node identities before notifying DevTools. Unchanged snapshots emit no DOM event. Changes to a known node's undelivered child list send only `DOM.childNodeCountUpdated`; expanding it fetches the complete current child list. Delivered child lists receive node-level insertion and removal events, inserted-node payloads withhold their subtree, and sibling reordering replaces only that parent's children. Attribute changes target delivered nodes only. Re-fetching a document replaces its delivered depth; `DOM.describeNode` does not attach nodes to the frontend tree. Existing `NodeId` values and unaffected Elements expansion remain stable.

When a Client disconnects, its Console execution context and live object ids are destroyed immediately, removing it from Console's context selector. With disconnected-tree retention enabled, Elements keeps the last tree and adds the boolean `disconnected` attribute to its `<client>` element. Reconnection keeps the logical source id, creates a new synthetic CDP context id for the new transport generation, and removes the attribute when its complete snapshot replaces the stale tree. Attribute changes arrive incrementally without refreshing DevTools. The Client retains its logical id in `sessionStorage` and claims it through Web Locks for the page lifetime, so refresh reuses the id while a duplicated live tab receives a new one. The Worker retains at most `maxDisconnectedCordisTrees` such snapshots; zero removes them immediately.

<a id="host-fetch-capture"></a>
## Host fetch capture

Fetch capture is on by default and records the complete URL, all request and response headers, request body, response body, status, timing, errors, and cancellation. It does not redact credentials, cookies, query values, or payloads. Body capture reads clones; the caller receives the original Response as soon as the original fetch resolves.

The configured body limits bound retention rather than select fields: capture keeps the prefix and marks the result truncated. `Network.getRequestPostData` and `Network.getResponseBody` read the Worker's retained bytes. `Network.streamResourceContent` returns the buffered prefix and adds later response bytes to `Network.dataReceived` for that DevTools connection, which drives live Response and EventStream views. Direct Undici Client/Dispatcher calls and fetch references retained before plugin activation are outside this observer.

Switching `captureFetch` on installs the observer on the running Inspector, and switching it off restores the previous `globalThis.fetch`; requests the Worker already retains stay readable. A caller that kept a reference to the observed `fetch`, such as an SDK constructed while capture was on, reaches the previous `fetch` unobserved from then on, including after capture is switched on again. A fetch in flight when capture stops returns to its caller unchanged; a body still being read keeps the bytes captured so far and ends with a capture error.

After response headers arrive, a caller-side abort can stop the observer's clone; captured bytes remain available through `Network.getResponseBody`, capture metadata records the error and truncation, and CDP emits `Network.loadingFinished` because fetch returned a Response. A fetch rejection before response headers emits `Network.loadingFailed`, with `canceled: true` for an abort.

<a id="host-stall-capture"></a>
## Host stall capture

With `profileStalls` on, the Host main thread writes a `process.hrtime.bigint()` heartbeat into shared memory every `stallHeartbeatIntervalMs`. The Worker keeps a V8 console profile of the main thread running at `stallSamplingIntervalUs` and restarts it every `stallWindowMs`. A heartbeat gap longer than `stallThresholdMs` ends the current profile when the heartbeat resumes, or once when the gap reaches `stallMaxCaptureMs`, and retains it as one capture. Gaps during a Host debugger pause, gaps in which the Worker itself did not run, such as system sleep, and the time spent restarting the profile produce no capture; a restart that waits longer than `stallThresholdMs` for the main thread outside a debugger pause is itself retained as the capture of that stall. The profile keeps restarting every `stallWindowMs` during a debugger pause and after a long stall's capture, so a running profile stays bounded. The Worker keeps the latest `maxStallProfiles` captures; restarting the Inspector clears them and restarts capture ids at 1.

The stall fields other than `stallSamplingIntervalUs` apply to the running profiler. The Host sends the complete limits to the Worker and restarts its heartbeat timer when the interval changes. The Worker adopts the timing limits and the polling interval between two observations: an observation or profile restart in progress keeps the limits it started with, and later observations judge a heartbeat gap or profile window already in progress by the new ones. The retained captures stay. Lowering `maxStallProfiles` evicts the oldest captures beyond the new bound at once and publishes the remaining metadata. Switching `profileStalls` off stops the Host heartbeat and the Worker's profiler and drops the retained captures; switching it on starts a new profiler whose capture ids start at 1 again. DevTools Console connections and `ctx.inspector.stalls` subscribers stay attached while profiling is off and receive the captures of the next profiler.

Each capture is announced in every DevTools Console that enabled the `Log` domain, including captures retained before it connected. The announcement links to the Host's `inspector/devtools/devtools_app.html?panel=timeline&dshProfile=<url>` entry, which loads the capture into the Performance panel without connecting to the live target; before any browser Client has connected, it links to the raw profile on the Worker origin. The Host serves each capture at `inspector/stall-profiles/<id>.cpuprofile`, requiring WebServer admission and an owner Peer, and streams it from the Worker without passing through fetch capture. Every generated link adds `?at=<capturedAt>`, so a link issued before an Inspector restart returns 404 instead of another capture with the same id. Unknown ids return 404, methods other than GET and HEAD return 405, and an unreachable Worker returns 502. The `dshProfile` loader accepts only same-origin capture URLs; an id that is no longer retained shows a notice instead of an empty timeline.

The Web Client adds a floating button 16px from the window's right edge, at the lower right until it is moved. Dragging the button moves it up or down between the height of a Session header and the window's bottom edge, with a 16px margin at each end. The browser's local storage keeps the button's position as a proportion of that range across reloads, so the button keeps the same proportion when the window's height changes. Its badge counts retained captures this tab has not listed; the viewed set survives reloads of the same tab and treats a reused id with a new capture time as new. The menu lists captures newest first with their local time, preceded by the date for earlier days, and duration. Selecting one opens the bottom NodeJS inspector panel and loads the capture into its Performance panel; the menu's **Open NodeJS inspector** row opens the panel without a capture.

`ctx.inspector.stalls.list()` returns the retained capture metadata, oldest first, and `ctx.inspector.stalls.subscribe(listener)` delivers the cached list and every later change; neither carries CPU samples.

When `traceSkill` is on and the profile provides a skill registry, the Host plugin registers the bundled [`inspector-trace` skill](skills/inspector-trace/SKILL.md); switching `traceSkill` off removes it from the registry, and switching it on registers it again. Its helper `scripts/captures.mjs` lists retained captures from the Worker's DevTools `Log` replay and saves one profile from the Worker origin to a new local file.

<a id="security"></a>
## Security

Client selection limits one DevTools connection's realm sessions, DOM projection and diagnostic queries; it does not stop collection or change the shared observation API. It is a display filter, not authorization: a trusted debugging user can open an unfiltered connection, and Host evaluation retains its existing authority.

The CDP target grants arbitrary code execution in both Host and connected Client realms through `Runtime.evaluate`; Host Debugger operations provide additional control. Full fetch capture includes secrets. The Worker therefore accepts only a `127.0.0.1` bind address. Client ingest additionally requires a random WebSocket subprotocol token injected by the Host and rejects non-loopback origins unless explicitly configured. The CDP socket itself has no token; loopback binding is its only access control.

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-skill`, which renders the `inspector-trace` catalog entry and its instruction body; the Inspector itself adds no model-facing input.

#### KV Cache effect

Loading the plugin with `traceSkill` on and a skill registry adds one catalog entry; loading the skill adds its body at the existing skill-tool insertion point. Switching `traceSkill` while the plugin runs adds or removes that entry for later requests. The plugin adds no separate prompt section.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Memory and Performance inspect the Host** — Memory captures the Host heap; Performance records Host CPU samples. Client Runtime contexts do not expose browser heap snapshots or rendering traces.
- **The same-origin relay runs on the Host main thread** — pausing Host JavaScript also pauses this relay. Use the printed direct Worker DevTools endpoint for breakpoint debugging and resume control.
- **Client active debugging is unsupported** — Console events, Runtime evaluation, RemoteObject access, and read-only `lib/client.js` Sources work. Client-script debugger requests return explicit unsupported errors; target-wide pause and resume control the Host only.
- **Client Sources expose the Inspector bundle only** — other page scripts are not cataloged by this package.
- **Client evaluation uses page JavaScript** — page Content Security Policy can block dynamic evaluation, and the synthetic context does not provide DevTools command-line helpers or native REPL declaration semantics.
- **Client identity arbitration requires Web Locks** — browsers without that API retain reconnect and refresh identity through `sessionStorage`, but cannot distinguish two simultaneously live tabs copied from the same storage state.
- **Fetch interception covers `globalThis.fetch`** — direct Undici APIs, fetch references retained before activation, and references retained from an observer that has since stopped are not observed.
- **Body cloning has cost** — full capture tees request and response streams up to the configured limits and can increase memory and I/O pressure. The retained-body limit does not include buffering inside the stream tee, including an oversized source chunk or data queued for a slower application reader.
- **A restarted Worker needs a reconnect** — after the Host plugin reloads, each open page rereads its bootstrap on the next transport close and moves to the new Worker. Moving to the new Worker closes an open bottom panel, and its next opening loads a fresh frontend.
- **No automatic Worker restart** — an unexpected Worker exit fails the current Inspector instance; lifecycle recovery belongs to a later change.
- **Stall profiling has a constant cost** — the main thread samples continuously at `stallSamplingIntervalUs` and serializes one profile every `stallWindowMs`. V8 also runs each rotation's `console.profile` and `console.profileEnd` in every connected DevTools session with Profiler enabled; each session serializes and discards that profile.
- **A profiling error stops stall capture** — the Worker logs the error once and the capture list stays empty until `profileStalls` is switched off and on again or the Inspector restarts; when profiling cannot start, the rest of the Inspector still runs. When another session ends the rotation profile early, such as with an untitled `console.profileEnd()`, the Worker restarts it at its next observation and records no capture for a stall that began before the restart; a profile that does not finish within 10 seconds after the main thread answers drops that one capture.
- **Live stall limits reach the Host timer and the Worker separately** — the Host changes its heartbeat cadence right after it posts the new limits, so a Worker that has not yet processed them judges the heartbeat gaps in between by the previous threshold.
- **The configuration page follows one bundle row** — the page is keyed to the row `experimental-inspector` of the Developer tools bundle and edits the profile entry of that id. A profile that mounts the plugin through another bundle or under another id gets no page; its live fields still apply from configuration files.
- **A saved switch always stores an override** — the page offers no reset for the three switches; remove the field from the profile patch to inherit the bundle's value again.
- **Console links assume a root mount** — capture links in the DevTools Console use the latest connected browser Client's origin without its base path. The bottom panel loads a document-relative frontend, which resolves captures relative to itself.
- **Only a pointer moves the floating button** — the keyboard cannot move it, and it moves only up and down along the window's right edge.
- **A capture request can be ignored while Performance is busy** — the Performance panel ignores a load while it records or loads another trace, and no notice is shown.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
