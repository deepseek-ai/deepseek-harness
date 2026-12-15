# Agent Note: The worktree a Session starts in belongs to the worktree service

Status: implemented

[English](2026-12-11-session-worktree-flow-in-worktree-service.md) | 中文

## Problem

[forge 面板](../../../../packages/experimental/client-ui-forge/README.zh.md)这个包里放着两个只共用一个插件入口的功能：变更请求面板，以及新 Session 起始的 worktree。worktree 功能位于面板的宿主 Remote 与客户端中：请求记录及其投影、让第一条消息等待的暂留、在第一个步骤创建、恢复已删除的 worktree、新会话选项，以及创建卡片。由此产生三项代价。

- worktree 服务离开 forge 面板就无法提供这个功能，尽管其中没有任何内容读取代码托管平台。
- 面板的 Remote、状态、词典与测试随着一个变更请求代码从不调用的功能增长，使这两个功能都无法单独转正。
- 没有 GUI 的组合（例如 headless profile）无法使用已记录的请求，因为在第一个步骤创建 worktree 的代码属于 GUI 包。

## Decision

[worktree 服务](../../../../packages/experimental/worktree/README.zh.md)负责 Session 起始 worktree 的整个流程：`plugin:worktree/request` 记录、`sessionWorktree` 投影、在第一个步骤提议时创建、暂留、恢复，以及选项所需的只读 Git 查询。`ctx.worktrees` 以 `request`、`cancel`、`stopCreation`、`retry`、`restoreMissing`、`continueInProject`、`sessionState`、`inspectSource`、`checkMissing`、`baseBranches` 与 `holdTurn` 提供这些能力，并用 `worktree/session-changed` 通知变化。

[`dsh-client-ui-worktree`](../../../../packages/experimental/client-ui-worktree/README.zh.md) 放置界面：`worktreeUi` Remote 不保存 worktree 状态，只把调用转给服务；此外还有新会话选项、创建卡片、设置表单、归档提示，以及会话行悬浮卡片中的 worktree 信息；它读取已保存的 Session 摘要中的 `sessionWorktree` 值，因此没有 forge 面板时也会显示。[forge 套件](../../../../packages/experimental/forge-bundle/README.zh.md)把它挂载为 `worktree-ui` 行，因此插件页为这两个功能显示一个入口。

forge 面板是该服务的消费方。它从 `ctx.worktrees.sessionState` 读取已创建的 worktree、缺失的 worktree 与正在进行的恢复，检出行的“恢复”调用 `ctx.worktrees.restoreMissing`，代码评审页中需要 worktree 的提示调用 `ctx.worktrees.request`。它用 `ctx.get('worktrees')` 读取服务，因此没有该服务时也能运行，此时不报告 worktree 情况。

### 由谁让消息等待

只有消费方在自己的 `agent/inbox/inserted` 监听器中调用 `ctx.worktrees.holdTurn` 时才会开始暂留；工作树界面就是这样做的。服务自身从不订阅收件箱。等待中的消息需要有人能够重试、撤回请求、恢复 worktree 或离开它，而只有已挂载的界面提供这些操作。没有这类界面的组合中，由第一个步骤提议创建所请求的 worktree，消息不会等待。

### 远程 URL 留在服务内

`baseBranches` 对每个远程给出其获取 URL 对应的仓库名，而不是 URL 本身。远程 URL 可能带有用户名和令牌，而基准菜单只显示仓库名，所以由读取 `git remote -v` 的代码直接产出仓库名，任何消费方都不接触 URL。把去除用户信息的工作留给各个消费方，会让每个新消费方都成为令牌可能进入浏览器或日志的地方。仓库名只会是路径或空：没有路径的地址，以及包裹的不是 `scheme://` URL 的远程助手地址，不给出名称，而不是给出去掉用户信息的地址；因为每一种输出地址的兜底都要自带一份凭据写法清单，而两轮评审都找到了清单漏掉的写法。含有 `@` 的路径同样不给出名称：用户信息以 `@` 结尾，口令中带 `/` 的地址或漏写协议的地址，会把凭据带进 Git 读作路径的部分。

### 持久化名称

新请求是 `plugin:worktree/request` 记录，因为插件记录以写入它的包命名。投影同时折叠此前版本写入的 `plugin:client-ui-forge/worktree` 记录，已有 Session 因此保留其 worktree。投影键是 `sessionWorktree`，此前的版本使用 `forgeWorktree`：键应当说明这个单元保存的内容，而 forge 面板既不折叠也不读取它。投影的检查点按键保存，所以最后一次在此前版本中使用的 worktree Session，要打开一次并从日志重新折叠之后，才会在会话列表中重新显示 worktree 信息。

## Alternatives considered

**在 forge 面板上开扩展点。** 面板声明 slot 与一个 waterfall，由 worktree 包填充。依赖方向会从 worktree 功能指向面板，该功能仍需面板才能运行，面板还要带着只有一个使用方的扩展点。

**把界面放进 worktree 服务包。** 一个包同时包含服务与它的 GUI。该服务也是无 GUI 组合中模型 `enter_worktree` 工具背后的提供方；给它加上客户端会让每个这样的组合多出浏览器依赖与一个 Remote。仓库中其他可选服务也因同样的原因把 GUI 放在 `client-ui-*` 包中。

**为工作树界面单独设一个插件入口。** 用户要求工作树选项暂时仍放在“变更请求与工作树”入口内，因此改为在套件中增加一行。

**由服务自己暂留每条消息。** 服务内的 `ctx.on('agent/inbox/inserted')` 监听器会让 headless Session 等待一个无人能执行的操作。

**保留投影键 `forgeWorktree`。** 已有 Session 的缓存摘要无需重新打开就能保留 worktree 信息，但这个键会继续指向一个并不拥有该单元的包，之后的读者也会到那里去找它。

**给出去掉用户信息的远程 URL。** 界面只需要仓库名，因此 URL 字段会成为没有消费方的公开接口，以后新增的消费方还得了解服务去掉了哪些形式的用户信息。

## Consequences

forge 面板不校验分支名、不列出 worktree 基准、不记录 worktree 请求，也没有前缀设置：服务的 `namePrefix` 同时决定选项与模型工具自动生成的分支名。[升级指南](../../../../docs/upgrade-guide/v0.3.0-rc.2/forge-worktree-split/guide.zh.md)列出了移动的 Remote 方法与配置变更。

本版本写入的 Session 含有 `plugin:worktree/request` 记录，此前的版本不读取它；这样的 Session 在旧版本中打开时不显示 worktree 请求。

面板与工作树界面都在各自的检查中调用 `checkMissing`。服务为每个 Session 记录一次结果并通知变化，因此两个消费方发布的是同一项事实。
