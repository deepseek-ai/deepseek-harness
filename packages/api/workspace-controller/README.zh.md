---
description: "Host 与 Client 工作区控制：修改工作区导航并跟随其完整投影。"
kind: "package-reference"
---
# Workspace Controller

[English](README.md) | 中文

## 概述

`@deepseek-ai/dsh-api-workspace-controller` 拥有 Host 的 `ctx.workspaceController` 服务和生成的 Client `ctx.remote.workspace` namespace。它的 Remote 方法负责创建、重命名、移除和重排 Workspace，替换 Workspace 已保存环境的资源，在 Workspace 内重排 Session，归档与取消归档 Session，以及跟随完整的 Workspace 投影。当 Client 必须修改或跟随 Workspace 导航时，请通过 API 网关使用它。本包同时拥有 `ctx.directoryPickerController` 与生成的 `ctx.remote.directoryPicker` namespace，因为它承载的选目录 seam 是抽象的，自身从不作为 Loader entry。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Host 控制器会串行执行正确性取决于当前注册表状态的变更，并为预期失败抛出带有稳定错误码的 `RemoteError`。它的 `follow()` 流会同步订阅持久 Workspace 变更，先发出一份完整 baseline，再按顺序发出 `upsert`、`remove`、`order`、`archived`、`pinned`、`environment` 和 `environmentRemoved` 增量。归档与置顶集合都是会话 id 数组，置顶数组把最近置顶的 id 放在前面。重连会以替换 baseline 开始新一代，因此消费方不依赖收到断线期间的每个增量。不带 `stopActivity` 的 `archiveSession` 会以 `workspace/session-active` 拒绝仍有工作在跑的会话，其 details 按族（`turn`、`subagent`、`job`、`schedule`）列出这些工作及各项的 id 与名称；带 `stopActivity: true` 时注册表的提供方先停止这些工作，归档集合持久化后即返回响应，停止在后台收敛。`archiveAllSessions` 归档某个工作区所有未归档会话并保留工作区；只要其中任一会话仍有工作在跑，就一个都不归档，并以 `workspace/sessions-active` 失败，其 details 列出每个活跃会话及其活动。响应携带完整归档集合和本次归档的 id。`deleteSession` 通过 [`dsh-workspace`](../../workspace/workspace/README.zh.md#deleting-sessions) 永久删除一个会话及其子代理和侧边对话，返回被删除的 id；失败时分别为 `session/not-found`、子代理会话的 `gateway/bad-request`（侧边对话可以删除）、会话存储不支持删除时的 `session/delete-unsupported`、成员释放未在时限内完成或成员被其他进程持有时的 `workspace/session-delete-busy`，以及带剩余成员的 `workspace/session-delete-failed`。baseline 携带 `capabilities.sessionDelete`；流不携带删除进度。被删除的会话通过 [`dsh-api-session-controller`](../session-controller/README.zh.md) 离开会话列表，而不是通过本流。

控制器注入 `remoteAccess`，并经 `typert.resources` 以默认字段 `workspaceId` 登记 `workspace` 资源种类。`workspace/follow` 不读取资源，其调用访问 `global` 资源：principal 不是 owner 的 Peer 只有在其 principal kind 于 [`dsh-api-remote-access`](../remote-access/README.zh.md) 中的 policy 绑定了列出该 action 的 `global` role 时才能订阅它。对这类调用方，baseline、`upsert` 帧与 `order` 中的 id 只保留 `ctx.remoteAccess.allows()` 作为 `workspace` 资源允许的 Workspace，以及它作为 `session` 资源允许的会话 id（各 Workspace 内的会话以及归档与置顶集合），因此 `workspace` role 与 `session` role 也列出同一 action。流记录已下发的 Workspace。某个 Workspace 在下一次变化、其默认环境的下一次变化或新顺序中已不被允许时，流发送一个携带完整过滤后状态的 `replace` 增量帧而不是 `remove`，因为 Client 不会复活已移除的 id；`replace` 是普通增量帧，Client 像开场 baseline 一样整体替换状态，但它不开启新的一代，因此既不报告错误也不重连；访问恢复后，该 Workspace 经普通 `upsert` 重新出现。`remove` 帧表示删除，只发给收到过该 Workspace 的调用方。owner 的帧不过滤。

Client 入口提供 `ClientWorkspaceModel` 和 `createWorkspaceStateStream()`。该模型拥有 Workspace 行、registry 顺序、[已保存环境](#environments)、归档与置顶会话身份、一元变更回显，以及流与一元调用的竞态处理。较新的 Host 行按 `updatedAt` 获胜；已提交的流顺序优先于较旧的一元响应；已经移除的 Workspace id 不会被延迟数据复活。置顶快照仅在会话身份或顺序变化时更新。该包公开与框架无关的快照和订阅，把导航策略与 React 钩子留给 UI owner。`WorkspaceController.archiveSession(sessionId, { stopActivity })` 抛出携带 Host `rpcError` 的 `WorkspaceArchiveError`，界面因此能区分"仍有工作在跑"的拒绝与会话缺失或载体故障，并提议停止这些工作。`archiveAllSessions(workspaceId)` 返回新归档的 id，其 `workspace/sessions-active` 拒绝也抛出同一错误类。快照还携带 Host `capabilities`（收到第一份 baseline 之前视为都不支持），以及由本 Client 自行填充的 `deletingSessionIds`。`deleteSession(sessionId)` 在发出请求前把该会话加入 `deletingSessionIds`，删除失败时移除；删除完成，或 Host 报告该会话已不存在时，所有被删除的 id 都保留在其中，因为会话 id 不会复用。成功时返回被删除的 id，失败时抛出携带 Host `rpcError` 的 `WorkspaceSessionDeleteError`。其他命令（包括 `rename` 和 `updateEnvironment`）被拒绝时抛出 `WorkspaceCommandError`（错误码 `WORKSPACE_COMMAND_REFUSED`），带着 Host 的 `rpcError`，界面可以按其中的错误码说明原因。

<a id="environments"></a>
### 环境

`WorkspaceView.defaultEnvironmentId` 指明该 Workspace 拥有的已保存环境，`path` 是这个环境的主目录，也就是该 Workspace 的新会话起始的目录。`EnvironmentView` 把一个已保存环境投影为 `environmentId`、`resources`、`createdAt` 和 `updatedAt`；一项资源就是注册表的 `EnvironmentResource`，Host 上的一个物理目录写作 `{ kind: 'dir', path }`，第一项资源是主目录。环境自成一个集合，通过 `defaultEnvironmentId` 与 Workspace 关联；Workspace 行不内嵌它的环境。baseline 的 `environments` 列出 `items` 中每个 Workspace 的默认环境，顺序与 `items` 相同。`environment` 帧携带一个环境：新 Workspace 的环境，它先于该 Workspace 的 `upsert`；或者被修改的环境，其后跟着拥有它的 Workspace 的 `upsert`，因为这次修改可能改变该 Workspace 的 `path`。`environmentRemoved` 帧携带被删除环境的 id。注册表在删除 Workspace 之后删除它的环境，因此这一帧跟在该 Workspace 的 `remove` 之后；创建 Workspace 失败时也会删除已存储的环境，这时帧中的环境没有任何调用方收到过。

调用方收到下发给它的那些 Workspace 的默认环境：它的 baseline 与 `replace` 值只保留这些环境，`environment` 帧只在属于其中之一、且调用方仍可订阅指向它的 Workspace 时放行；否则流发送 `replace` 增量帧，变化后的环境不下发。owner 会收到每个 Workspace，因此也收到每个环境。流在某一代中首次下发一个 Workspace 时，该 Workspace 的环境会在它的 `upsert` 之前以 `environment` 帧送达。这一帧携带的是 Workspace 的变更提交时所存储的环境，因此较晚读取流的调用方在该环境已被修改或删除之后仍会收到它，其后的帧按原有顺序到达。`environmentRemoved` 帧只携带一个不透明的 id，发给所有调用方。

`updateEnvironment` 用 `resources` 中的完整列表替换一个已保存环境的资源，主目录在前，并返回存储后的环境。每一项是一个 `EnvironmentResource`，写明自己的 `kind`；目录的 `path` 可以是任何完全限定的写法。资源是别的 `kind` 的请求由 Gateway 以 `gateway/input-invalid` 拒绝，此时还没有询问注册表。这次写入不改变任何会话；跟随该环境的会话在下一轮开始时采用新的目录。目录规则由 [Workspace 注册表](../../workspace/workspace/README.zh.md)负责。`create` 为新 Workspace 存储环境，请求的目录是它唯一的资源；`delete` 删除被移除 Workspace 的环境；没有 Remote 方法单独创建或删除环境，也没有 Remote 方法更换 Workspace 拥有的环境。请求不指明 Workspace，因此调用访问 `global` 资源：principal 不是 owner 的 Peer 只有在某个 `global` role 列出 `workspace/updateEnvironment` 时才能调用它。`updateEnvironment` 的预期失败如下：

| Remote 错误 | 触发条件 |
| --- | --- |
| `workspace/environment-not-found` | 请求指明的已保存环境不存在 |
| `workspace/environment-resources-invalid` | 资源列表为空、重复列出同一个目录，或新加入的条目不是现存目录；details 原样带回请求的 `resources` |

`checkResources` 报告一份列表里哪些资源现在在 Host 上不可用：目录的路径不存在、不是目录，或者无法检查，这与 `updateEnvironment` 对新条目的规则相同。列表不必存储在某个环境里，所以调用方可以询问一次被拒绝的写入所给的列表；答案的 `unavailable` 按请求顺序列出不可用的资源。这次调用读取文件系统，不存储任何内容。Host 不监视目录，所以答案描述的是调用那一刻。请求不指明 Workspace，并且可以指明 Host 上的任何路径，因此调用访问 `global` 资源：principal 不是 owner 的 Peer 只有在某个 `global` role 列出 `workspace/checkResources` 时才能调用它。

在 Client 一侧，`ctx.workspaces.environments` 是已下发环境的裸可观察源，独立于 `WorkspaceSnapshot`；消费方用 Workspace 行的 `defaultEnvironmentId` 找到该 Workspace 的环境。流的 baseline 到达之前它为空，之后按 baseline 的顺序列出其中的环境，再依次列出此后下发的每个环境；在有环境被添加、修改或移除之前，它的数组保持同一身份。同一个环境的两份投影中，模型按 `updatedAt` 保留较新的一份，延迟数据不会复活已删除的环境 id。`ctx.workspaces.updateEnvironment(environmentId, resources)` 在返回之前合并它的一元结果，失败时以 `WorkspaceCommandError` 拒绝，其 `rpcError` 携带 Host 的失败信息。`ctx.workspaces.checkResources(resources)` 询问 Host，答案记录之后以 `true` 完成；Host 拒绝调用或调用失败时以 `false` 完成，不抛出。`ctx.workspaces.unavailableDirectories` 是这些检查判定为不可用的目录路径的裸可观察源。一次检查为它指明的每个路径记录答案，不改动其他路径；两次检查指明同一个路径时，保留较晚发起的那次检查的答案，与到达的先后无关。在有路径加入或离开之前，这个集合保持同一身份；流的帧不会改变它。

`create` 登记一个已存在的目录；该目录已属于某个 Workspace 时直接返回它。配置了 `installationDirectory` 后，如果请求的目录尚不是 Workspace，且就是该目录或位于其下，请求以 `workspace/installation-directory` 失败且不写入；带 `acceptInstallationDirectory: true` 的同一请求会创建该 Workspace。应用更新会整体替换安装目录，因此界面在重发请求前先询问用户。只有 Windows 安装版有这样的目录，因此该值是完全限定的 Windows 路径，比较在任何 Host 上都按 Windows 路径规则进行。比较不读取文件：忽略字母大小写，名称以该目录名开头的同级目录不算在内，也不解析文件系统链接。在 Client 端，`workspaces.create(input)` 抛出携带 Host `rpcError` 的 `WorkspaceCreateError`。`updateEnvironment` 对文件夹列表遵循同一规则：列表新加入位于安装目录或其下的目录时，请求以 `workspace/installation-directory` 失败且不写入，直到请求带上 `acceptInstallationDirectory`；环境已持有的目录无需确认。配置了 `installationDirectory` 后，`checkResources` 还会返回 `insideInstallationDirectory`，即被检查目录中位于安装目录内的那些；`workspaces.insideInstallationDirectory(path)` 针对单个文件夹提出这个问题，界面因此可以在选中文件夹时询问用户。

<a id="first-use-workspace"></a>
### 首次使用工作区

`workspace.initializeDefault()` 返回持久化的默认工作区；Client service 通过 `workspaces.initializeDefault(signal?)` 提供该操作。它不接受请求参数：固定目录名 `default-workspace` 由 Host 拥有，注册表也以同一路径片段作为初始标题，因此任何语言下同一安装环境都只有一个磁盘路径和一个存储标题。Host 将目录放在其账户的 `<Documents>/deepseek-harness` 下，远程 Web Host 也遵循此规则。操作系统的文件名限制同样适用。Linux 系统查询要求存在 `xdg-user-dir` 且启用了 Documents 目录；不具备该条件的 Host 必须配置 `documentsDirectory` 或使用文件夹选择器。

[Workspace 注册表](../../workspace/workspace/README.zh.md#first-use-workspace)负责资格判断、目录创建和持久化初始化。已有默认工作区直接返回，不再查询 Documents，也不会被重命名或迁移。不满足首次使用条件时返回 `undefined`，启动流程可将目录选择留给用户。查询和创建失败遵循标准 Remote 错误处理。初始化不创建 Session，也不发送消息。

`./default-workspace` 为浏览器消费方导出 `DEFAULT_WORKSPACE_DIRECTORY` 与 `workspaceDisplayTitle(title, localizedDefault)`：仍保留自动标题的工作区按读者语言显示默认名称，其他标题一律原样显示。被用户重命名为 `default-workspace` 的工作区，或从选择器采用的同名文件夹，也会按默认工作区显示；除显示之外没有其他行为依赖该判断。

| 配置 | 默认值 | 用途 |
| --- | --- | --- |
| `documentsDirectory` | 系统 Documents 目录 | 完全限定的 Host 目录覆盖值 |
| `installationDirectory` | 未设置 | 应用更新会整体替换的完全限定 Windows 目录；在其中创建 Workspace，或把它加入 Workspace 的文件夹，需要请求方确认 |
| `documentsLookupTimeoutMs` | `10000` | 操作系统目录查询的正数最大时长，单位为毫秒 |

Documents 查询占用注册表变更队列，因此其他 Workspace 变更（包括登记已选目录）最多可能等待 `documentsLookupTimeoutMs`。取消可以停止查询；解析成功后，取消不会回滚创建或登记。

-----

<a id="model-experience"></a>
## 模型体验

无，因为 Workspace 组织属于浏览器和 Host 的控制状态，并且不注册提示词、工具或会话事件。

#### KV Cache 影响

无直接影响；Workspace 变更不会改变模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- `follow()` 在重连后替换完整投影，不提供持久 cursor 或增量追赶协议。
- 进程内删除标记只会在 Client 模型生命周期内阻止延迟数据复活已移除的 Workspace 或已删除的环境。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
