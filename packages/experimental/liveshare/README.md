---
description: "Share DSH Sessions through a separate Liveshare server, with verified owner sign-in, viewer controls, and bounded execution."
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-liveshare

English | [中文](README.zh.md)

## Summary

Share a Session with colleagues through the normal DSH browser interface. The owner chooses viewing or bounded writing, and independently allows forking; the owner host enforces those choices. Attachment upload follows sharing itself: a Session the viewer can see accepts files. This opt-in bundle adds owner sign-in, sharing controls, the outgoing gateway, and the viewer surfaces of the owner's own Web page. The default Web profile excludes it. The separately deployed Liveshare server authenticates viewers and transports their requests; its OAuth, database, routing, and deployment implementation are not part of this package.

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

### Profile and build requirements

The manifest declares an installable `dsh.bundle` layer and a browser face. The bundle stays hidden until a profile enables it, as described in [Default visibility and enabling](#default-visibility-and-enabling); supported applications still start through `dsh --profile`.

Owner, viewer, and the Liveshare server must use matching protocol versions. The build includes the Owner's gateway process; the viewer page has no separate build. Package version, exports, and publication contents are declared in [package.json](package.json).

<a id="default-visibility-and-enabling"></a>

### Default visibility and enabling

A dsh installation ships this package as a runtime dependency, but no shipped profile selects its bundle, so none of its plugins run and the plugin manager lists it in neither **Built-in plugin settings** nor **Experimental plugins**, including the **More** page. The bundle ID stays addressable, so a page that opens a bundle by ID still reaches this bundle's details.

Enable it by inserting its one entry into the active profile's patch file, `$DSH_HOME/profiles/<profile>/cordis.patch.yml`. That file is one YAML sequence of Loader patches; this is the entry the bundle's own [patch](cordis.patch.yml) inserts, and `!!js` expressions are allowed there:

```yaml
- insert:
    - id: liveshare-share-host
      name: '@deepseek-ai/dsh-experimental-liveshare'
      config:
        ownerIdentityProvider: <provider-id>
        ownerIdentityTenant: <tenant-id>
        ownerIdentitySubject: <subject-id>
        allowedSubjectIds: []
        ownerStateFile: /path/to/owner-shares.json
```

Replace every `<...>` placeholder with the deployment's own value: the identity provider, tenant, and subject are the ones its Liveshare server deployment was configured with, and the example holdings are placeholders rather than real identities. The environment layer works too: set `LIVESHARE_*` in `$DSH_HOME/.env` and keep the bundle's own `!!js process.env.…` expressions. The Liveshare server address is not part of this configuration: the owner enters it in the Share dialog on first use, as Owner configuration below describes.

The profile can select the bundle instead of patching it: add `"@deepseek-ai/dsh-experimental-liveshare"` to `dsh.profile.bundles` in `$DSH_HOME/profiles/<profile>/package.json`, which is the write the card's switch performs once the card is listed.

Either route takes effect only on a recomposition. With the profile's HMR row enabled, the change applies when the profile is re-read; without it, the next `dsh` start applies it. Once at least one row the bundle declares runs, its card appears under **Experimental plugins** and on the **More** page. Removing the entries, disabling them, or removing the bundle from `dsh.profile.bundles` stops those rows and the card leaves both lists again.

### Owner configuration

| Variable | Default | Meaning |
|---|---|---|
| `LIVESHARE_OWNER_PROVIDER_ID` / `LIVESHARE_OWNER_TENANT_ID` / `LIVESHARE_OWNER_SUBJECT_ID` | unset | Owner identity used for legacy subject matching; it does not replace a server-issued credential |
| `LIVESHARE_OWNER_DISPLAY_NAME` | unset | Display label for the configured identity |
| `LIVESHARE_ALLOWED_SUBJECTS` | empty | Deployment-wide subject allowlist in addition to the share's access rules |
| `LIVESHARE_OWNER_STATE_FILE` | `$DSH_HOME/liveshare/owner-shares.json` | Stored share metadata, the saved Liveshare server address, instance identity, and management tokens |
| `LIVESHARE_OWNER_CREDENTIAL_FILE` | `owner-credential.json` beside the state file | Stored credential bound to the Liveshare server that issued it |

The Liveshare server address is set on first use: enter it in the Share dialog's address field and save it. The saved address persists in the owner state file, and later shares publish to it; a publication already waiting for registration keeps its starting server address in its registration, stored record, and returned link, and existing shares retain their recorded Liveshare server address. Clearing the saved address through the share-management Remote leaves this host without one — creating a share then reports that an address has to be saved — rather than falling back to a deployment value. The name a reader sees beside a share comes from the display name on the Relay-verified credential, and local configuration cannot override it; a credential that carries only a subject shows that subject's label. Provider application secrets belong to the Liveshare server, not this configuration.

### Sign in and manage shares

Start sign-in from the Share dialog and leave it open. If the browser does not open automatically, copy the sign-in link from the dialog and open it in any browser. Confirm on the Relay, then check the verified owner identity in the original dialog. Saving a different Relay address cancels the pending sign-in. Start again for a new link if you switch Relays or the link expires.

On Web and Desktop alike, the dialog polls the Host for status. The Host collects the one-time code directly from the Relay, redeems it with its PKCE verifier, and stores the credential for that Relay. The dialog receives neither the code nor the credential. A Relay without polling support cannot complete this sign-in; there is no popup-message or redirect fallback. A replay or binding mismatch is refused. Changing the Relay during redemption, even away and back, prevents credential storage. After storage, probes and share claims keep that operation's Relay and credential. Publishing requires a verified identity.

Share management is the `liveshareShares` Typert Remote: the share list, creation, stopping, tier and fork changes, endpoint selection, the Liveshare server state, the owner identity, the audit trail the Liveshare server holds, and both Liveshare server checks are methods on the mounted namespace. `create` accepts an optional `shareIdPrefix` of 1-32 characters from `A-Za-z0-9_-`; the Host appends its random suffix and regenerates a colliding id. `liveshareShares.addSessions` adds more source Sessions to an existing share, under that share's ACL, tier, lifetime, fork switch, and exposed endpoints; every source must belong to the same Workspace, and an addition the Host cannot place there is refused. `liveshareShares.setPrimarySession` moves an existing source first and re-registers the same share so new viewer pages open it. `liveshareShares.removeSessions` removes sources; it closes that share's open viewer calls and streams, cancels viewer-started turns on the removed Sessions, and reconciles their source access, while the Share id, link, token, ACL, permissions, and deadline stay unchanged. Removing the last source is refused; removing the primary promotes the next source. The Share dialog does not offer these yet, so callers use the Remote directly. The Share dialog uses same-origin HTTP only to start, check, or cancel sign-in.

On `workspace/session-deleted`, which a permanent Workspace deletion dispatches with its deleted Sessions, the Host stops every share whose sources are all deleted, which revokes its forks, and removes deleted sources from a share that keeps another source. It also removes the fork records and served fork operations of deleted children from `forks.json`. These steps run through the same owner operations, so a Host that does not hold the owner state refuses them and the deletion only logs the failure.

The owner admits viewers by organization link; the deployment's `LIVESHARE_ALLOWED_SUBJECTS` gates every share and narrows an organization-link share to the subjects it lists. Stored `selected` or `approval` shares keep their original ACL and access summary, and the dialog no longer creates them; `liveshareShares.create` keeps `accessMode` and `allowedSubjectIds` for those records and direct Remote callers. Manage Shares lists stored links, tiers, availability, and the Liveshare server's audit responses, and it can change a share's tier, turn its fork switch on or off, and stop a share. For an offline share that has not expired, choose **Reconnect now** to restore the same link without changing who can use it. Failed operations remain visible as errors; the UI re-reads the Owner's response rather than treating a click as success. The Share dialog edits an existing share too: its tier, fork switch, and plugin endpoints are picked there and submitted by one save that sits outside the scrolling fields and re-reads the Owner's record; unsaved picks are stated, and closing first warns that they would be discarded.

### Session tiers

<a id="session-tiers"></a>

| Tier | Viewer actions | Execution limit |
|---|---|---|
| `view` | Prompt the source Session and stop its running turn | Read-only sandbox mounted on the Session, applied to every turn a share viewer starts: that turn may use the read and search surface (`read`, `read_image`, `glob`, `grep`, `present`), the tools with no local file effect (`todo_write`, `skill`, `web_search`, `web_fetch`), and the PTC transport `run_code`; every path a call declares is checked against the granted workspace |
| Either | Manage the goal of the source Session: create, edit, pause, resume, complete, or clear it | None beyond the tier: a goal is Session data, not workspace content |
| `write` | Also modify files inside that workspace | Writable sandbox with limits: the view surface plus bounded `edit` and `write` inside the granted workspace, for every viewer-started turn of the Session |

Both tiers drive the shared Session; what separates them is writing. The sandbox is mounted on the Session for as long as any share over it is active, but it confines only the turns a share viewer starts: a turn the owner starts keeps the Session's own tools, including `bash` and its unrestricted filesystem tools, and an owner's steering input inside a viewer's turn stays confined with it. The decision is kept in Host memory per turn and never written to the Session log; stopping every share or letting them all expire releases the layer and restores the Session's own tools. Forking is not a tier: the share carries its own switch, independent of the tier, and a viewer it admits forks a completed source prefix into a child that runs under the read-only ceiling, or under the bounded-write ceiling when the share is at the `write` tier. Independent of the tier, a reader may also list and follow the Session's background jobs, manage its goal, list the `@` session candidates, use the Host's speech recognition for its own recordings, answer the Session's pending questions, and report its own product-analytics events. Settings, credentials, provider configuration, and the stop control for a background job stay owner-only: `job/kill` is never granted to a reader.

A share that carries several source Sessions keeps the first one as its Relay registration and page target. The added Sessions are bound by the `share-viewer` policy, so the reader's Session list offers them; the page opens the first source again after a reload. Stopping the share ends every source and revokes the forks they authorized.

**Shared PTC programs are not sandboxed to the share.** `run_code` is admitted at both tiers because a viewer may need programmatic tool use, but the program runs under the owner's standing file policy rather than a share tier: it can read and write files outside the shared workspace, and the tier does not narrow that. The viewer's nested `tools.*` calls still pass the same guard and path checks as any other call, so `bash` stays refused and file tools stay inside the grant. Share only with people you trust until a PTC sandbox can be bounded to a share.

Attachment uploads are neither a tier nor part of the fork switch: they follow visibility. An admitted viewer may attach uploaded files to the shared Session and to the forks it created through this share, whichever tier the share carries and whether or not it allows forking. The owner has no separate attachment switch. The viewer page cannot call the owner-only raw upload route: its upload carrier (`__DSH_FILE_UPLOAD__`, installed by the viewer carrier) opens an upload through `liveshareViewer/uploadOpen`, appends ordered base64 chunks at consecutive byte offsets through `liveshareViewer/uploadChunk`, completes it through `liveshareViewer/uploadComplete`, and discards it through `liveshareViewer/uploadAbort` on the Relay read channel; the owner's reader assembles the upload for a Session the reader can see through the same upload service as the raw route, and a call naming any other Session is refused.

Local images in the transcript follow visibility too. An assistant message that shows a file on the owner's machine with Markdown image syntax, such as `![chart](/tmp/chart.png)`, renders on the viewer page: the page reads the bytes through the `liveshareViewer/image` call, which the owner's read handler answers itself instead of the Gateway. The owner serves a path only when an assistant message of a Session the reader can see — the shared source or one of the reader's own forks — shows it as an image, read with the Chat renderer's Markdown grammar so a code span or an escaped image grants nothing, only when the file's leading bytes are PNG, JPEG, GIF, WebP, or AVIF, and only within the owner's attachment image byte limit. A relative destination resolves from that Session's current working directory, as the page resolves it. Every other path is refused, including one that only a user message or a plain link names.


Shareable viewer methods come from installed plugins' live Remote methods, enumerated from the Host's Typert registry in [`shareable-catalog.ts`](src/host/shareable-catalog.ts). DSH core service namespaces are excluded ([`EXCLUDED_SHARE_NAMESPACES`](src/host/shareable-catalog.ts) lists them), and so are components of a core profile bundle as the plugin manager reports them; other user-installed and DSH experimental plugins remain. The owner may open every installed plugin at once, or set each plugin to none, all its methods, or a subset. There is no read/write distinction: a method is callable only where the live catalog and that share's own policy name it, on the resources the reader can see. Until the plugin manager reports its bundles the catalog is empty, so a Host without a plugin manager offers viewers no plugin method. Viewer decisions read the catalog from memory and never read package files.

The Owner Gateway decides each call on the Session and Workspace it names and refuses a call whose target is missing or invalid. The viewer's Session list and workspace membership are trimmed to the source and the children that viewer owns. Of the owner's saved environments, the viewer's Workspace feed carries only the default environment of each Workspace delivered to it, with its directory paths. Every `workspace/*` method except `follow` stays owner-only, including `updateEnvironment`, which replaces an environment's resources, and `checkResources`, which answers whether a path on the owner's machine is an existing directory. The page reads each Session's own answer from the reader's access snapshot, so a selection change never carries the previous Session's permission across. Unknown or unreadable modes fail closed. The Owner rechecks admission for source and child calls; revocation cancels the affected calls and streams, and a share whose admission narrows stops the running turn a share viewer started. The page distinguishes authentication, access, expiry, stopped shares, offline owners, and transport failures, and retries only the failures classified as repeatable.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The viewer page is the Owner's own Web shell. The Liveshare server fetches the Owner's rendered index document through an `asset` read and places the carrier script from [viewer-carrier.ts](../liveshare-protocol/src/viewer-carrier.ts) first in it. Shell assets, client plugin bundles, and the three exact top-level files the index references against the document base — `manifest.webmanifest`, `favicon.svg`, and `favicon-dark.svg` — arrive through the same read, from the Owner's frontend reader and client module registry, so the page runs every Owner plugin at the Owner's version. Source maps are refused on every asset path, and that check is the authoritative one: an `asset` read forwarded through the Liveshare server arrives here unread, so the Liveshare server's own same-named rule covers its page-resource route only. The served document also drops its manifest link, which a browser would otherwise fetch without credentials. The carrier installs `__DSH_FILE_UPLOAD__`, whose `fetch` opens a composer upload through `liveshareViewer/uploadOpen`, sends ordered base64 chunks through `liveshareViewer/uploadChunk`, completes it through `liveshareViewer/uploadComplete`, discards it through `liveshareViewer/uploadAbort` on cancellation, and converts Connection calls and Gateway streams into `POST {base}/__share/rpc` requests. It forwards the read-only page-origin owner routes the Liveshare server cannot answer — `/open-in-app/apps` and `/api/present.host` — through that channel instead of leaving them to the Liveshare server's tail. The Liveshare server supplies the authenticated actor outside the opaque body. The Owner's read handler dispatches each reader's calls and streams into its own Connection and Gateway as one Peer per share and reader, whose `share-viewer` principal carries the share and the server-asserted identity. The Gateway decides that Peer's calls, and the Session notifications it forwards to it, through [`dsh-api-remote-access`](../../api/remote-access/README.md) from the `share-viewer` policy this package registers: a served reader holds read roles on the shared Session, its own forks, and the Workspaces holding them, fork and write roles whose conditions apply the share's tier and its own fork switch, and nothing else; attachment upload and the `@` session candidates ride the read roles. The read handler keeps the share-lifecycle refusals, Liveshare server authority refresh, cold Session preparation, and fork orchestration, reads the policy's write rules before it prepares or dispatches a prompt or stop, and disposes a reader's Peer when its grant ends, the share stops or expires, or a re-check refuses it. Preparing a share's source Session also starts when a reader asks for its page or opens a stream, so a host that restarted before that Session's agent was live still gains the actions it drives with; a share whose Session cannot be confined states that instead of the read-only fact. This package's browser face mounts the viewer surfaces when the carrier's `__DSH_LIVESHARE_VIEWER__` global is present and the Share action otherwise. The served index assigns the reader's own access snapshot to the global that every index sets to the owner baseline, and the page then follows the reader's `remoteAccess/follow` snapshot; CSS hiding is not authorization.

Fork requests bind the actor, share, source, operation identity, and completed prefix. A durable reservation and the recorded child let a retry of a recorded operation replay the same child; the owner's `SessionForkRequest` mints the child id, so a request interrupted after the child was created but before it was recorded forks again. Registry mutations are asynchronous and resolve only after locked read-modify-write and atomic publication; callers must await reservation, recording, and revocation. Cold activation uses the Host’s ordinary Agent lookup, with serial `agent/created` enforcement before queued input can run, not a Remote `session/prepare` endpoint. The child scope retains one fail-closed guard; reconnection replaces its enforcement installation, and releasing an old installation cannot remove its successor. Refusals carry one identity per condition whether the guard or a confined replacement decides: a path outside the granted workspace is `FsError` `FS_SANDBOX_DENIED`; a tool, or a write, that the fork's limit or the share's current grant does not admit is `LiveshareForkDeniedError` `FORK_TOOL_NOT_PERMITTED`; the guard's other refusals use the remaining `FORK_*` codes in [fork-errors.ts](src/host/fork-errors.ts); and arguments a replacement cannot confine fail with `ToolArgsError`.

A reader's prompt reaches the Session as a `user-rpc` message whose `source.principal` names that reader, and the pre-step re-checks every entering message's viewer against the Relay's admission before it reaches the model. Execution is confined per turn: while any share over the Session is active, a turn whose admitted input names a share viewer runs the Host's confined replacements for the read and search surface (`read`, `read_image`, `glob`, `grep`, `present`), keeps the deployment's own definitions of the tools with no local file effect (`todo_write`, `skill`, `web_search`, `web_fetch`), admits the PTC transport `run_code` from the selected root registry, and, when some share may write, its bounded `edit` and `write`. Every other tool is refused to that turn, and every path a permitted call declares is resolved and checked against the granted root. An owner-started turn keeps the Session's native tools until the last share stops or expires. The turn decision is Host memory only, recomputed for each turn and never appended to the Session log. Each operation re-reads the shares' current Relay grants and checks the resolved target against the granted root. A reader's stop is dispatched through the Gateway like a prompt: the `share-viewer` policy admits it while the share's tier is established and the Session is confined, and the owner's own Session controller stops whatever turn the Session is running, including one the owner started. Reads and writes preserve the normal write-observation policy. See the [LiveShare subsystem](../../../docs/subsystems/liveshare.md) for the execution rules.

| Owner | Source |
|---|---|
| Login, credential storage, and gateway lifetime | [share-host.ts](src/host/share-host.ts) |
| Share-management operations and their `liveshareShares` Remote | [share-operations.ts](src/host/share-operations.ts), [share-remote.ts](src/host/share-remote.ts) |
| Fork records and runtime enforcement | [fork-registry.ts](src/host/fork-registry.ts), [fork-enforcement.ts](src/host/fork-enforcement.ts), [shared-tools.ts](src/host/shared-tools.ts) |
| Clean-up for permanently deleted Sessions | [session-deletion.ts](src/host/session-deletion.ts) |
| Page carrier, viewer surfaces, and served-page reads | [viewer-carrier.ts](../liveshare-protocol/src/viewer-carrier.ts), [client/index.ts](src/client/index.ts), [viewer-session-plugin.ts](src/client/viewer-session-plugin.ts), [viewer-assets.ts](src/host/viewer-assets.ts) |
| Shared identity and frame definitions | [protocol package](../liveshare-protocol/README.md) |
| Registration and socket-scoped request correlation | [registration-url.ts](src/owner-gateway/registration-url.ts), [pending-rpc.ts](src/owner-gateway/pending-rpc.ts) |

Registration declares the wire version and optional capabilities. A declared mismatch receives HTTP 426; there is no version translation. IPC requests use unique tokens bound to their original socket and worker generation; responses and cancellation match token, share id, and Liveshare server id. Unsupported requests receive a scoped refusal when they can be correlated.

The optional `share-access-state` frame and authenticated request-list response supply complete, versioned Liveshare server authority. The Host retains the Owner's selected mode separately and uses the narrower mode for execution. All complete request-list reads, including management reads, apply the same version and generation checks; missing authority invalidates admission. A request that first discovers revocation receives `403 viewer-not-authorized`, while other revoked work is cancelled. The `share-viewer` policy and `agent/pre-step` bind the receiving Session to the share's source or that actor's recorded child. Queued external input refreshes authority even after restart; a deleted share cannot authorize recovered Inbox input. See the [shared protocol reference](../liveshare-protocol/README.md) for snapshot fields.

Viewer streams belong to their opening actor. Notifications and control projections expose only the source and that actor’s children; interactive approvals and questions remain on the Host. The viewer reads history through `session/events`. Its Session list, follow snapshots, and control baselines carry the `forkLineage` UI projection for its own forks. The per-Session grants of the reader's access snapshot decide whether the page offers prompt and stop, independently of display lineage.

The external Liveshare server's service, stores, OAuth provider, and deployment remain separately owned. Owner-only tests live here; tests that start both complete products remain with the upper Liveshare server integration.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [LiveShare subsystem](../../../docs/subsystems/liveshare.md)
- [Web bundle](../../bundle/web-app/README.md)

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the host driving viewer prompts into the shared Session, so a model request follows the viewer input that host forwards as that Session's ordinary user input.

#### KV Cache effect

Viewer prompts enter the shared Session as ordinary user input, so they extend the same cached prompt prefix the owner's own input extends; the bundle adds no request field, tool, or system-prompt text of its own.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Owner, viewer, and the Liveshare server require matching versions; cross-version compatibility is not established.
- The owner cannot refuse attachment uploads for an admitted viewer: a viewer that may read a Session may also attach files to it, independent of the tier and of the fork switch. This is an accepted risk.
- Viewer file operations are confined by a path check against the granted root, so a local process that swaps a directory inside the grant for a symlink between the check and the open can redirect them; directory-handle anchoring is deferred to a separate change. Viewer tools are limited to the confined read and search surface (`read`, `read_image`, `glob`, `grep`, `present`), the tools with no local file effect (`todo_write`, `skill`, `web_search`, `web_fetch`), the PTC transport `run_code`, and, at the write tier, bounded `edit` and `write`; `bash`, `pwsh`, `cua`, `plugin_manager`, the `schedule_*` tools, and no other name is granted. A `run_code` program is not bounded by the share: [Session tiers](#session-tiers) states what its program may reach.
- The viewer does not reach the owner's workspace files or terminals: `workspaceFiles/*` and every `terminal/*` method stay owner-only at every tier, so the reader has no file preview and no shell. It also has no DSH core management authority; an installed plugin the owner opens can still change what that plugin owns.
- A local image renders on the viewer page only from Markdown image syntax in an assistant message; hover previews of image links and `<img>` HTML stay unavailable, and so does a Windows destination whose backslash precedes punctuation, such as `D:\repo\.github\chart.png`. An image in a message that is still streaming is read again for about 30 seconds, until its step is committed. A write-tier reader can ask the model to reference any image path on the owner's machine, and the share then serves that image. This is an accepted risk.
- `liveshareShares.addSessions`, `removeSessions`, and `setPrimarySession` have no Share-dialog entry, and a viewer page reload returns to the share's first source; the other sources are reached from the reader's Session list.
- All source Sessions of a share must belong to one Workspace; an addition from another Workspace, or one no Workspace lists, is refused.
- Endpoint capabilities enumerate installed plugins' Remote methods from the live Typert registry in [`shareable-catalog.ts`](src/host/shareable-catalog.ts); DSH core service namespaces are excluded. There is no sandbox around a method call and no read/write classification: granting a method trusts that installed plugin's code, which runs in the Host process. A selected method is callable by every authenticated share viewer on the resources the policy binds, across the `global`, `session`, and `workspace` resource kinds.
- Core components are told apart only through the plugin manager's bundle list. A Host whose plugin manager is absent or cannot list its bundles offers no plugin method at all, and the owner log states why; a namespace not in `EXCLUDED_SHARE_NAMESPACES` that a non-core bundle mounts stays selectable.
- The owner selects installed-plugin methods in the share panel through a global switch and per-plugin rows. The global switch is `none` (open nothing), `custom` (follow the per-plugin list), or `all` (open every method the live catalog offers). Each plugin is then off, all its methods, or a subset; a partial selection stores an explicit method list, so methods the catalog adds later stay closed until the owner saves again. Plugin rows use the package's localized title when one exists and otherwise fall back to the package segment or namespace; search and bounded scrolling keep a large catalog usable. The selection is share-wide: every admitted viewer may call a selected method on the resources the policy binds, and per-viewer method levels are not established. Method authorization is independent of the session tier; the core share roles still decide Session and Workspace calls. A selection naming a method the catalog no longer offers exposes nothing but stays stored until the owner saves again.
- The `@` reference picker in the viewer's composer lists every Session on the owner Host, not only the shared Session and the reader's own forks: `sessionReferenceResolver/candidates` answers from the whole session index, so an admitted viewer reads the id, title, and working-directory path of each Session there, and that directory path can name the owner's folders even though the reader can open none of those Sessions. The picker is a read surface only; a viewer who cites a Session it cannot open still gets that Session's snapshot prepared for its prompt. Shares whose titles or paths are themselves sensitive should not be admitted to viewers, or wait for a candidate list confined to visible Sessions.
- `fileReferences/list` is classified `reader-session-read` and listed in the read role, but a share viewer cannot reach it: the method takes an `Agent` rather than a request naming a Session, so the Session resource resolver finds no Session to bind and the Gateway decides the call with no resource to check. The classification stays for when the method gains a request object; the `@` file picker therefore offers no files on the viewer page.
- A Workspace that stops holding a Session the reader can see leaves the reader's Workspace feed only at that Workspace's or the Workspace order's next change ([remote access limitation](../../api/remote-access/README.md#known-limitations-and-deferred-work)).
- Registry file locking prevents concurrent file writes from dropping durable entries, but each registry reads its own in-memory snapshot. One running Host claims the owner state directory through `owner-host.json`, so a second Host on the same home reads the shares without registering or changing them and refuses every `liveshareShares` operation that would change a record or contact the Liveshare server for one with `liveshareShares/owner-state-held`; adding Sources to a share in the dialog, the share list, and the audit read included. It still imports a credential, which is its own sign-in, but that import claims and re-registers nothing. A Host that a successor replaced detects it on its next share operation and refuses the same way. The claim is advisory, is reclaimed once its process is gone, and is still not a multi-host authorization service.
- No runtime invariant companion is published: authorization is checked in the operations themselves, and this package has no separate invariant observer.
- A worker restart re-registers retained shares but does not replay viewer streams; viewers recover through their transport. Registration refusals 401, 403, 404, 410, and 426 stop that share’s reconnect loop until something registers it again: republishing or changing its tier does, and so does storing a credential for that Liveshare server, which registers the shares that address left offline. A transient handshake failure retries with a doubling delay capped at three minutes. Automatic reconnection stops after twenty consecutive failures or one hour without admission, measured from the first dial. Manage Shares distinguishes a stopped reconnect loop from one still retrying. A restore presents the credential this host holds for the share’s Liveshare server whatever this host’s own expiry read says, because the Liveshare server renews the login behind it and only the Liveshare server decides whether that credential still authorizes; a new share is still refused on that same local read.
- The access mode grants `view` admission, while effective fork/write authority comes from the share mode. Per-viewer execution levels and immediate cross-instance stop/cancellation completion are not established; cancellation cannot undo committed writes. A grant that ends stops the running turn of each source Session only when a share viewer started it, so the owner's own turn keeps running; a turn this host cannot attribute is stopped with the grant. A write-to-readonly snapshot denies later writes but does not promise immediate cancellation of a running child turn.
- Final assembled snapshot verification remains required before the feature is ready for release.
- On the viewer page, client reads that bypass the Connection carrier (deliverable reads, open-in-app, PDF assets, HMR events) reach the Liveshare server rather than the Owner; the index document's root-absolute manifest and icon links do not resolve under a Liveshare server prefix.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
