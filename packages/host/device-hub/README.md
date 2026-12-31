---
description: "Authenticated browser presence and the Host device directory."
kind: "package-reference"
---

# @deepseek-ai/dsh-device-hub

English | [中文](README.zh.md)

## Summary

Host plugins can register devices, add attributes to existing devices and query their connection status. Authenticated owners can read device IDs, device types, transport security and plugin attributes from the directory. The Host UUID is the trusted local Peer's ID. It survives Hub reloads and changes when the Host restarts or its Connection service is recreated. Its in-memory directory belongs to the current plugin instance.

## Table of Contents

- [Register devices](#register-devices)
- [Add device attributes](#add-device-attributes)
- [Observe device lifecycle](#observe-device-lifecycle)
- [Observe device content](#observe-device-content)
- [Publish connection states](#publish-connection-states)
- [Read presence](#read-presence)
- [Sign out a device](#sign-out-a-device)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Register devices

An authentication provider registers the Peer it admitted. Call `bind(peer, identity)` for a verified, fixed device identity or `bindLogin(peer, login)` for a login whose device can be recognized later. Use `lookup(peer)` to read the binding. A pairing provider can call `pending(identity)` while an applicant awaits approval.

The issuer passes the admitted `DeviceLogin` record to `bindLogin` on connection and when Device Hub reloads. Its `id` is the provisional ID for the login. If the issuer has previously recorded a device for the same verified credential, it includes that ID in `lastKnownDeviceId`. While that device is listed, the directory omits the provisional row. The returning Peer must complete recognition before the Hub associates it with a device.

Browser providers can call `readBrowserDeviceDetails(headers, signedPlatform?)` from `/identity` to read device directory display fields from the request’s User-Agent and Client Hints. A signed platform takes precedence and suppresses a model or version reported for a different platform.

On the first presence frame of each authenticated browser connection, the Hub Client uses [Device Info](../../client/ui-device-info/README.md) to collect display details and calls `reportBrowserDetails`. The Host applies the report to the calling login. The directory displays the platform name exactly as the page reports it, or uses the login’s platform when the page omits it. It retains the login’s model and OS version only when they apply to the displayed platform. For example, a desktop-mode iPad can appear as iOS without the macOS version from its login request. Reports follow the login when it is recognized and stay in memory while the directory retains the row. The browser reports again after its presence stream reopens.

When the issuer knows the time of the original successful login, include `loginAt` in the `DeviceLoginIdentity` passed to `bind` or `bindLogin`. Use Unix milliseconds and pass the same timestamp when registering that login again.

`DeviceInfo.lastLoginAt` is the latest supplied login time for the device, including logins recognized later as belonging to it. The field is absent for pending applicants and devices with no supplied login time. The directory keeps the time while it retains the row, including after the last Peer unbinds. After a reload, the directory rebuilds the field from the timestamps supplied when issuers register their active logins again.

The default recognition source, `browser-profile`, asks interactive browsers for a private key stored per origin in IndexedDB. The Hub derives a public device UUID from the verified key and its source. Two logins using the same profile can share a directory row while keeping independent Peers. A login whose device is still unknown retains its own row and can report presence.

Set `browserProfileRecognition: false` on Device Hub to disable profile collection. A Host plugin can then call `const policy = ctx.deviceHub.registerRecognition('company/inventory')` once in its scope. After verifying an asset identifier for a bound Peer, call `policy.identify(peer, assetId)`. Only one recognition source can be active. Its keys must be stable across reloads. The same key under a different source identifies a different device.

For evidence collected by a client, pass a verifier as the second argument to `registerRecognition`. It receives the authenticated Peer, the client's JSON evidence and a cancellation signal. Return a verified source-local key or `undefined` when the evidence is insufficient. A client plugin injects `deviceRecognition`, checks its `source`, and calls `report(evidence)` before its `signal` aborts. The Hub leaves the Peer online while the plugin collects or verifies evidence.

When Device Hub mounts or reloads, register the issuer’s active Peers again using `ctx[Context.services].trace(scope.deviceHub)` from the issuer’s context. The issuer retains its Peers and connections while the directory reloads.

Use `ctx.deviceHub.get(deviceId)` to read the current `DeviceInfo` for a known ID, including a pending applicant or a device retained after its last Peer unbinds. An `identified` event supplies the current browser device ID. The method returns `undefined` when the ID has no row in the directory.

`kind` identifies the device category and the optional `platform` names its operating system. Two devices can both have `kind: 'phone'` and report `ios` and `android` respectively. For a browser running on macOS, a provider can report `browser` and `macos`. Plugins can supply their own platform string or omit the field when the operating system is unknown. Both fields are display hints.

A provider can supply a known device `model`, add `platformVersion` alongside `platform`, and report a `browser` with its `name` and optional `version`. Re-registering a login can update these details. When a field is omitted, the Hub keeps the previous value if it still applies. A change of operating system or browser name discards the old version of that operating system or browser.

The `secure` flag reports TLS observed by the Host listener. A TLS-terminating reverse proxy with an HTTP upstream therefore yields `secure: false`. The provider authenticates the connection before binding it.

A Host plugin can declare its own device kind in `DeviceKindMap`. For example, an SSH provider can bind an authenticated Peer to a device ID it has issued or verified. Pass `ctx.deviceHub` to the helper and call the returned disposer when the binding ends.

```ts
import type DeviceHub from '@deepseek-ai/dsh-device-hub'
import type { DeviceId } from '@deepseek-ai/dsh-device-hub/types'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceKindMap {
    ssh: true
  }
}

function bindSshDevice(hub: DeviceHub, peer: PeerScope, id: DeviceId, observedTls: boolean, loginAt: number) {
  return hub.bind(peer, { id, kind: 'ssh', secure: observedTls, loginAt })
}
```

The directory sends the literal value `ssh` even to clients built without the provider. When a client has no presentation for a kind, it can show the received string alongside a generic device icon.

## Add device attributes

A Host plugin can add information to a device registered by another plugin. Declare the key and its JSON value type in `DeviceAttributeMap`, then call `registerAttribute(key)` once from the contributing plugin's scope. Use a plugin prefix to avoid naming collisions. The Hub rejects a second registration for the same key. The directory's JSON decoder drops keys named exactly `__proto__`, so the Hub rejects that name for both attributes and keys in JSON objects at any depth.

```ts
import type DeviceHub from '@deepseek-ai/dsh-device-hub'
import type { DeviceId } from '@deepseek-ai/dsh-device-hub/types'

type Author = 'custom' | 'my' | 'remote'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceAttributeMap {
    'inventory/author': Author
    'audit/lastAccessAt': string
  }
}

function registerInventory(hub: DeviceHub) {
  const author = hub.registerAttribute('inventory/author')
  return (id: DeviceId, value: Author) => author.set(id, value)
}

function registerAudit(hub: DeviceHub) {
  const lastAccessAt = hub.registerAttribute('audit/lastAccessAt', {
    merge(profileValue, loginValue) {
      return Date.parse(loginValue) > Date.parse(profileValue) ? loginValue : profileValue
    },
  })
  return (id: DeviceId, accessedAt: Date) => lastAccessAt.set(id, accessedAt.toISOString())
}
```

Pass each plugin's `ctx.deviceHub` to its registration function. The inventory plugin can record `'remote'` once. The audit plugin can update the timestamp on each access it observes. Use the ID of an existing device, for example from `lookup(peer)`. Setting a value for an unknown device fails. The handle's `delete(id)` removes its value for one device. Calling `dispose()` or unloading the contributing plugin removes its key from all devices.

Attributes stay with the directory row across Peer bindings. When the Hub merges a provisional browser login into an existing profile, it copies attributes that appear only on the login row. For a key present on both rows, it keeps the profile value by default. A plugin can register `merge(profileValue, loginValue)` for its own key. For example, the audit plugin keeps the later access time regardless of which row recorded it.

The merge function must be synchronous and side-effect free. It receives copies of both values and returns a JSON value of the declared type. If it throws or returns a value the directory cannot transmit, the Hub logs the failed key, retains its profile value and continues identifying the browser and merging the other keys.

Clients read the JSON values from `device.attributes` even when built without the contributing plugin. For example, `device.attributes?.['inventory/author']` can contain `'remote'`. The Hub omits `attributes` when the row has no values and preserves explicit `false` and `null`.

## Observe device lifecycle

A Host plugin can call `ctx.deviceHub.observeLifecycle(listener)` to discover devices registered by other plugins. The listener first receives a `snapshot` of the directory as it stood at registration, then later changes in order. A plugin that loads after devices have connected can therefore initialize and maintain its inventory with the same subscription.

| Event | What the observer receives |
|---|---|
| `snapshot` | All current device rows, including pending applicants and retained devices, and all current Peer bindings. |
| `added` | The new device row. When a new row is created by binding a Peer, `added` precedes `bound`. |
| `bound` / `unbound` | The `deviceId` and `peerId` of the binding that started or ended. A device with several Peers can receive each event several times. |
| `identified` | A browser Peer's `previousId`, new `deviceId` and `peerId` when its login is associated with its browser profile. |
| `removed` | The `deviceId` of the row that left the directory. If browser identification retires its old row, this event follows `identified`. |

For example, a plugin can keep track of the device associated with each currently bound Peer. Pass the plugin's `ctx.deviceHub` to this helper.

```ts
import type DeviceHub from '@deepseek-ai/dsh-device-hub'
import type { DeviceId } from '@deepseek-ai/dsh-device-hub/types'
import type { PeerId } from '@deepseek-ai/dsh-typert-protocol'

function trackBindings(hub: DeviceHub) {
  const deviceByPeer = new Map<PeerId, DeviceId>()
  const stop = hub.observeLifecycle(event => {
    switch (event.type) {
      case 'snapshot':
        for (const binding of event.bindings) deviceByPeer.set(binding.peerId, binding.deviceId)
        break
      case 'bound':
      case 'identified':
        deviceByPeer.set(event.peerId, event.deviceId)
        break
      case 'unbound':
        deviceByPeer.delete(event.peerId)
        break
    }
  })
  return { deviceByPeer, stop }
}
```

Lifecycle events describe changes to directory membership and Peer bindings. Host plugins can also [observe record content for one device or the whole directory](#observe-device-content), including attribute and presence updates.

The Hub invokes observation listeners synchronously. It sends lifecycle events before device record events caused by the same change. If a callback changes the directory or registers another listener, notifications triggered by that call follow the current batch. Each listener receives its own copy. The Hub continues delivery while asynchronous callbacks run and logs callback failures. Call the returned disposer to unsubscribe. Unloading the observing plugin also ends the subscription. On Hub shutdown, listeners stop before the directory is cleared.

## Observe device content

Call `ctx.deviceHub.observeDevice(deviceId, listener)` to follow one directory record. The listener first receives a `snapshot` event whose `device` is the current `DeviceInfo` or `null` if the record is absent. When the record appears or one of its fields changes, the listener receives an `updated` event with the complete record. The Hub skips updates that leave the record's values equal.

When a record leaves the directory, the listener receives a `removed` event with its `deviceId` and continues following that ID. When the `identified` lifecycle event assigns a browser its profile ID, use the event's `deviceId` to subscribe to that record.

Call `ctx.deviceHub.observeDirectory(listener)` to track records across all device IDs. The initial `snapshot.devices` contains all current rows and is empty when the directory is empty. Subsequent `updated` events carry one complete row when it appears or its contents change. A `removed` event carries the ID of the row that left the directory.

For example, a Host plugin can maintain a set of SSH devices with at least one reconnecting channel. When the last such channel recovers, the plugin receives an `updated` event and removes the device from its set. The device stays in the directory.

```ts
import type DeviceHub from '@deepseek-ai/dsh-device-hub'
import type { DeviceId, DeviceInfo } from '@deepseek-ai/dsh-device-hub/types'

function trackReconnectingSsh(hub: DeviceHub) {
  const ids = new Set<DeviceId>()
  function update(device: DeviceInfo) {
    const reconnecting = device.states.some(state => state.source === 'example/ssh' && state.status === 'reconnecting')
    if (device.kind === 'ssh' && reconnecting) ids.add(device.id)
    else ids.delete(device.id)
  }
  const stop = hub.observeDirectory(event => {
    switch (event.type) {
      case 'snapshot':
        event.devices.forEach(update)
        break
      case 'updated':
        update(event.device)
        break
      case 'removed':
        ids.delete(event.deviceId)
        break
    }
  })
  return { ids, stop }
}
```

## Publish connection states

After binding a Peer, a Host plugin can call `registerPresence(peer, source, open)` with its own source name and an async iterable factory. The Hub calls the factory once at registration. Each value the iterable yields becomes that stream's current status. For example, an SSH provider whose channel exposes its current status and emits `statusChange` and `close` events can publish it as follows.

```ts
import { on, type EventEmitter } from 'node:events'
import type DeviceHub from '@deepseek-ai/dsh-device-hub'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'

type SshChannel = EventEmitter & {
  readonly closed: boolean
  readonly status: 'ready' | 'reconnecting'
}

function publishSshPresence(hub: DeviceHub, peer: PeerScope, channel: SshChannel) {
  return hub.registerPresence(peer, 'example/ssh', async function* (signal) {
    if (channel.closed) return
    const changes = on(channel, 'statusChange', { signal, close: ['close'] })
    yield channel.status
    for await (const _ of changes) yield channel.status
  })
}
```

The Hub removes the stream's entry when the iterable ends or throws. Unbinding the Peer, unloading the plugin or calling the returned disposer aborts the stream. The factory must honor its `AbortSignal` so its listeners and pending reads can finish. To keep `reconnecting` visible between connection attempts, keep the stream open across those attempts.

## Read presence

The owner can read `deviceHub/list` or subscribe to the Client resource `dsh-resource://device-hub/devices`. The response contains `hostId`, `currentDeviceId`, `devices` and `pollIntervalMs`. `currentDeviceId` identifies the calling Peer’s verified device. It is null for an unbound Peer or a login awaiting recognition. Each interactive browser tab opens a `deviceHub/presence` stream on its authenticated Gateway connection. The first frame arrives when a provider binds that Peer and contains the Host UUID and the name of any source requesting client evidence. Until then, the tab contributes no device row or browser report. The Gateway heartbeat detects silent transport loss. If the stream ends unexpectedly, the tab logs the failure and waits for a new connection before reopening it. Host plugins can call `hasPresence(peer)` to check whether any tab on that Peer has an open browser presence stream. Other Peers bound to the same device have their own counts.

Each device has a `states` array. Its entries identify the `source` and the latest `status`. Plugin streams also carry a Hub-issued `streamId`, unique to that registration and stable between updates. Two SSH channels can therefore report different states under the same source. A client can read `live` from `dsh/gateway` and `reconnecting` from `example/ssh` on the same device, even if it was built without the SSH plugin.

The Hub reserves two source names. It reports `dsh/admission` only when there is no Gateway or plugin state to show.

| Source | Status | Meaning |
|---|---|---|
| `dsh/gateway` | `live` | At least one Gateway presence stream is open. |
| `dsh/gateway` | `disconnected` | The last Gateway presence stream ended. |
| `dsh/admission` | `pending` | The applicant is waiting for approval. |
| `dsh/admission` | `preparing` | An authenticated Peer is bound to the device. |
| `dsh/admission` | `unknown` | The directory retains the device after its binding ended. |

`pollIntervalMs` defaults to 2000. It sets the interval between reads while a client subscribes to the directory and the retry delay for browser presence when the Hub reloads. `maxDevices` defaults to 256 and limits retained disconnected or pending rows. Devices with an authenticated Peer remain in the directory regardless of this setting. Once unbinding exceeds the limit, the Hub removes the oldest rows without a bound Peer.

<a id="sign-out-a-device"></a>
## Sign out a device

Call `requestLogout(deviceId)` from another identified device. Issuers can revoke credentials for that ID while the target is offline, even after the Hub drops its directory entry.

If no registered issuer recognizes the device, the Hub returns `rejected` with reason `no-known-issuer` for a device on the management list and `not-found` otherwise. The reason is `unsupported` if every issuer that recognizes the device declines remote logout, or `in-progress` if a logout for the same ID is already running.

A `completed` result confirms that every issuer listed in `issuers` revoked its credentials for this device. Credentials from other plugins can still be valid, and the device can sign in again. A `failed` result lists each issuer’s outcome. Credentials already revoked remain invalid.

The management list keeps devices that disconnect or whose logout fails. After a completed logout, the next list omits the device if its last Peer has unbound and no new login has occurred during revocation. Signing in again restores the same recognized device to the list. Host plugins can still read its retained directory entry with `get(deviceId)`.

Register a credential issuer with `registerLogoutProvider(issuer, provider)`. The Hub calls `ownsDevice(deviceId)` to discover which issuers recognize the device. Set `mode` to `revoke` if the issuer supports remote logout or `none` if it does not. In `revokeDevice(deviceId)`, revoke all matching credentials and close their connections. If one issuer closes the target’s last connection, the remaining issuers still finish the request.

`revokeDevice` returns a `DeviceRevokeResult`. Return `{ state: 'revoked' }` when revocation is complete, `partial` when the issuer can confirm only part of the work, or `failed` when it cannot confirm any progress. Both `partial` and `failed` make the overall request `failed`. The requesting plugin can use these states for every issuer and read `details` only for issuers it recognizes. For example, a cookie issuer might return `{ state: 'partial', details: { sessionsClosed: 2, sessionsRemaining: 1 } }`. Only include public JSON in `details`. Keep cookies, tokens and private diagnostics with the issuer.

Call `notifyDeviceCredentialsChanged(issuer, deviceId)` synchronously when the issuer associates a credential with the device. An active logout includes issuers reported during its ownership lookup. If an issuer first reports ownership during revocation, or reports another credential after it starts revoking, the caller needs a new request to cover those credentials. The result marks that issuer `failed` if it supports logout, or `unsupported` if it opts out.

If new credentials change an issuer’s final state, its `details` still describe its own revocation attempt. A replacement registration cannot inherit those details. An exception in an issuer callback or details the Hub cannot transmit gives that issuer a `failed` row. The Hub sends the error privately to its `onLogoutFailed` callback while the issuer remains registered. Returning `partial` or `failed` does not trigger that callback. The caller can read the result while the issuer handles the error. During a reload, the Hub waits for active requests and failure reports to finish.

## Model Experience

None, as device registration and presence tracking run outside the model request.

#### KV Cache effect

Device presence contributes no model input or cached prefix.

## Known Limitations and Deferred Work

- Separate browsers on one computer or phone have separate profiles. Clearing site storage starts a new profile on the next visit. Private sessions lose their profiles when the browser discards their site data.
- On plain HTTP the login cookie and profile key travel unencrypted. Anyone with a copy of both can present the same login and profile.
- Reloading the directory clears its history. Each issuer registers its active Peers with the new directory, and open tabs report their profiles again over their existing WebSocket.

### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
