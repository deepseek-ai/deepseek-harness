---
description: "通过独立的 Liveshare 服务端分享 DSH 会话，提供已验证的所有者登录、查看者控制和受限执行。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-liveshare

[English](README.md) | 中文

## 概述

通过常规 DSH 浏览器界面向同事分享会话。所有者选择查看或受限写入，并单独决定是否允许分叉会话；所有者主机执行这些选择。附件上传属于分享本身：查看者可见的会话都可以接收文件。这个可选组合包增加所有者登录、分享控件、出站网关，以及所有者自身 Web 页面中的查看页界面。默认 Web profile 不包含它。单独部署的 Liveshare 服务端验证查看者并传输请求；其 OAuth、数据库、路由和部署实现不属于本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### Profile 与构建要求

manifest（元数据清单）声明可安装的 `dsh.bundle` 层和浏览器端入口。该组合包在被 profile 启用前保持隐藏，见[默认可见性与启用](#default-visibility-and-enabling)；受支持的应用仍通过 `dsh --profile` 启动。

Owner、查看页和 Liveshare 服务端必须使用匹配的协议版本。构建包含 Owner 网关进程；查看页没有单独的构建。包版本、导出和发布内容由 [package.json](package.json) 声明。

<a id="default-visibility-and-enabling"></a>

### 默认可见性与启用

dsh 安装会把本包作为运行时依赖一起安装，但没有任何随发行版交付的 profile 选中它的组合包，因此它的插件一条都不会运行，插件管理器既不会在**内置插件配置**里列出它，也不会在**实验性插件**（含**更多**页）里列出。组合包 ID 仍可按 ID 打开，因此按 ID 打开组合包的页面仍能到达它的详情。

要启用它，把它的一条条目插入当前 profile 的 patch 文件 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`。该文件是一个 YAML 序列的 Loader patch；这一条就是组合包自己的 [patch](cordis.patch.yml) 插入的条目，其中允许使用 `!!js` 表达式：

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

把每个 `<...>` 占位符换成部署自己的值：身份 provider、tenant 与 subject 是该部署的 Liveshare 服务端配置使用的值，示例中的都是占位符而非真实身份。环境层同样可用：在 `$DSH_HOME/.env` 里设置 `LIVESHARE_*`，并保留组合包自己的 `!!js process.env.…` 表达式。Liveshare 服务端地址不属于这里的配置：首次使用时由所有者在分享弹窗里填写，见下文的所有者配置。

profile 也可以改为选中组合包：在 `$DSH_HOME/profiles/<profile>/package.json` 的 `dsh.profile.bundles` 里加入 `"@deepseek-ai/dsh-experimental-liveshare"`；卡片可见后，卡片上的开关执行的就是这次写入。

两条路线都只在重新组合时生效。profile 的 HMR 行开启时，改动在 profile 被重新读取后应用；没有 HMR 时，等下一次 `dsh` 启动才应用。只要组合包声明的行有一条在运行，它的卡片就会出现在**实验性插件**下，也出现在**更多**页。删除这些条目、把它们置为 disabled，或把组合包从 `dsh.profile.bundles` 移除，都会停止这些行，卡片也随之从两个列表消失。

### 所有者配置

| 变量 | 默认值 | 含义 |
|---|---|---|
| `LIVESHARE_OWNER_PROVIDER_ID` / `LIVESHARE_OWNER_TENANT_ID` / `LIVESHARE_OWNER_SUBJECT_ID` | 未设置 | 用于旧主体匹配的所有者身份；不替代 Liveshare 服务端签发的凭据 |
| `LIVESHARE_OWNER_DISPLAY_NAME` | 未设置 | 配置身份的显示标签 |
| `LIVESHARE_ALLOWED_SUBJECTS` | 空 | 分享访问规则之外的部署级主体允许列表 |
| `LIVESHARE_OWNER_STATE_FILE` | `$DSH_HOME/liveshare/owner-shares.json` | 保存分享元数据、已保存的 Liveshare 服务端地址、实例身份和管理 token |
| `LIVESHARE_OWNER_CREDENTIAL_FILE` | 状态文件旁的 `owner-credential.json` | 保存绑定至签发它的 Liveshare 服务端的凭据 |

Liveshare 服务端地址在首次使用时设置：在分享弹窗的地址输入框里填写并保存。保存的地址持久化在 owner state 文件中，之后创建的分享都发布到该地址；已经等待注册的发布在注册信息、持久记录和返回链接中保留起始服务端地址，已有分享保留记录中的 Liveshare 服务端地址。经分享管理 Remote 清除保存的地址后，这个宿主就没有地址可用——此时创建分享会明确要求先保存地址，而不是回退到某个部署默认值。读者看到的分享者名称来自 Relay 验证凭据上的显示名，本地配置不能覆盖它；凭据只带主体时显示主体标签。提供方应用密钥属于 Liveshare 服务端，不属于这里的配置。

### 登录与管理分享

在分享对话框中发起登录，并保持对话框打开。如果浏览器没有自动打开，复制对话框中的登录链接，在任意浏览器中打开。到 Relay 确认授权后，回到原对话框查看已验证的所有者身份。保存不同的 Relay 地址会取消正在等待的登录。切换 Relay 或链接过期后，请重新发起登录，使用新链接。

Web 和桌面端的对话框都向 Host 轮询登录状态。Host 直接从 Relay 取回一次性授权码，用自己的 PKCE 校验值兑换凭据，并为该 Relay 保存凭据。对话框既不接收授权码，也不接收凭据。不支持轮询的 Relay 无法完成这种登录，不会回退到弹窗消息或重定向。授权码重放或事务绑定不匹配时，Host 拒绝登录。兑换过程中更改 Relay，即使切走后又切回，也不会保存凭据。保存后，探测和分享认领沿用本次操作的 Relay 和凭据。只有身份已验证才能发布。

分享管理本身走 `liveshareShares` Typert Remote：分享列表、创建、停止、档位与分叉开关变更、端点选择、Liveshare 服务端状态、所有者身份、Liveshare 服务端保存的审计以及两项服务端检查都是挂载命名空间上的方法。`create` 接受可选的 `shareIdPrefix`，长度为 1-32，字符取自 `A-Za-z0-9_-`；Host 在其后追加原有随机后缀，并在生成的 ID 冲突时重新生成。`liveshareShares.addSessions` 可以向已有分享增加更多源会话，这些源会话沿用该分享的 ACL、档位、有效期、fork 开关与暴露的插件端点；所有源会话必须属于同一个工作区，Host 会拒绝无法放进该工作区的源。`liveshareShares.setPrimarySession` 把已有源会话调到第一位，并重新注册同一条分享，使新打开的 viewer 页面指向它。`liveshareShares.removeSessions` 移除源会话：关闭该分享当前的 viewer 调用与查看流，停止被移除源会话上由 viewer 发起的轮次并重算它们的源访问权限；Share ID、链接、token、ACL、权限与有效期均保持不变。移除最后一个源会话会被拒绝，移除 primary 会提升下一个源会话。分享对话框暂不提供这些入口，调用方直接使用 Remote。分享对话框仅在发起登录、查询状态或取消登录时调用同源 HTTP 路由。

Workspace 永久删除以已删除的会话派发 `workspace/session-deleted`；收到时，Host 针对这些会话停止源会话全部被删的分享（同时撤销它的 fork），并从仍有其他源会话的分享中移除被删的源。它还从 `forks.json` 删除被删子会话的 fork 记录和已服务的 fork 操作。这些步骤走同样的 owner 操作，因此不持有 owner 状态的 Host 会拒绝，删除只把失败记入日志。

所有者通过组织链接接纳查看者；部署的 `LIVESHARE_ALLOWED_SUBJECTS` 作用于每份分享，把组织链接分享的准入收窄到它列出的主体。已存储的 `selected` 或 `approval` 分享保留原有 ACL 与访问摘要，弹窗不再创建这类分享；`liveshareShares.create` 的 `accessMode` 与 `allowedSubjectIds` 只保留给这些记录与直接 Remote 调用方。管理分享页面列出保存的链接、档位、可用状态及 Liveshare 服务端的审计响应，并可修改分享档位、开关「允许分叉会话」以及停止分享。对于尚未过期的离线分享，选择「立即重连」即可重试原链接，不改变谁可以访问。失败操作显示错误；界面重新读取 Owner 响应，不把点击本身当作成功。分享弹窗也能修改已有分享：档位、分叉开关与插件端点在弹窗里选择，由滚动区之外的一次保存一并提交，并在保存后回读 Owner 的记录；未保存的选择会明确标出，关闭前先提示它们会被丢弃。

### 会话档位

<a id="session-tiers"></a>

| 档位 | 查看者操作 | 执行限制 |
|---|---|---|
| `view` | 向源会话发送提示词，并停止其正在运行的轮次 | 挂在会话上的只读沙箱，只约束分享查看者发起的轮次：该轮次只能使用读取与检索面（`read`、`read_image`、`glob`、`grep`、`present`）、无本地文件副作用的工具（`todo_write`、`skill`、`web_search`、`web_fetch`），以及 PTC 传输工具 `run_code`；每次调用声明的每个路径都按获授工作区检查 |
| 两档均可 | 管理源会话的目标：创建、编辑、暂停、恢复、完成或清除 | 档位之外没有额外限制：目标是会话数据，不是工作区内容 |
| `write` | 还可修改该工作区内的文件 | 有上限的可写沙箱：读取与检索面加上有界 `edit` 与 `write`，同样作用于查看者发起的轮次 |

两档都会驱动共享会话，区别在于能否写入。沙箱挂在会话上，只要该会话还有分享活跃就会安装，但它只约束分享查看者发起的轮次：所有者自己发起的轮次保留会话原生工具，包括 `bash` 与不受限的文件工具；所有者在查看者轮次中追加的输入仍留在该受限轮次内。该判定只存在于 Host 内存、按轮次重算，不写入会话日志；所有分享停止或全部过期后执行层被释放，会话恢复自己的工具。分叉会话不是一个档位：分享自带独立开关，与档位无关；被允许的查看者可从已完成的源前缀分叉出会话，分叉会话运行在只读上限下；分享处于 `write` 档时改为受约束的写上限。与档位无关，读者还可以列出并跟随该会话的后台任务、管理其目标、列出 `@` 会话候选、用自己的录音调用宿主的语音识别、回答会话中待处理的问题，并上报自己的产品分析事件。设置、凭据、提供方配置与后台任务的停止控件仍仅限所有者：`job/kill` 不会授予读者。

携带多个源会话的分享仍以第一个源会话作为 Relay 注册与页面目标。新增的源会话由 `share-viewer` 策略绑定，读者的会话列表因此会提供它们；页面刷新后仍打开第一个源会话。停止该分享会结束全部源会话，并撤销它们授权过的 fork。

**共享出去的 PTC 程序并不受分享沙箱约束。** 两档都准入 `run_code`，因为查看者可能需要用程序调用工具；但程序运行在所有者自己的常驻文件策略下，而不是分享档位下：它可以读写共享工作区之外的文件，档位不会收窄它。查看者发起的嵌套 `tools.*` 调用仍走与其它调用相同的守卫与路径检查，因此 `bash` 仍被拒绝、文件工具仍限制在获授范围内。在 PTC 可以被收窄到分享范围之前，只分享给可信任的人。

附件上传既不是档位，也不属于分叉开关：它跟随可见性。无论分享处于哪个档位、是否允许分叉，已准入的查看者都可以向共享会话以及自己通过本分享分叉出的会话上传附件。所有者没有单独的附件开关。查看页不能调用仅所有者可用的原始上传路由：查看页载体的上传钩子（`__DSH_FILE_UPLOAD__`）经 Relay 读通道的 `liveshareViewer/uploadOpen` 打开上传，按连续字节偏移通过 `liveshareViewer/uploadChunk` 发送有序 base64 分块，通过 `liveshareViewer/uploadComplete` 完成，并可通过 `liveshareViewer/uploadAbort` 丢弃；Owner 的读取处理器对读者可见的会话把这些分块组装后交给与原始路由相同的上传服务，指向其他会话的调用会被拒绝。

对话中的本地图片同样跟随可见性。assistant 消息用 Markdown 图片语法展示所有者机器上的文件时（如 `![chart](/tmp/chart.png)`），查看页也能显示：页面经 `liveshareViewer/image` 调用读取字节，由所有者的读取处理程序自行应答，不经过 Gateway。只有当读者可见的会话（共享源会话或读者自己的分叉）中有 assistant 消息把该路径显示为图片（按 Chat 渲染器的 Markdown 语法判定，代码片段或转义的图片语法不算）、文件开头字节是 PNG、JPEG、GIF、WebP 或 AVIF、且不超过所有者的附件图片字节上限时，所有者才会返回该文件。相对路径与页面一致，按该会话当前的工作目录解析。其他路径一律拒绝，包括只在用户消息或普通链接里出现的路径。


可分享给 viewer 的方法是已安装插件注册的 Remote 方法，由 Host 的 Typert registry 在 [`shareable-catalog.ts`](src/host/shareable-catalog.ts) 动态枚举。DSH 核心服务命名空间被排除（[`EXCLUDED_SHARE_NAMESPACES`](src/host/shareable-catalog.ts) 列出这些命名空间），插件管理器报告为核心 profile bundle 组件的插件也被排除；其他用户安装的插件和 DSH 实验性插件保留。所有者可以一次性开放全部已安装插件，也可以按插件设为不可用、全部方法或部分方法。这里没有读写之分：只有当前目录与该 share 的策略同时点名某个方法、且资源对读者可见时，该方法才可被调用。插件管理器报告 bundle 列表之前目录为空，因此没有插件管理器的 Host 不向 viewer 开放任何插件方法。viewer 授权判断从内存读取目录，从不读取包文件。

Owner Gateway 按调用指明的 Session 与工作区判定每次调用，并拒绝目标缺失或无效的调用。查看页的会话列表和工作区成员裁剪为源会话及该查看者自己的分叉会话。所有者的已保存环境中，查看页的工作区流只携带下发给它的每个工作区的默认环境，包括其目录路径。除 `follow` 之外的全部 `workspace/*` 方法都仅限所有者，包括替换环境资源的 `updateEnvironment`，以及回答所有者机器上某个路径是不是现存目录的 `checkResources`。页面从读者的访问快照读取每个会话自己的答案，因此切换选择不会把前一会话的权限带过去。未知或无法读取的模式默认拒绝。Owner 为源会话与分叉会话调用重新检查准入；撤权会取消受影响的调用和流，分享准入收窄时只停止由查看者发起的正在运行轮次。页面区分认证、访问、过期、停止分享、所有者离线和传输失败，仅重试明确分类为可重试的失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制 — 点击展开</summary>

查看页就是 Owner 自己的 Web shell。Liveshare 服务端通过 `asset` 读取取得 Owner 渲染好的 index 文档，并把 [viewer-carrier.ts](../liveshare-protocol/src/viewer-carrier.ts) 生成的载体脚本放在文档最前面。Shell 资源、客户端插件 bundle，以及 index 相对文档基准引用的三个确切顶层文件（`manifest.webmanifest`、`favicon.svg`、`favicon-dark.svg`）都经同一读取取得，来自 Owner 的前端读取服务和客户端模块注册表，因此页面以 Owner 的版本运行 Owner 的全部插件。任何 asset 路径上的 source map 都被拒绝，且该判定是权威的：经 Liveshare 服务端转发的 `asset` 读取会原样到达这里，因此 Liveshare 服务端侧的同名规则只覆盖它自己的页面资源路由；被服务的文档还会去掉自己的 manifest 链接，否则浏览器会不带凭据地抓取它。载体安装 `__DSH_FILE_UPLOAD__`，其 `fetch` 通过 `liveshareViewer/uploadOpen` 打开输入框的一次上传，经 `liveshareViewer/uploadChunk` 发送有序 base64 分块，经 `liveshareViewer/uploadComplete` 完成，在取消时经 `liveshareViewer/uploadAbort` 丢弃，并把 Connection 调用和 Gateway 流转换为 `POST {base}/__share/rpc` 请求。它还把 Liveshare 服务端无法作答的只读页面源 Owner 路由（`/open-in-app/apps` 与 `/api/present.host`）也经该通道转发，而不是留给 Liveshare 服务端尾部。Liveshare 服务端在不透明请求体之外提供已认证主体。Owner 读取处理器把每位读者的调用和流以「每个分享、每位读者一个 Peer」分派进自己的 Connection 与 Gateway，该 Peer 的 `share-viewer` principal 携带分享与服务端断言的身份。Gateway 依据本包注册的 `share-viewer` 策略，经 [`dsh-api-remote-access`](../../api/remote-access/README.zh.md) 判定该 Peer 的调用以及转发给它的会话通知：受服务的读者持有共享会话、其自己的 fork 及包含它们的工作区上的读取角色，持有条件按分享档位与其自身 fork 开关判定的 fork 与写入角色，此外别无授权；附件上传与 `@` 会话候选随读取角色生效。读取处理器保留分享生命周期拒绝、Liveshare 服务端授权刷新、冷会话准备和 fork 编排，在准备或分派提示词与停止之前读取策略的写入规则，并在授权结束、分享停止或过期、或复检拒绝时释放读者的 Peer。读者索取页面或打开流时也会开始准备该分享的源会话，因此宿主重启时该会话的 agent 尚未存活也能补上驱动所需的层；无法被 confine 的分享会如实说明该状态，而不再声明只读。存在载体写入的 `__DSH_LIVESHARE_VIEWER__` 全局变量时，本包的浏览器端挂载查看页界面，否则挂载分享操作。读者收到的 index 把读者自己的访问快照赋给每个 index 设为所有者基线的同一全局变量，页面随后跟随读者的 `remoteAccess/follow` 快照；CSS 隐藏不构成授权。

Fork 请求绑定主体、分享、源会话、操作身份和已完成前缀。持久化预留记录与已记录的分叉会话使重试已记录的操作时重放同一分叉会话；owner 的 `SessionForkRequest` 自己生成分叉会话 id，因此在分叉会话已创建、但尚未记录时中断的请求会再次 fork。注册表变更为异步操作，仅在加锁的读取、修改与原子发布后完成；调用方必须等待预留、记录与撤销。冷态激活使用 Host 常规 Agent lookup，由串行 `agent/created` 在排队输入运行前安装限制，不使用 Remote `session/prepare` 端点。分叉会话作用域保留单个默认拒绝的 guard；重连替换其限制安装，释放旧安装不会移除继任。无论由 guard 还是受限替换工具判定，同一种拒绝只有一个标识：授权工作区外的路径为 `FsError` `FS_SANDBOX_DENIED`；fork 的限制或分享当前授权不允许的工具或写入为 `LiveshareForkDeniedError` `FORK_TOOL_NOT_PERMITTED`；guard 的其他拒绝使用 [fork-errors.ts](src/host/fork-errors.ts) 中其余的 `FORK_*` code；替换工具无法限制的参数以 `ToolArgsError` 失败。

读者的提示词以 `user-rpc` 消息进入会话，其 `source.principal` 指明该读者；pre-step 在每条进入消息到达模型前，按 Relay 的准入重新检查其查看者。执行按轮次受限：只要有分享处于活跃状态，已准入输入中带有 share-viewer principal 的轮次就运行 Host 挂载的读取与检索面（`read`、`read_image`、`glob`、`grep`、`present`）受限替代、保留无本地文件副作用工具（`todo_write`、`skill`、`web_search`、`web_fetch`）的原生定义、放行所选根注册表提供的 PTC 传输工具 `run_code`，以及（当某个分享允许写入时）有界 `edit` 与 `write`。其余所有工具对该轮次一律拒绝，且每次允许的调用声明的每个路径都会解析并按获授根目录检查。所有者自己发起的轮次保留会话原生工具，直到最后一个分享停止或过期。该轮次判定只存在于 Host 内存，按轮次重算，不写入会话日志。每次操作都会重新读取分享当前的 Relay 授权，并按获授根目录检查解析后的目标。读者的停止与提示词一样经 Gateway 分派：`share-viewer` 策略在分享档位确立且会话受沙箱限制时放行，随后由所有者自己的会话控制器停止该会话当前运行的轮次，包括所有者发起的轮次。读写保留正常写入观察策略。执行规则见 [LiveShare 子系统](../../../docs/subsystems/liveshare.zh.md)。

| 职责 | 源码 |
|---|---|
| 登录、凭据存储及网关生命周期 | [share-host.ts](src/host/share-host.ts) |
| 分享管理操作及其 `liveshareShares` Remote | [share-operations.ts](src/host/share-operations.ts), [share-remote.ts](src/host/share-remote.ts) |
| Fork 记录与运行时限制 | [fork-registry.ts](src/host/fork-registry.ts)、[fork-enforcement.ts](src/host/fork-enforcement.ts)、[shared-tools.ts](src/host/shared-tools.ts) |
| 永久删除会话时的清理 | [session-deletion.ts](src/host/session-deletion.ts) |
| 页面载体、查看页界面和页面资源读取 | [viewer-carrier.ts](../liveshare-protocol/src/viewer-carrier.ts)、[client/index.ts](src/client/index.ts)、[viewer-session-plugin.ts](src/client/viewer-session-plugin.ts)、[viewer-assets.ts](src/host/viewer-assets.ts) |
| 共享身份和帧定义 | [协议包](../liveshare-protocol/README.zh.md) |
| 注册与 socket 范围请求关联 | [registration-url.ts](src/owner-gateway/registration-url.ts)、[pending-rpc.ts](src/owner-gateway/pending-rpc.ts) |

注册声明线路版本与可选能力。声明的版本不匹配时返回 HTTP 426；不做版本转换。IPC 请求使用绑定原始 socket 和 worker generation 的唯一 token；响应与取消匹配 token、分享 ID 和 Liveshare 服务端 ID。可关联的不支持请求会收到作用域内拒绝。

可选 `share-access-state` 帧及鉴权请求列表响应提供完整、带版本的 Liveshare 服务端授权。Host 独立保留 Owner 选择的模式，执行时使用两者中较窄的模式。所有完整请求列表读取，包括管理读取，都应用同一版本与 generation 校验；缺失授权使准入失效。首次发现撤权的请求收到 `403 viewer-not-authorized`，其它已撤权工作被取消。`share-viewer` 策略及 `agent/pre-step` 将接收 Session 绑定到分享源会话或该主体记录的分叉会话。排队外部输入在重启后仍刷新授权；已删除分享不能授权恢复的 Inbox 输入。快照字段见 [共享协议参考](../liveshare-protocol/README.zh.md)。

查看流属于打开它的主体。通知与控制投影只暴露源会话及该主体的分叉会话；交互审批与提问留在 Host。查看者通过 `session/events` 读取历史。会话列表、follow 快照和 control 基线通过 `forkLineage` UI 投影标记查看者自己的分叉会话。读者访问快照中的逐会话 grant 独立于展示谱系，决定页面是否提供提示词与停止。

外部 Liveshare 服务端的服务、存储、OAuth 提供方和部署保持独立归属。仅涉及 Owner 的测试位于本包；启动两端完整产品的测试留在上层 Liveshare 服务端集成中。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [LiveShare 子系统](../../../docs/subsystems/liveshare.zh.md)
- [Web 组合包](../../bundle/web-app/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

间接触达：host 把 viewer 的 prompt 驱动进共享会话，模型请求因而承载该 host 以会话普通用户输入转发的 viewer 内容。

#### KV Cache 影响

viewer 的 prompt 以普通用户输入进入共享会话，因此扩展的是与所有者自身输入相同的缓存 prompt 前缀；本组合包不增加任何请求字段、工具或系统提示文本。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- Owner、查看页和 Liveshare 服务端需要匹配版本；尚未建立跨版本兼容保证。
- 所有者无法拒绝已准入查看者的附件上传：能读取某条会话的查看者也可以向它附加文件，与档位和分叉开关无关。这是已接受的风险。
- 查看者的文件操作按获授根目录做路径检查，若本地进程在检查与打开之间把获授范围内的目录换成符号链接，读写可能被改指别处；目录句柄锚定留待单独变更引入。查看者工具仅限受限的读取与检索面（`read`、`read_image`、`glob`、`grep`、`present`）、无本地文件副作用的工具（`todo_write`、`skill`、`web_search`、`web_fetch`）、PTC 传输工具 `run_code`，以及 write 档下的有界 `edit` 与 `write`；不授予 `bash`、`pwsh`、`cua`、`plugin_manager`、`schedule_*` 及其他任何未列出的工具。`run_code` 程序不受分享范围约束，[会话档位](#session-tiers) 一节说明其程序可以触及什么。
- 查看页无法触及所有者的工作区文件与终端：`workspaceFiles/*` 与全部 `terminal/*` 方法在任何档位下都仅限所有者，因此读者既没有文件预览也没有 shell。它也没有 DSH 核心管理权限；所有者开放的已安装插件方法仍可改变该插件自己拥有的状态。
- 查看页只显示 assistant 消息中以 Markdown 图片语法引用的本地图片；图片链接的悬停预览、`<img>` HTML，以及反斜杠后紧跟标点的 Windows 路径（如 `D:\repo\.github\chart.png`）都不可用。仍在流式输出的消息中的图片会在约 30 秒内重复读取，直到所在步骤提交。写档读者可以让模型引用所有者机器上任意图片路径，分享随即会提供该图片。这是已接受的风险。
- `liveshareShares.addSessions`、`liveshareShares.removeSessions` 与 `liveshareShares.setPrimarySession` 没有分享对话框入口，查看页刷新后会回到分享的第一个源会话；其他源会话需从读者的会话列表进入。
- 一条分享的所有源会话必须属于同一个工作区；来自其他工作区、或不属于任何工作区的源会被拒绝。
- 端点能力从 Typert registry 枚举已安装插件的 Remote 方法（见 [`shareable-catalog.ts`](src/host/shareable-catalog.ts)），DSH 核心服务命名空间被排除。方法调用不经过沙箱，也没有读写分类：开放一个方法即信任该已安装插件的代码，它在 Host 进程中执行。被选中的方法会在 policy 绑定的资源上被任意已认证分享读者调用，覆盖 `global`、`session`、`workspace` 三种资源种类。
- 核心组件只能通过插件管理器的 bundle 列表识别。插件管理器缺失或无法列出 bundle 的 Host 完全不开放插件方法，并在属主日志中写明原因；不在 `EXCLUDED_SHARE_NAMESPACES` 中、由非核心 bundle 挂载的命名空间仍可被选择。
- owner 在分享面板里通过全局开关和按插件行选择已安装插件的方法。全局开关为“不可用”（全部关闭）、“自定义”（按插件列表）或“全部允许”（开放当前目录全部方法）。每个插件再设为不可用、全部方法或部分方法；部分选择保存显式方法列表，因此目录之后新增的方法不会自动开放，直到 owner 再次保存。插件行优先显示包内本地化名称，取不到时回退到包名末段或 namespace；搜索与限高滚动让大目录仍可操作。选择是分享级的：每位已准入查看者都可以在 policy 绑定的资源上调用被选中的方法，尚未建立逐查看者方法级别。方法授权独立于会话档位，Session 与 Workspace 调用仍由核心分享角色决定。目录不再提供的方法即使留在记录里也不暴露。
- 查看者输入框里的 `@` 引用选择器列出的是所有者 Host 上的全部会话，而不只是被共享的会话和读者自己的分叉：`sessionReferenceResolver/candidates` 从整个会话索引作答，因此已准入的查看者可以读到其中每条会话的 id、标题和工作目录路径；这些目录路径可能暴露所有者的文件夹名，尽管该读者一条也打不开。这个选择器只是读取面；查看者引用自己打不开的会话时，该会话的快照仍会为它的提示词准备好。标题或路径本身敏感的分享不应准入查看者，或等候选列表限定到可见会话后再开放。
- `fileReferences/list` 虽然分类为 `reader-session-read` 并列入读取角色，分享查看者实际无法到达：该方法接受 `Agent` 而不是点名 Session 的请求对象，因此 Session 资源解析器找不到可绑定的 Session，Gateway 在无资源可检查的情况下判定该调用。分类保留给该方法改用请求对象之时；因此查看页的 `@` 文件选择器不会给出任何文件。
- 工作区不再包含读者可见的会话后，要到该工作区或工作区顺序下次变化时才离开读者的工作区订阅（[remote access 限制](../../api/remote-access/README.zh.md#known-limitations-and-deferred-work)）。
- 注册表文件锁防止并发文件写入丢失持久条目，但每个注册表读取自身内存快照。一个正在运行的 Host 通过 `owner-host.json` 认领 owner 状态目录，因此同一 home 上的第二个 Host 只读取分享、不再注册或修改它们，任何会改动记录或为该记录联系 Liveshare 服务端的 `liveshareShares` 操作都以 `liveshareShares/owner-state-held` 拒绝，包括在分享对话框里添加源 Session、分享列表和审计读取。它仍可导入凭据，因为那是它自己的登录，但该导入不再认领分享、也不再重新注册任何分享。被后继者取代的 Host 会在下一次分享操作时发现这一点，并以同样的方式拒绝。该认领是建议性的，持有进程消失后会被回收，也仍不是多宿主授权服务。
- 不发布运行时 invariant 配套模块：授权在操作本身检查，本包没有单独的 invariant 观察器。
- Worker 重启会重新注册保留分享，但不重放查看流；查看者通过传输层恢复。注册被 401、403、404、410 或 426 拒绝时，该分享的重连就此停止，直到有别的操作把它重新注册：重新发布或改档位都会重新注册，为该 Liveshare 服务端存入凭据也会，它会把该地址下未在线的分享重新注册。握手暂时失败时按倍增间隔重试，最长间隔为三分钟。连续失败二十次，或从首次拨号起一小时仍未注册成功，就停止自动重连。管理分享页面会区分「自动重连已停止」与仍在重试的离线分享。恢复分享时出示的是本机为该分享所属 Liveshare 服务端保存的凭据，与本机自己对凭据过期的判断无关，因为 Liveshare 服务端会在背后为登录续期，凭据是否仍然授权只由 Liveshare 服务端决定；新建分享时仍按本机这一判断拒绝。
- 访问档位授予 `view` 准入，有效 fork/write 权限来自分享模式。尚未建立逐查看者执行级别或立即跨实例停止／取消完成保证；取消不能撤回已提交写入。分享结束只停止各来源会话中由查看者发起的正在运行轮次，所有者自己的轮次会继续运行；本机无法归因的轮次随分享一起停止。写入降为只读的快照会拒绝后续写入，但不承诺立即取消正在运行的分叉会话轮次。
- 功能达到发布条件前，仍须完成最终装配快照验证。
- 在查看页上，绕过 Connection 载体的客户端读取（交付物读取、open-in-app、PDF 资源、HMR 事件）到达的是 Liveshare 服务端而不是 Owner；index 文档中以根路径开头的 manifest 和图标链接在 Liveshare 服务端前缀下无法解析。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
