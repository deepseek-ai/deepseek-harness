---
description: "通过默认启动 Token 登录，并使用绑定 authority 的 Cookie 持续访问应用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-host-authentication-token

[English](README.md) | 中文

## 概述

打开带 Token 的启动地址以签发浏览器 Cookie，随后携带该 Cookie 继续访问应用。API 客户端通过 `/connect` 交换同一个进程 Token，取得独立连接凭据。插件保留默认 Cookie 格式与签名密钥记录，并通过通用 ConnectionAuthentication 服务注册。

## 目录

- [使用方式](#use-this-package)
- [浏览器退登](#browser-logouts)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用方式

将此函数插件与 Connection 和 Credentials 一同挂载。它还注入由 Connection 插件提供的 `connection.authentication`。存在 WebServer 时提供 HTTP 交换路由；认证 Provider 也能用于没有 Web 监听器的组合。插件通过 `webserver/entry-url` 贡献带签名的 `dsh web` 入口；打印与浏览器打开归 WebApp。包运行入口导出 `name`、`inject`、`Config` 和 `apply`。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `cookieMaxAgeDays` | `30` | 浏览器与 API Cookie 的绝对有效期，单位为天 |
| `browserLogout` | `revoke` | 允许在线和离线设备远程退出 Token 登录。设为 `none` 可关闭此功能。 |
| `logoutRealm` | 监听协议和端口 | 本监听器的凭据目录名。反向代理更换后端端口时，可以配置固定名称以继续使用原目录。 |
| `logoutCloseTimeoutMs` | `3000` | 凭据撤销落盘后，等待该登录的 WebSocket 正常关闭的毫秒数，超时后强制关闭。 |

在 WebApp runtime 上配置 `printUrl` 与 `openBrowser`，而非本插件。不发布启动入口时，认证仍然可用。

携带启动 Token query 的根路径请求由原 Token 交换处理：成功的 `GET /` 返回303、写入 Cookie，并重定向到 `./`；无效凭据返回401。其他路径的请求交给其路由 owner。WebApp 就绪后收集入口时，本插件向传入的基地址追加进程 Token，同时保留 authority、路径与其他 query 字段。贡献的入口允许自动打开。Token 不读取 WebApp 服务，也不拥有打印、就绪判断或原生浏览器打开器。

浏览器会把同一 hostname 的 Cookie 发给每个 port，因此该 hostname 下所有已登录 authority 的 Cookie 会出现在同一个 `Cookie` 请求头中。成功的根路径交换因此还会让请求携带的其他 authority 的 Cookie 过期，只保留声明的签发时间最新的 16 个。它只选取符合生成格式的名称，并在不验证签名的情况下读取签发时间，因为其他 Harness home 使用不同的密钥签名。`/connect` 交换不让任何 Cookie 过期。

打开有效的启动网址会签发浏览器 Cookie，有效期从此刻起算 `cookieMaxAgeDays` 天。Token 读取名称匹配的第一个 Cookie。如果它对当前 authority 和监听协议有效，Token 就为这份登录续期，否则开启一次独立登录。每份登录首次认证时都取得自己的 Peer，包括只提供请求头的情况。提供请求头和中止信号的请求持有 Peer，直到信号中止。并发请求和打开的连接会继续持有这个 Peer，Cookie 续期后也能复用。Device Hub 挂载或重载时，Token 重新登记活跃的 Peer，已打开的标签页可以继续在原有 WebSocket 上报 presence。

Token 从签名 Cookie 读取原始登录时间并登记到 Device Hub。续期保留该时间。签发时缺少登录时间的 Cookie 对应的时间仍为未知。Token 交换成功后，支持上报的浏览器可在后续请求中提供设备型号、操作系统版本和完整的浏览器版本。Device Hub 读取通过认证的请求中的 Client Hints 和 User-Agent。Token 用这些信息更新同一份登录对应的设备信息。

`/connect` 声明匿名路由准入：Connection 检查来源，handler 随后验证启动 Token、创建 API Peer，并在 v2 Cookie 中签入其 ID。有效 v2 Cookie 通过同一 Provider 认证页面与 API 请求。Peer 的 principal 与 RemoteAccess 决定权限，不区分页面/API purpose 等级。Token 限制每个 API Peer 只有一条 `/api/remote.mux` Socket；重复关联返回409，不撤销首条连接。该 Socket 关闭时先同步撤销凭据，再释放 Peer；后续使用该 Cookie 的请求被拒绝。其他升级路由（包括 Inspector CDP）不认领该 Peer，也不在关闭时撤销它。

签名密钥仍使用 Credentials 的 `client-connection/browser-session` grant 记录。Cookie 名称、签名 audience、有效期验证及监听器决定的 `Secure` 属性遵循既有协议。重载保留根应用的启动 Token 与尚有效 Cookie，并按需创建新的 Peer。Token 激活失败允许应用在缺少此验证器时继续运行，但不允许未认证访问受保护路由。Desktop 可以同时挂载本 Provider 与私有凭据 Provider。

-----

<a id="browser-logouts"></a>
## 浏览器退登

收到设备退登请求后，Token 撤销已关联到该设备的所有浏览器凭据，保存决定，再关闭各标签页中使用这些凭据的连接。凭据已撤销但有连接未能确认关闭时，Token 返回 `partial`。再次发起退登会重试关闭这些连接。其他设备继续访问。[让设备下线](../device-hub/README.zh.md#sign-out-a-device)

Token 使用从已签名的 authority 和 nonce 派生的私有指纹，同一凭据续期、标签页重连后仍可识别。Device Hub 识别出登录 Peer 所属的设备后，Token 记录其设备 ID，并在断线后保留该关联。Cookie 准入结果携带上次记录的设备 ID。Device Hub 重载时，Token 为每个活跃 Peer 重新登记这份登录历史，浏览器再确认当前配置标识。已有 WebSocket 继续工作。Cookie 自然到期影响新请求的准入。

Token 使用原签名密钥验证已有的浏览器 v1 Cookie 并为其续期，包括签发时没有 nonce 的 Cookie。设备退登的撤销决定单独存储。凭据撤销后，仅携带该 Cookie 的请求无法访问受保护路由。暂时无法确认撤销状态时，Token 返回服务暂不可用。下一次登录或设备退登请求会重试读取凭据存储。Token 在启用时发现无效记录，会报告记录的键并停止加载。请恢复格式兼容的记录，再重新加载 Token。`/connect` 的 v2 API 凭据沿用独立的 Peer 生命周期。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部说明 — 点击展开</summary>

插件通过 `ctx.connection.authentication` 注册验证器。Token 用同一个登录指纹查找浏览器 Peer 及其连接、存储设备归属并检查凭据是否已撤销。Token 用该指纹派生这次登录的临时设备 ID。对于缺少 nonce 的有效 v1 Cookie，Token 从已验证的签名派生 nonce，并在续期时将其写入新 Cookie。经过验证的 v2 API 凭据通过插件的 API Peer 表解析。WebServer 请求监听器负责根路径 Token 交换，匿名精确路由负责 `/connect`。

WebSocket 升级时，Token 再次验证浏览器 Cookie 是否仍对应已接纳的 Peer。撤销该登录时，Token 会取消尚未完成的握手，并等待这个 Peer 的已升级套接字全部关闭。对于 API Peer，Token 通过 `apiPeers.get(peer.id) === peer` 识别自己在 `/api/remote.mux` 上的连接。套接字关闭、出错或连接升级失败时，Token 在异步释放前撤销 API 凭据。释放 API Peer 也会关闭它的套接字。Web 接入卸载时会撤销自己的 API 凭据，并等待套接字和 Peer 清理完毕。同步 `webserver/entry-url` 监听器提供带签名的 URL。

原启动 Token 寿命与 Cookie 算法保留在内部 [BrowserAuth 实现](src/browser-auth.ts)。[插件入口](src/index.ts)负责 Connection、ConnectionAuthentication 与 WebServer 接线，[内部类型](src/types.ts)描述签发器使用的 HTTP 操作。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Connection](../../client/connection/README.zh.md) — ConnectionAuthentication 注册与既有 Peer 生命周期。
- [WebServer](../webserver/README.zh.md) — HTTP 路由与请求事件。
- [Credentials](../../credentials/credentials/README.zh.md) — 持久签名密钥记录。

<a id="model-experience"></a>
## 模型体验

无，因为插件认证 HTTP 调用方，不贡献模型输入。

#### KV Cache 影响

无；认证不修改模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 浏览器类型在登录时写入签名 Cookie。用于展示的设备型号、操作系统和浏览器信息来自请求头。字段及其版本取决于浏览器提供的信息。复制登录 Cookie 的客户端在凭据到期或被撤销前可以通过认证。
- 同一浏览器在同一 hostname 下最多保持 17 个 authority 的登录：最近一次登录的 authority，以及签发时间最新的另外 16 个。根路径交换按签发时间而非最近使用排序；Cookie 被过期的 authority 在下次加载页面时返回 401，直到重新打开其启动 URL。
- 浏览器的 `Cookie` 请求头若已超过 Node.js 的 16,384 字节请求头上限，会在交换运行前收到 431，因此在用户清除该 hostname 的站点数据之前不会有任何 Cookie 过期。在不执行过期的 Host 上登录仍会增加 Cookie。
- 明文 HTTP 不加密 bearer Cookie。Cookie 的 `Secure` 属性由监听器 TLS 决定。
- Token 中间件只拥有根路径交换。其他 HTML 或产品路径仍由路由 owner 处理，包括这些路径上的 token query。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
