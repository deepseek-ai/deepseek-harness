---
description: "已认证浏览器的在线状态与 Host 设备目录。"
kind: "package-reference"
---

# @deepseek-ai/dsh-device-hub

[English](README.md) | 中文

## 概述

Host 插件可以注册设备、为已有设备添加属性并查询连接状态。已认证的所有者可以从目录读取设备 ID、类型、传输安全性和插件添加的属性。Host UUID 取自可信本地 Peer 的 ID。重载设备目录会保留此标识，重启 Host 或重新创建 Connection 服务会更换它。当前插件实例拥有内存中的设备目录。

## 目录

- [注册设备](#register-devices)
- [添加设备属性](#add-device-attributes)
- [监听设备生命周期](#observe-device-lifecycle)
- [订阅设备记录](#observe-device-content)
- [上报连接状态](#publish-connection-states)
- [查询在线状态](#read-presence)
- [让设备下线](#sign-out-a-device)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

<a id="register-devices"></a>
## 注册设备

认证插件登记它接纳的 Peer。已经验证固定设备身份时调用 `bind(peer, identity)`，需要稍后识别设备的登录调用 `bindLogin(peer, login)`。用 `lookup(peer)` 查询绑定。配对插件可以在等待审批期间调用 `pending(identity)` 展示申请设备。

浏览器接入或 Device Hub 重载时，签发方将已接纳的 `DeviceLogin` 记录传给 `bindLogin`。`id` 是这次登录的临时设备 ID。如果签发方为同一个已验证凭据记录过设备，就在 `lastKnownDeviceId` 中提供该设备的 ID。只要列表中还保留该设备，目录就省略临时记录。重连的 Peer 完成本次识别后，Hub 才关联设备。

浏览器认证插件可以调用 `/identity` 的 `readBrowserDeviceDetails(headers, signedPlatform?)`，从请求的 User-Agent 和客户端提示（Client Hints）中读取设备目录的展示字段。以签名记录中的平台为准，并忽略为其他平台报告的型号和版本。

每条已认证的浏览器连接收到第一帧在线状态后，Hub 客户端通过 [Device Info](../../client/ui-device-info/README.zh.md) 采集展示信息，并调用 `reportBrowserDetails`。Host 把补充信息应用于发起调用的登录。目录原样显示页面上报的平台名称。页面未提供平台时，目录沿用登录记录中的平台。只有登录记录中的型号和系统版本适用于所显示的平台时，目录才会保留它们。例如，桌面模式的 iPad 可显示为 iOS，并省略登录请求里的 macOS 版本。识别设备时，补充信息随登录归入设备记录，并随目录记录在内存中保留。在线状态流重新打开后，浏览器会再次上报。

如果签发方知道登录最初成功的时间，可以在传给 `bind` 或 `bindLogin` 的 `DeviceLoginIdentity` 中提供 `loginAt`，单位为 Unix 时间戳毫秒。重新登记同一次登录时，沿用原来的时间。

`DeviceInfo.lastLoginAt` 是签发方已上报的该设备最近一次登录时间，包含识别后归入该设备的登录。待审批设备或没有上报登录时间的设备会省略此字段。最后一个 Peer 解绑后，只要设备记录还在，目录就会保留该时间。目录重载后，根据签发方重新登记活跃登录时提供的时间恢复该字段。

默认识别来源 `browser-profile` 会向交互式浏览器请求保存在当前站点 IndexedDB 中的私有标识。Hub 根据验证后的标识及其来源派生公开的设备 UUID。同一浏览器配置下的两次登录可以归入同一设备记录，各自保留独立的 Peer。尚未识别出设备的登录保留自己的记录，也可以上报在线状态。

在 Device Hub 配置中设置 `browserProfileRecognition: false` 即可停用浏览器配置标识采集。Host 插件随后可在自己的作用域内调用一次 `const policy = ctx.deviceHub.registerRecognition('company/inventory')`。为已绑定的 Peer 核实资产编号后，调用 `policy.identify(peer, assetId)`。同时只能有一个识别来源。该来源使用的标识需要在重载后保持稳定。不同来源可以使用相同编号，它们各自对应独立的设备。

如果证据由客户端采集，可将验证函数作为第二个参数传给 `registerRecognition`。它接收已认证的 Peer、客户端提交的 JSON 证据和取消信号。验证成功时返回来源内的稳定标识，证据不足时返回 `undefined`。客户端插件注入 `deviceRecognition`，核对其 `source`，在 `signal` 取消前调用 `report(evidence)`。采集和验证证据期间，Peer 可以持续上报在线状态。

设备管理挂载或重载时，签发方通过自己上下文中的 `ctx[Context.services].trace(scope.deviceHub)` 重新登记活跃的 Peer。目录重载期间，签发方继续持有 Peer 和连接。

已知设备 ID 时，Host 插件可用 `ctx.deviceHub.get(deviceId)` 读取当前的 `DeviceInfo`，包括待审批的设备，以及最后一个 Peer 解绑后仍保留的设备。`identified` 事件提供浏览器当前的设备 ID。如果目录中已没有对应记录，方法返回 `undefined`。

`kind` 表示设备类别，可选的 `platform` 表示操作系统。两部手机的 `kind` 都可以是 `phone`，而 `platform` 分别为 `ios` 和 `android`。对于 macOS 上的浏览器，插件可以报告 `browser` 和 `macos`。插件可以填写自己的系统名称，无法识别操作系统时可省略该字段。这两个字段仅供显示。

签发方可以提供已知的设备型号 `model`，随 `platform` 提供系统版本 `platformVersion`，也可以用 `browser` 提供浏览器名称 `name` 和可选的版本 `version`。重新登记登录时可以更新这些信息。省略字段时，Hub 会保留仍适用的原值。操作系统或浏览器名称变化时，Hub 会丢弃对应的旧版本。

`secure` 字段反映 Host 监听器实际观察到的 TLS。当反向代理终止 TLS、通过 HTTP 连接 Host 时，目录记录 `secure: false`。提供方先认证连接，再绑定设备。

Host 插件可以在 `DeviceKindMap` 中声明自己的设备类型。例如，SSH 提供方可以把通过认证的 Peer 绑定到自己签发或验证过的设备 ID。将 `ctx.deviceHub` 传给下面的函数，绑定结束时调用返回的解绑函数。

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

即使客户端构建时未引入 SSH 插件，从目录中读到的类型值依然是 `ssh`。遇到尚未适配的类型时，客户端可以使用通用设备图标，并原样显示收到的类型名称。

<a id="add-device-attributes"></a>
## 添加设备属性

Host 插件可以给其他插件已登记的设备补充信息。在 `DeviceAttributeMap` 中声明字段名和对应的 JSON 值类型，再从提供该字段的插件作用域调用一次 `registerAttribute(key)`。建议用插件名前缀区分字段。重复注册同一个字段时，Hub 会报错。目录的 JSON 解码器会丢弃名称恰为 `__proto__` 的键，因此 Hub 在登记属性和写入任意层级的 JSON 对象时都会拒绝这个键名。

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

两个插件各自把自己的 `ctx.deviceHub` 传给登记函数。清单插件可以一次写入 `'remote'`，审计插件可以在每次观察到访问时更新时间。写入时传入已有的设备 ID，例如通过 `lookup(peer)` 查到的 ID。给未知设备写入属性会报错。登记句柄的 `delete(id)` 删除该设备上的属性值。调用 `dispose()` 或卸载提供该字段的插件，会从所有设备上移除该字段。

同一设备绑定新的 Peer 后，目录会保留它的属性。浏览器的临时登录记录并入已有配置时，Hub 会用临时记录补齐配置缺少的字段，同名字段默认保留配置原有的值。插件可以为自己注册的字段提供 `merge(profileValue, loginValue)`。例如，上面的审计插件总是保留较晚的访问时间，无论它来自哪条记录。

合并函数必须同步执行且无副作用。两个参数都是字段值的独立副本，返回值必须符合该字段声明的类型，并能以 JSON 传输。如果函数抛出异常或返回目录无法传输的值，Hub 会在日志中记录出错的字段名，保留该字段在浏览器配置中的原值，并继续识别浏览器和合并其他字段。

客户端从 `device.attributes` 读取 JSON 值。即使构建时未引入对应插件，也能通过 `device.attributes?.['inventory/author']` 读到 `'remote'`。设备没有属性值时，Hub 省略 `attributes`。显式写入的 `false` 和 `null` 会原样保留。

<a id="observe-device-lifecycle"></a>
## 监听设备生命周期

Host 插件可以调用 `ctx.deviceHub.observeLifecycle(listener)`，获知其他插件登记的设备。监听器最先收到的 `snapshot` 反映注册时的目录，随后按顺序收到变更事件。即使设备在插件加载前就已连接，插件也能用同一次订阅建立并维护设备清单。

| 事件 | 监听器收到的内容 |
|---|---|
| `snapshot` | 当前全部设备行和 Peer 绑定，包括待审批的设备和解绑后仍保留的设备行。 |
| `added` | 新增的设备行。如果绑定 Peer 时创建了设备行，先收到 `added`，再收到 `bound`。 |
| `bound` / `unbound` | 刚建立或结束的绑定所对应的 `deviceId` 和 `peerId`。同一设备有多个 Peer 时，每个绑定分别产生事件。 |
| `identified` | 浏览器 Peer 从登录身份关联到浏览器配置时的旧 ID `previousId`、新 ID `deviceId` 和 `peerId`。 |
| `removed` | 从目录移除的设备行的 `deviceId`。如果关联浏览器配置时移除了旧行，先收到 `identified`，再收到此事件。 |

例如，插件可以持续跟踪每个已绑定的 Peer 当前属于哪台设备。将插件作用域里的 `ctx.deviceHub` 传给下面的函数即可。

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

生命周期事件描述设备进出目录和 Peer 绑定的变化。Host 插件还可以[订阅单台设备或整个目录的记录内容](#observe-device-content)，包括属性和在线状态的更新。

Hub 同步调用各类订阅的监听器。如果同一次变更同时产生生命周期事件和设备记录事件，生命周期事件先送达。监听器内的变更或新订阅产生的通知排在当前批次之后。每个监听器收到独立副本。异步回调运行期间，Hub 继续投递通知，并记录回调错误。调用注册时返回的函数可以取消订阅。卸载监听插件也会结束订阅。Hub 关闭时先停止通知，再清空目录。

<a id="observe-device-content"></a>
## 订阅设备记录

调用 `ctx.deviceHub.observeDevice(deviceId, listener)` 可跟踪一台设备的目录记录。监听器首先收到 `snapshot` 事件，其中的 `device` 为当前的 `DeviceInfo`，记录不存在时为 `null`。记录出现或字段发生变化时，监听器收到携带完整记录的 `updated` 事件。Hub 会跳过字段值相同的更新。

设备记录从目录移除时，监听器收到携带 `deviceId` 的 `removed` 事件，并继续跟踪该 ID。浏览器关联到配置 ID 时，可以使用 `identified` 生命周期事件中的 `deviceId` 订阅对应的记录。

调用 `ctx.deviceHub.observeDirectory(listener)` 可订阅整个设备目录。首次收到的 `snapshot.devices` 包含当前全部记录，目录为空时是空数组。此后，每当一条记录出现或内容发生变化，监听器就会收到携带该条完整记录的 `updated` 事件。记录离开目录时，`removed` 事件携带其设备 ID。

例如，Host 插件可以维护一份正在重连的 SSH 设备清单。只要有一条 SSH 通道正在重连，就将设备列入清单。最后一条重连中的通道恢复时，插件根据 `updated` 事件把该设备移出清单，设备记录仍保留在目录里。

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

<a id="publish-connection-states"></a>
## 上报连接状态

绑定 Peer 后，Host 插件可以调用 `registerPresence(peer, source, open)`，传入自己的来源名称和一个创建异步迭代器的函数。Hub 在登记时调用该函数一次。每次 `yield` 的值都会成为这条流的当前状态。以下 SSH 示例从通道读取当前状态，监听 `statusChange` 和 `close` 事件。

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

迭代器结束或抛错时，Hub 会从目录中撤下这条流的状态。解除 Peer 绑定、卸载插件或调用登记时返回的释放函数都会取消这条流。迭代器须响应 `AbortSignal`，以便移除监听器并结束等待中的读取。如果需要在两次连接尝试之间显示 `reconnecting`，插件可以在重连期间保持状态流打开。

<a id="read-presence"></a>
## 查询在线状态

所有者可读取 `deviceHub/list`，也可订阅客户端资源 `dsh-resource://device-hub/devices`。响应包含 `hostId`、`currentDeviceId`、`devices` 和 `pollIntervalMs`。`currentDeviceId` 指向调用方 Peer 已确认的设备；尚未绑定设备或登录身份有待识别时，该字段为 null。每个交互式浏览器标签页在已认证的 Gateway 连接上打开独立的 `deviceHub/presence` 流。提供方绑定该 Peer 后，标签页才收到第一帧，其中包含 Host UUID 和请求客户端证据的来源名称。绑定前，标签页不会产生设备记录或上报浏览器信息。Gateway 心跳可发现未正常关闭的传输连接。如果状态流意外结束，标签页会记录故障，等连接重建后再打开状态流。Host 插件可调用 `hasPresence(peer)` 查询该 Peer 上是否还有标签页开着浏览器 presence 流。同一设备绑定的其他 Peer 单独计数。

每台设备的 `states` 数组按条目列出来源 `source` 和最新状态 `status`。Hub 会为插件登记的每条流分配独立的 `streamId`，同一条流更新时沿用该 ID。因此，同一来源的两条 SSH 通道可以分别上报状态。同一台设备可以同时有 `dsh/gateway` 的 `live` 和 `example/ssh` 的 `reconnecting`，即使客户端构建时未引入 SSH 插件也能读取两者。

Hub 保留以下两个来源名称。设备没有可显示的 Gateway 或插件状态时，目录才返回 `dsh/admission`。

| 来源 | 状态 | 含义 |
|---|---|---|
| `dsh/gateway` | `live` | 至少有一条 Gateway 在线状态流保持打开。 |
| `dsh/gateway` | `disconnected` | 最后一条 Gateway 在线状态流已结束。 |
| `dsh/admission` | `pending` | 申请者正在等待批准。 |
| `dsh/admission` | `preparing` | 已认证的 Peer 已绑定到设备。 |
| `dsh/admission` | `unknown` | 绑定结束后，目录仍保留这条设备记录。 |

`pollIntervalMs` 默认为 2000，控制目录订阅的读取间隔，以及 Hub 重载时浏览器重新上报在线状态的重试间隔。`maxDevices` 默认为 256，限制保留的断开和待批设备行。持有已认证 Peer 的设备会保留在目录中。解绑导致无 Peer 行超过上限时，目录会移除其中最早登记的行。

<a id="sign-out-a-device"></a>
## 让设备下线

从另一台已识别的设备调用 `requestLogout(deviceId)`。目标设备离线时，签发方仍可撤销与该 ID 关联的凭据，即使 Hub 已从目录中移除该设备。

如果已登记的签发方都无法识别设备，Hub 返回 `rejected`。设备仍在管理列表中时，原因为 `no-known-issuer`，否则为 `not-found`。能识别设备的签发方都不支持远程退登时，原因为 `unsupported`。同一设备 ID 已有退登请求正在执行时，原因为 `in-progress`。

`completed` 表示 `issuers` 中列出的每个签发方都已撤销自己为该设备签发的凭据。其他插件签发的凭据仍可能有效，设备也可以重新登录。`failed` 会列出各签发方的处理结果，已撤销的凭据继续失效。

设备断开连接或退登失败时，管理列表仍保留该设备。退登成功时，如果最后一个 Peer 已解绑，且撤销期间没有新的登录，下一次查询管理列表就不会再返回这台设备。同一台已识别的设备重新登录后会再次出现在列表中。Host 插件仍可通过 `get(deviceId)` 读取目录保留的设备记录。

签发方通过 `registerLogoutProvider(issuer, provider)` 登记。Hub 调用 `ownsDevice(deviceId)` 查询哪些签发方能识别目标设备。支持远程退登的签发方将 `mode` 设为 `revoke`，不支持时设为 `none`。签发方在 `revokeDevice(deviceId)` 中撤销该设备的所有匹配凭据，并关闭对应的连接。即使某个签发方关闭了设备的最后一条连接，其他签发方仍会完成本次请求。

`revokeDevice` 返回 `DeviceRevokeResult`。全部撤销时返回 `{ state: 'revoked' }`，只能确认部分完成时返回 `partial`，无法确认任何进展时返回 `failed`。后两种状态都会让整次请求返回 `failed`。发起插件可以通过这些状态判断每个签发方的结果，只读取自己认识的签发方的 `details`。例如，Cookie 签发方可以返回 `{ state: 'partial', details: { sessionsClosed: 2, sessionsRemaining: 1 } }`。`details` 只包含可以向调用方公开的 JSON。Cookie、令牌和私有诊断信息由签发方自己保管。

签发方确认某份凭据属于该设备时，应同步调用 `notifyDeviceCredentialsChanged(issuer, deviceId)`。正在执行的退登请求会纳入归属查询期间报告的签发方。如果签发方在撤销阶段才首次报告归属，或者在自己开始撤销后又报告了其他凭据，调用方需要重新发起退登请求，才能处理这些凭据。支持退登的签发方在本次结果中标为 `failed`，不支持的标为 `unsupported`。

如果新增凭据改变了签发方的最终状态，`details` 仍描述该签发方这一次的撤销操作。同名插件重新注册后不会继承上一份注册的明细。如果回调抛出异常，或 Hub 无法传输明细，该签发方的结果为 `failed`。只要该签发方仍在注册，Hub 就会通过它自己的 `onLogoutFailed` 私下报告错误。签发方主动返回 `partial` 或 `failed` 不会触发这个回调。调用方在签发方处理错误期间就能读取退登结果。Hub 重载时会等待在途请求及其失败通知处理完毕。

<a id="model-experience"></a>
## 模型体验

无。设备注册和在线状态跟踪都在模型请求之外运行。

#### KV Cache 影响

设备在线状态不会写入模型输入或缓存前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 同一电脑或手机上的不同浏览器各有自己的配置。清除站点存储后，下次访问会创建新配置。无痕会话的配置会随浏览器清除该会话的站点数据而消失。
- 通过 HTTP 连接时，登录 Cookie 和浏览器配置值均以明文传输。持有两者副本的客户端可以使用同一登录身份和浏览器配置。
- 重载目录会清空历史记录。各签发方会向新目录重新登记活跃的 Peer，已打开的标签页通过原 WebSocket 再次上报浏览器配置。

### 开发备注

<details>
<summary>维护者工作上下文</summary>

无。

</details>
