# Agent Note: 浏览器启动令牌认证

Status: implemented

[English](2026-08-24-browser-token-authentication.md) | 中文

## 问题

Web Host 以当前操作系统用户的权限运行具有工具能力的 Session，但其 HTTP 接口用请求路由事实识别特权调用者。具体而言，按方法维护的 loopback 列表把 loopback `Host` 值视为本地 authority，尽管 HTTP 客户端可以控制该 header。能够到达服务器的调用者因此可以声明 `localhost`、进入配置方法，再利用模型发现等 Host 侧操作披露存储的凭据。随附 CLI 绑定 loopback 可以限制普通可达性，却不能认证被转发或以其他方式送达该 socket 的请求。

## 决策

默认浏览器 Token 实现遵循本决策，由 [`dsh-host-authentication-token`](../../../../packages/host/authentication-token/README.zh.md) 提供；独立 CLI/MCP 接纳由 [API connect 决策](2026-10-09-operator-scoped-connect-handshake.zh.md)定义。[Provider 决策](2026-11-07-browser-authentication-providers.zh.md)定义独立认证归属和平级 Token、Desktop、Remote 扩展接入，同时保留本凭据协议；Remote 产品本身尚未实现。

`dsh-client-connection` 在分发前认证完整 Host API。每个 API Proxy 方法、Remote 一元调用、通用 Connection channel 和 Remote WebSocket stream 都要求已认证 Peer；endpoint 所有权与方法名称不改变 authority。既有 Host/Origin 校验先执行，继续负责 DNS rebinding 和跨站请求防御，失败时返回 403。Host 可信但没有有效凭据时返回 401。浏览器信任规则仍由[载体级浏览器信任决策](2026-07-28-api-browser-trust-boundary.zh.md)持有。

Token 插件为每个 Host 根生成一个随机启动令牌，并跨插件重载保留。它通过 `webserver/entry-url` 贡献带签名的入口 URL；WebApp 提供普通基地址，并按自身启动配置负责在每个根应用中打印和打开入口一次。插件通过 `webserver/request` 处理根路径交换：`GET /?token=...` 把进程令牌交换为 cookie，再重定向到干净的 `./`。过时令牌同时带有有效默认 cookie 时，也重定向到干净的 `./`。插件向 `connection.authentication` 注册 Cookie 验证器，`frontend-static` 使用准入 Peer 渲染 index。默认 Token 请求缺失或携带无效凭据时得到最小 401 响应；非 index 静态资产保持公开。API Token 处理仍归独立的 `/connect` 握手。

浏览器 cookie 经过签名，绑定到规范化的 authority 和监听协议。名称区分同一主机的不同端口。cookie 仅属于该主机，设置 `Path=/`、`HttpOnly` 和 `SameSite=Strict`。HTTPS 还设置 `Secure`。交换成功后签发的 cookie 有效期为 `cookieMaxAgeDays` 天，默认 30 天。[设备退出登录](../../../../packages/host/authentication-token/README.zh.md#browser-logouts)会撤销关联的浏览器凭据，关闭各标签页中的对应连接。`browserLogout` 默认为 `revoke`，可设为 `none`。

浏览器按 hostname 而非 port 划分 cookie，因此每个已登录 port 都会把自己的 cookie 加到发往该 hostname 的每个请求中；请求头超过 16,384 字节后，Node.js 会在任何 handler 运行前返回 431。成功的根路径交换因此让请求携带的其他 authority 的生成格式 cookie 过期，只保留声明的签发时间最新的 16 个。签发时间在不验证签名的情况下读取，因为其他 Harness home 使用不同的密钥签名；该声明只用于排列过期顺序，绝不用于认证。`/connect` 交换不让任何 cookie 过期。

HMAC 密钥是 `ctx.credentials` 中位于 `client-connection/browser-session` 的版本化 `grant` 记录；本地提供方将其存入 `$DSH_HOME/.credentials.yaml`。Token 插件在激活期间加载或创建该记录，并保留密钥以同步校验请求。持久记录发生变化后，当前 Token 插件继续使用已加载的密钥；下一次激活会加载替换记录或创建缺失记录，因此删除记录并重启进程会撤销全部既有 cookie。无效 owner payload 会明确失败，而不是被覆盖。启动令牌本身绝不持久化并在每次进程启动时变化；未过期 cookie 则能在相同 authority 上跨重启继续有效。

页内 Web Worker preview 不暴露网络 socket。其由页面持有的 `postMessage` tunnel 先进入真实 route，收到 401 或 403 后再经 worker 本地 fetch handler 重试。这样既保留 Connection interceptor，又把认证绕过限制在创建 Host worker 的页面内。

随附 CLI 接受本机具体绑定地址，但拒绝 `--host 0.0.0.0` 等通配地址。认证不会配置 TLS、转发 header 解释或代理。

## 验证

单元覆盖 Token 插件重载时保留进程令牌、每次激活只加载一次密钥、无需读取凭据提供方的同步校验、cookie 属性、HMAC 与 payload 校验、authority 与有效期校验、记录删除在下一次激活时生效、无效持久记录、用有效 cookie 清理过时令牌 URL，以及让签发时间最新的 16 个之外的其他 authority cookie 过期。Token Loader 测试向真实 listener 发送携带 17 个其他 port cookie 的登录请求，并收到一条过期指令。Host 传输套件固定通用 RPC、Typert Remote HTTP、精确 Fetch 路由和 WebSocket upgrade 路径上一致的 401/403 行为。frontend 真实组合测试经 Loader 启动 credentials、Connection、Token 插件、webserver 与静态服务，证明读取 index 前完成令牌交换，同时静态资产仍公开。打包 worker 测试证明 cookie 编码可移植，并覆盖认证与信任拒绝后的 worker 本地重试。真实 CLI 测试在临时 `DSH_HOME` 上用同一端口两次启动 `dsh web`，证明伪造 `Host: localhost` 仍未认证，以交换所得 cookie 调用 `settings/describe`，观测新的进程令牌，并在重启后复用旧 cookie。

## 曾考虑的替代方案

**从 TCP 对端地址判定特权调用者。** 直接对端地址仍可能只识别本地转发进程，而非浏览器用户；它会在 API 的命令执行能力旁保留第二套 authority 模型，并要求代理策略回答原始调用者是谁。一个应用凭据才是每项操作都能执行的身份。

**保留按方法的特权列表，并把存储凭据限制在已配置目标。** 列表可能漏掉新 endpoint，也不能约束已经控制工具型 Session 的调用者。`discoverModels` 目标规则不构成安全边界，因为同一已认证主体可以更新 settings 并运行命令。统一认证覆盖授予进程控制权的操作。

**直接将启动令牌用作 API 的 bearer 凭据。** 若每次调用都直接接受启动令牌，就要额外处理这种凭据的撤销。根路径交换签发浏览器 cookie。`/connect` 将同一进程令牌换成独立的 API 凭据。

**每次重启都轮换签名密钥。** 这会阻止既有浏览器在普通 DSH 重启后重连。只持久化签名密钥既保留该工作流，又由进程令牌轮换把启动 URL 限定在一个进程生命周期。

**靠清除站点数据退出登录。** 清除浏览器数据只能移除本地 cookie，其他地方的副本仍然有效。设备退出登录会在 Host 记录撤销状态。[监听器 TLS](../../../../packages/host/webserver/README.zh.md) 和代理信任与令牌校验分别处理。

**用单一共享 cookie 名称、更短的有效期或更大的请求头上限来限制 cookie 增长。** 单一名称会让某个 port 的登录替换另一个 port 的 cookie，两个 port 无法同时保持登录。更短的有效期无法限制一天内新增的 port 数量。提高本 listener 的上限后，这些 cookie 仍会发给该 hostname 上的其他服务，在不限制每个 host cookie 数量的浏览器中也会继续增长。在登录时让最早的其他 cookie 过期，可以保留名称、有效期和同时登录的 port。

## 后果

有效且未撤销的浏览器凭据用于认证对应的 Peer。[远程访问策略](2026-10-12-peer-principal-and-remote-access.zh.md)决定该 Peer 可执行哪些操作。仅通过 Host 检查不会获得权限。

持久密钥使 cookie 跨重启生效，也让被盗 cookie 最多保有配置的绝对有效期。删除记录并重启进程是全局撤销机制；当前 Token 验证器在每个请求上使用已加载的密钥。如果 HTTP listener 的 authority 经未加密网络可达，cookie 就可能以明文传输。启动 URL 含进程凭据，必须视为敏感输出；运行时诊断不会重复它。

同一浏览器在同一 hostname 下最多保持 17 个 authority 的登录：最近一次登录的 authority，以及签发时间最新的另外 16 个。登录时按签发时间而非最近使用排列其他 authority，因此每天都在使用的 authority，在另外 17 个 authority 于其后登录时会失去 cookie，需要重新打开其启动 URL。

[浏览器信任决策](2026-07-28-api-browser-trust-boundary.zh.md)仍负责媒体类型、Host、Origin、Fetch Metadata 和已配置 authority 的校验。认证只取代其中推迟识别调用方身份的决定。

[Web 监听器](../../../../packages/host/webserver/README.zh.md)决定连接是否使用 TLS。仅凭公开 URL 无法判断监听器是否提供 HTTPS。
