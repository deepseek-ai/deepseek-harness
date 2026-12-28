# Agent Note: DeepSeek account credential source - the account service registers its sign-in for the model API and authorizes Harness API requests itself

Status: implemented

[English](2026-12-25-deepseek-credential-sources.md) | 中文

## 问题

Host 插件取得账号凭据有三种方式。模型 API 的消费方向 `ctx.deepseekAuth.authorize()` 要请求头，自己发请求。发往 Harness 或 Platform origin 的请求由账号服务替调用方发出，所以账号服务为每个功能各有一个方法：通知三个，聊天记录导出一个，连同它们的路径、业务码和数据校验。内嵌的 Platform 页面直接读取原始 token。读取授权、发请求、检查登录是否变化、移除被拒绝的授权，这一串步骤在该服务里写了五遍。每个 DeepSeek 消费方都依赖的鉴权服务在代码里写着一个提供方的名字：它读取 `ctx.deepseekAccount`。两个语音 Provider 通过监听账号服务的挂载来刷新就绪状态。

## 决策

账号服务把账号登录注册为鉴权服务的凭据来源。`ctx.deepseekAuth.registerSource(source)` 接收来源提供的凭据种类 `kind`，以及为一个 endpoint 释放凭据的 `resolve(endpoint)`。每个种类只注册一个来源，第二个会抛出 `DUPLICATE_SOURCE`。API 密钥的来源留在服务内部，因为密钥需要连接里的引用、所有者和请求头名字，注册进来的来源没有这些。每次注册和注销之后发出 `deepseek-auth/sources-changed`，语音 Provider 据此刷新。`@deepseek-ai/dsh-deepseek-auth` 不依赖账号包。`@deepseek-ai/dsh-deepseek-account` 把它作为可选 peer 依赖，并在该服务挂载后注册账号来源；没有它，登录、资料和余额照常工作。这把 [DeepSeek 请求鉴权](2026-11-10-deepseek-request-authentication.zh.md)所记录的两个包之间的依赖方向反了过来；那份记录里的计费顺序、连接和路由规则仍然成立。

鉴权服务面向模型 API：那里的请求可以带 API 密钥，也可以带账号登录，由计费顺序决定用哪一种。发往 Harness API 的请求不经过它：这类 API 只由账号登录鉴权，没有种类可选，也不涉及计费。这类请求由账号服务授权。仅供 Host 使用的 `ctx.deepseekAccount.authorize(domain, path, client)` 返回 endpoint、请求头、`reject()` 和 `revoked` 信号，未登录时返回 `undefined`。`AccountBizApiDomain` 是账号包里的一个封闭类型，只有 `harness` 一个成员；服务把成员映射到它配置的 origin `harnessOrigin`，调用方把成员写成字符串字面量传入，由类型检查。账号服务不发这类请求，也不读应答：请求的方法、正文、截止时间和响应处理都属于调用该 API 的包。

两种释放在检查内容和撤回时机上不同。对模型 API，来源沿用前一份记录里的推理 origin 规则，并发送 Host 自己的客户端身份；它的 `revoked` 信号只在登出时中止，所以再次登录不会结束进行中的模型请求。对 Harness 请求，`authorize()` 要求授权由所配置的 Platform 签发，路径离开该域的 origin 时失败，并发送部署请求头、由 `client` 得出的客户端身份和 token；它的 `revoked` 信号在存储的授权被移除或替换时中止，因为这些请求服务于界面，界面不能显示另一个账号的应答。

账号服务保留登录、登出、存储的授权、资料、余额、内嵌页面的 Platform 会话、设备身份和运行任务报告。它自己发往 Platform origin 的请求没有授权这一步：登录时还没有 token，登出时 token 已被移除，资料和余额在同一个服务里读取授权。内嵌的 Platform 页面仍是唯一拿到原始 token 的消费方，因为页面自己发请求。

通知和聊天记录导出放在各自的包里，由这些包自己发请求。每个包调用 `authorize('harness', path, client)`，用释放的 endpoint 和请求头在 `revoked` 信号下发请求，再用仅供 Host 使用的 `ctx.deepseekAccount.parseApiResponse()` 解析响应。这个方法读取外壳 `{ code, data: { biz_code, biz_data } }`，Platform 账号 API 和这两个 Harness 功能都用这种外壳应答；它把正文限制在 64 KiB 以内，返回登录被拒绝（HTTP 401 或代码 40003），或者业务码和业务数据。它是给使用这种外壳的 API 准备的便利方法：`authorize()` 不依赖它，应答是其他格式的 API 由调用方自己读取响应。调用方在被拒绝后调用 `reject()`，并自己解释业务码。聊天记录导出的请求在 `@deepseek-ai/dsh-deepseek-chat-import` 里。通知的请求在 `@deepseek-ai/dsh-deepseek-account-notifications` 里，这是一个 Host 包，向浏览器提供 Remote 命名空间 `accountNotifications`。

## 考虑过的替代方案

**把通知和导出的请求留在账号服务里。**这样负责登录的包要带着另外两个功能的公开方法、路径和业务码，这两个功能也要为各自的请求依赖整个账号服务。

**鉴权服务按名字读取账号服务。**这样模型路由、Web 提供方和语音 Provider 共用的服务要导入账号包，显示就绪状态的消费方要监听账号服务的服务名。注册让服务里不出现这个名字，也让就绪状态只需要一个事件。

**让 Harness 请求也经过鉴权服务。**增加目的地写法 `{ deployment: 'harness', path }` 和请求字段 `client`，两个包就能像模型 API 的消费方一样调用 `ctx.deepseekAuth.authorize()`。但鉴权服务只是把每个请求转给账号来源、再把应答转回来，什么也不选择，因为 Harness API 不接受 API 密钥，也没有计费顺序。它的请求类型和来源类型里还要带上只有账号来源才读取的部署名和界面身份。origin、请求头和授权都在账号服务手里，所以调用方直接向它索取。

**由账号服务的方法或导出的函数发请求并返回业务数据。**一次调用就能覆盖请求、外壳、拒绝和 `revoked` 信号。但它会接管属于其他包的请求的方法、正文、截止时间和取消，还会把一种响应格式固定给所有域。`authorize()` 只释放授权；外壳解析是另一个方法，API 用这种外壳应答的调用方才使用它。

**用一个包入口导出外壳解析函数。**这两个包就要在运行时导入账号包里的函数，依赖策略只把这种导入作为登记在案的例外放行，而两者手里本来就有为请求授权的账号服务。多个插件都要调用的能力做成注入服务的方法，这两个包只导入类型。

**把外壳解析函数放在鉴权包，或者单独一个包。**鉴权服务只释放请求头，不认识任何响应格式。单独一个包只装得下一个函数，而这两个 origin 的协议已经由账号包为登录、资料和余额所掌握。

**为域名导出一个常量。**跨包共享一个值，就要在运行时导入账号包，而这个名字在每个调用处已经由 `AccountBizApiDomain` 检查：写成别的字符串编译不过。

**把域作为 origin 参数传入，或作为配置里的名字。**调用方传 origin 的话，可以把 token 指向任意主机。在设置里按名字查找的话，部署可以为 token 增加一个没有任何代码读取的目的地。封闭类型把域列在代码里，每个域对应一个经过校验的 origin 设置。

**两种释放共用一条 `revoked` 规则。**在所有地方都因替换而中止，会让用户在已登录时再次登录的那一刻，以登录失败结束本轮的模型请求；那个请求本可以用它开始时的 token 跑完。这条规则只用于 Harness 授权，那里的请求为界面提供数据。

**把 `platform` 加进域的名单。**发往该 origin 的请求只有登录、资料和余额，都由账号服务自己发，所以不会有调用方索取这个域。

**把资料和余额与通知一起迁出。**资料回答的是谁在登录：换码时服务端直接返回它，内嵌页面和远程配置读取它缓存的身份。余额只有设置页一个消费方，和资料显示在一起。

**通过 `registerSource` 注册 API 密钥。**密钥按连接里的引用读取，并渲染进请求指名的请求头里，这些信息 `resolve(endpoint)` 并不携带。为一个就在同一个文件里的提供方扩宽来源接口，只会增加仅内置来源才读取的参数。

**从浏览器包的 Host 入口提供通知。**那个入口只声明浏览器读取的轮询间隔。带账号凭据的请求留在账号组的一个 Host 专用包里。

## 后果

聊天记录导入和通知服务向账号服务索取授权，自己发请求、解析响应；两者各有一个函数负责发送、检查 `revoked` 和调用 `reject()`。两者都不依赖鉴权服务，从账号包也只导入类型。账号服务里不再有这两个功能的路径、业务码和数据校验，鉴权服务里也没有 Harness 的 origin、部署名和界面身份。

Host 插件不再有 `DeepSeekAccount.resolveRequestCredential()`、`openChatHistoryExport()` 和三个通知方法，浏览器读取通知时调用 `accountNotifications` 而不是 `account`；[升级指南](../../../../docs/upgrade-guide/v0.4.1-alpha.1/deepseek-credential-sources/guide.zh.md)列出了替代写法。哪些代码能拿到凭据没有变化：每个 Host 插件都能调用这两个 `authorize()`，它们都不是 Remote 方法，浏览器和模型不能调用。

账号来源在鉴权服务进入账号服务的作用域时注册，这发生在账号服务的构造函数返回之后。显示可用状态的消费方在 `deepseek-auth/sources-changed` 时刷新；按请求鉴权的消费方在请求时读取来源。`ctx.deepseekAccount.authorize()` 不依赖这次注册。

Harness 请求的截止时间属于发出它的包：通知服务的 `requestTimeoutMs` 和聊天记录导入的 `exportRequestTimeoutMs`。账号服务的 `requestTimeoutMs` 只限制它自己的请求。只有当 Harness API 本身是回环 HTTP 时，聊天记录导入才下载回环 HTTP 的链接，而账号服务只在 `allowLoopbackHttp` 下接受这样的 origin。

显示账号通知的组合要在浏览器包旁边挂载通知服务；`web-app` Bundle 带有这两行。通知服务要求账号服务。没有 Host 这一行时，浏览器包会一直等待这个命名空间，不显示任何卡片。
