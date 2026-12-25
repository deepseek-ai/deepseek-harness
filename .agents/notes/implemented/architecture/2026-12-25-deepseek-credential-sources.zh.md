# Agent Note: DeepSeek credential sources - providers register with request authentication, and the account service keeps only sign-in

Status: implemented

[English](2026-12-25-deepseek-credential-sources.md) | 中文

## 问题

Host 插件取得账号凭据有三种方式。模型 API 的消费方向 `ctx.deepseekAuth.authorize()` 要请求头，自己发请求。发往 Harness 或 Platform origin 的请求由账号服务替调用方发出，所以账号服务为每个功能各有一个方法：通知三个，聊天记录导出一个，连同它们的路径、业务码和数据校验。内嵌的 Platform 页面直接读取原始 token。之后每增加一个 Harness API（计划中有十多个），账号服务就要再加一个方法。读取授权、发请求、检查登录是否变化、移除被拒绝的授权，这一串步骤在该服务里写了五遍。每个 DeepSeek 消费方都依赖的鉴权服务在代码里写着一个提供方的名字：它读取 `ctx.deepseekAccount`。两个语音 Provider 通过监听账号服务的挂载来刷新就绪状态。

## 决策

凭据提供方向鉴权服务注册。`ctx.deepseekAuth.registerSource(source)` 接收来源提供的凭据种类 `kind`、它按名字服务的部署及其 origin `deployments`，以及为一个 endpoint 释放凭据的 `resolve(release)`。每个种类只注册一个来源，第二个会抛出 `DUPLICATE_SOURCE`。API 密钥的来源留在服务内部，因为密钥需要连接里的引用、所有者和请求头名字，别的来源没有这些。每次注册和注销之后发出 `deepseek-auth/sources-changed`，语音 Provider 据此刷新。`@deepseek-ai/dsh-deepseek-auth` 不依赖任何提供方。`@deepseek-ai/dsh-deepseek-account` 把它作为可选 peer 依赖，并在该服务挂载后注册账号来源；没有它，登录、资料和余额照常工作。这把 [DeepSeek 请求鉴权](2026-11-10-deepseek-request-authentication.zh.md)所记录的两个包之间的依赖方向反了过来；那份记录里的计费顺序、连接和路由规则仍然成立。

目的地可以指名一个部署。`{ deployment: 'harness', path }` 把请求绑定到已注册来源为这个名字声明的 origin；没有来源服务它的种类不是候选。`DeepSeekAuthDeployment` 放在鉴权包里，账号包和消费方都从那里导入；origin 和是否释放由来源决定。请求可以带 `client`，即发起请求的界面的身份，服务把它交给来源。来源同时收到部署名和 endpoint，所以它不靠 origin 推断请求属于哪一类。

账号来源服务两个目的地，其余一律拒绝。对模型 API，它沿用前一份记录里的推理 origin 规则，并发送 Host 自己的客户端身份。对 `harness` 部署，它要求授权由所配置的 Platform 签发，并发送部署请求头、由 `client` 得出的客户端身份和 token。Harness 凭据的 `revoked` 信号在存储的授权被移除或替换时中止，因为这些请求服务于界面，界面不能显示另一个账号的应答。模型 API 凭据的信号只在登出时中止，所以再次登录不会结束进行中的模型请求。

账号服务保留登录、登出、存储的授权、资料、余额、内嵌页面的 Platform 会话、设备身份和运行任务报告。它自己发往 Platform origin 的请求不经过鉴权服务：登录时还没有 token，登出时 token 已被移除，读取资料和余额时它自己就是来源。Platform origin 不是有名字的部署，因为账号包之外没有包向它发请求。内嵌的 Platform 页面仍是唯一拿到原始 token 的消费方，因为页面自己发请求。

调用 Harness API 的功能放在自己的包里，自己发请求。该包用 `accepts: ['account']` 和部署名调用 `authorize()`，用释放的 endpoint 和请求头在 `revoked` 信号下发请求，再用 `parseAccountApiResponse` 解析响应；这个函数由账号包从 `api-response` 入口导出。它读取 Harness 和 Platform API 共用的外壳 `{ code, data: { biz_code, biz_data } }`，把正文限制在 64 KiB 以内，返回登录被拒绝（HTTP 401 或代码 40003），或者业务码和业务数据。消费方在被拒绝后调用 `reject()`，并自己解释业务码。聊天记录导出的请求在 `@deepseek-ai/dsh-deepseek-chat-import` 里。通知的请求在 `@deepseek-ai/dsh-deepseek-account-notifications` 里，这是一个 Host 包，向浏览器提供 Remote 命名空间 `accountNotifications`。

## 考虑过的替代方案

**把 Harness 请求留在账号服务里。**每个功能都要给负责登录的包增加一个公开方法、它的路径和业务码，每个功能包也要为一个请求依赖整个账号服务。

**鉴权服务按名字读取每个提供方。**这样每个 DeepSeek 消费方共用的服务要导入它的提供方，需要就绪状态的消费方要监听提供方的服务名。注册让服务里不出现提供方的名字，也让就绪状态只需要一个事件。

**导出一个既发请求又读应答的函数。**一次调用就能覆盖请求、外壳、拒绝和 `revoked` 信号，消费方不必重复这些代码。但这个函数会接管属于其他包的请求的方法、正文、截止时间和取消，它的名字说的是解析，实际却在发请求。导出的函数只做解析；每个消费方各有一个私有函数负责发送。

**把外壳解析函数放在鉴权包，或者单独一个包。**鉴权服务只释放请求头，不认识任何响应格式。单独一个包只装得下一个函数，而这两个 origin 的协议已经由账号包为登录、资料和余额所掌握。

**所有目的地共用一条 `revoked` 规则。**在所有目的地都因替换而中止，会让用户在已登录时再次登录的那一刻，以登录失败结束本轮的模型请求；那个请求本可以用它开始时的 token 跑完。这条规则只用于 Harness 部署，那里的请求为界面提供数据。

**按 endpoint 的 origin 选择 Harness 凭据。**开发用的替身可以在同一个 origin 上同时提供模型 API 和 Harness API，这时 origin 说明不了该用哪组请求头和哪条 `revoked` 规则。来源会被告知部署名，位于 Harness origin 下的绝对目的地按模型 API 的规则检查。

**把 `platform` 加进部署名单。**发往该 origin 的请求只有登录、资料和余额，都由账号服务自己发。等账号包之外有包需要这个 origin 时，名单再加这个名字。

**把资料和余额与通知一起迁出。**资料回答的是谁在登录：换码时服务端直接返回它，内嵌页面和远程配置读取它缓存的身份。余额只有设置页一个消费方，和资料显示在一起。

**通过 `registerSource` 注册 API 密钥。**密钥按连接里的引用读取，并渲染进请求指名的请求头里，这些信息 `resolve(release)` 并不携带。为一个就在同一个文件里的提供方扩宽来源接口，只会增加仅内置来源才读取的参数。

**从浏览器包的 Host 入口提供通知。**那个入口只声明浏览器读取的轮询间隔。带账号凭据的请求留在账号组的一个 Host 专用包里。

## 后果

新的 Harness API 不需要改动鉴权包和账号包：它所在的包按部署名鉴权、发请求、解析响应。每个消费方自己写发送、检查 `revoked` 和调用 `reject()` 的代码；聊天记录导入和通知服务各有一个这样的函数。

Host 插件不再有 `DeepSeekAccount.resolveRequestCredential()`、`openChatHistoryExport()` 和三个通知方法，浏览器读取通知时调用 `accountNotifications` 而不是 `account`；[升级指南](../../../../docs/upgrade-guide/v0.4.0-alpha.2/deepseek-credential-sources/guide.zh.md)列出了替代写法。哪些代码能拿到凭据没有变化：每个 Host 插件都能调用 `authorize()`，浏览器和模型不能。

账号来源在鉴权服务进入账号服务的作用域时注册，这发生在账号服务的构造函数返回之后。显示可用状态的消费方在 `deepseek-auth/sources-changed` 时刷新；按请求鉴权的消费方在请求时读取来源。

Harness 请求的截止时间属于发出它的包：通知服务的 `requestTimeoutMs` 和聊天记录导入的 `exportRequestTimeoutMs`。账号服务的 `requestTimeoutMs` 只限制它自己的请求。只有当 Harness API 本身是回环 HTTP 时，聊天记录导入才下载回环 HTTP 的链接，而账号服务只在 `allowLoopbackHttp` 下接受这样的 origin。

显示账号通知的组合要在浏览器包旁边挂载通知服务；`web-app` Bundle 带有这两行。没有 Host 这一行时，浏览器包会一直等待这个命名空间，不显示任何卡片。
