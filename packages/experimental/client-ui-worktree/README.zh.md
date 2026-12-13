---
description: "让 Session 在 Git 工作树中开始的新会话选项，连同创建卡片、工作树设置，以及为它们提供数据的宿主 Remote。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-worktree

[English](README.md) | 中文

## 概述

这个可选包让新 Session 在自己的 Git 工作树中开始。客户端在新会话那一行增加“新建工作树”选项，在输入框上方增加一张卡片，显示工作树的创建以及已删除工作树的恢复，并在插件页增加工作树设置，还提供工作树清理的归档提示，以及会话列表中的工作树标记。宿主端的 `worktreeUi` Remote 从 [worktree 服务](../worktree/README.zh.md)以流的形式推送每个被跟随 Session 的工作树状态，并把用户的选择转给该服务；请求、创建与恢复都由该服务负责。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [深入探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在插件页启用 [forge 套件](../forge-bundle/README.zh.md)；它把本包挂载为 `worktree-ui` 行，位于它的 [worktree 服务](../worktree/README.zh.md)行 `worktree` 旁边。其他组合需同时挂载这两个包：本包只在 `ctx.worktrees` 可用时启动，自身没有配置项。

文字跟随应用语言：中文、英文、日文、西班牙文、法文、德文、俄文或葡萄牙文。

- **工作树选项**——在新会话页面上，“新建工作树”与当前分支一起位于工作区与模式选择器那一行的右端。不在 Git 检出中时，两者均隐藏。每次窗口重新获得焦点或页面重新显示时，会重新读取所显示的分支，因此在终端里切换的分支回到应用后即可看到。勾选“新建工作树”时，由宿主读取检出此刻所在的分支并以它为基准，即使选项当时显示的仍是之前的分支。分支默认为只读展示；勾选“新建工作树”后，它变为基准分支选择器。选择器的菜单可搜索，按最近提交排序依次列出：当前分支、每个远程的默认分支、本地分支，然后每个远程一组，组名旁显示该远程对应的仓库（取获取地址的路径，代码托管平台上即 `owner/name`；否则为 Git 所配置的地址，去掉其中的用户名和密码）；输入时已列出的行立即过滤，短暂停顿后列出名称包含所输入文字的分支，按 Enter 选择第一行。远程分支在创建 worktree 时获取，只获取这一个分支，不获取标签。菜单最后一行“指定新分支名称…”打开对话框：输入时检查 Git 的分支名规则；尚未指定名称时输入框以 worktree 行的 `namePrefix` 开头，除非用户上次在这个浏览器中选择不带前缀：对话框中的“以 `<前缀>` 开头”复选框添加或移除前缀，每次点击和每次提交的名称都保存在浏览器存储中；“确定”交给 Host，Host 还会拒绝检出中已有的分支名，拒绝时对话框保持打开并显示原因。指定名称后，选择器在基准前显示该名称，对话框也提供“改回自动命名”。权限阻止已有请求时，仍只读显示已选基准，并允许取消请求。悬停、聚焦或轻点只读分支或基准会显示完整说明。Session 为只读，或检出及其 Git 目录不在 Session 的可写根内（例如项目本身就是链接 worktree）时，该选项不可用，提示中说明原因。发送第一条消息后，消息立即交给 Session 并在那里等待，同时从基准分支在仓库的 `.agents/worktrees/` 下创建指定的分支，未指定时为 `dsh-<Session id 前 8 位十六进制数>-<4 位随机十六进制数>`，并把它的检出设为 Session 的工作目录；worktree 建好后这条消息的这一轮才开始。
- **创建卡片**——创建 worktree 期间，输入框上方的卡片显示新分支及其步骤：获取远程基准分支、创建分支、检出文件；“更多详情”会列出分支与基准。“取消”停止这次尝试。尝试被停止或失败后，消息继续等待，失败时卡片显示原因：“重试”再试一次，使用指定的名称或新的自动名称；“不使用工作树”撤回请求，消息在当前检出中继续发送。获取失败时还提供“使用上次获取的版本”，从上次获取的远程分支开始。指定的分支或其目录已存在时，“更改名称”打开命名对话框，其中的“重试”保存新名称并再试一次。
- **工作树已被删除**——Session 所在的 worktree 在 Session 之外被删除后，输入框上方的卡片会说明这一点；此期间发送的消息会等待、不开始这一轮，直到该 worktree 被恢复或离开，卡片也会说明消息之后会接着发送。“恢复工作树”（[forge 面板](../client-ui-forge/README.zh.md#use-this-package)检出行中的“恢复”与之相同）在原目录重新检出该分支；分支也已删除时，从它开始时的提交重新创建分支；恢复期间卡片显示“准备工作树”“检出文件”两个步骤，检出行中的“恢复”变为加载状态。“在项目目录继续”把 Session 移回源检出。此期间检出行显示警示图标。
- **归档清理**——归档一个会话后，由[工作树服务](../worktree/README.zh.md)回收它创建的干净且无人引用的工作树，无论来自新会话选项还是模型的 `enter_worktree` 工具，分支及其提交保留。清理排队后，归档提示为“已归档，工作树将被清理”；最终保留时恢复为普通归档提示，失败时替换为警告而会话仍保持归档。撤销归档会取消尚未获准的删除，或等待已获准的删除结束；已移除的工作树使用现有的“恢复工作树”流程。插件页上该套件的 worktree 行提供“归档时不删除工作树”开关：保存后，归档会保留所有工作树并显示普通归档提示；开关在每次归档时读取，不影响已排队的清理。在工作区上「归档所有会话」时仍只显示归档数量提示；某个会话的清理立即失败或排队后失败时，会单独为该会话显示警告。
- **会话列表**——Session 在它起始的工作树中工作时，会话行的时间之后显示分支图标，会话行的悬浮卡片写出工作树的分支及其起点：基准分支，或从分离的 HEAD 开始时的提交缩写。两者都读取 Session 已保存的摘要，因此未打开的 Session 也会显示；Session 离开工作树后不再显示。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

宿主端是 `worktreeUi` Typert Remote，在 `worktrees`、`workingDirectory` 与 `agents` 服务可用时挂载。它自身不保存工作树状态；每个方法都转给 `ctx.worktrees`：

| 方法 | 行为 |
|---|---|
| `follow(session, signal)` | 以流的形式推送 Session 的 `WorktreeUiState`：它的目录、新工作树将从中开始的检出、该检出不能承载工作树的原因（`not-git`、`read-only` 或 `outside-writable-root`），以及 `ctx.worktrees.sessionState` 报告的内容。 |
| `worktreeBases(session, query, signal)` | 从 `ctx.worktrees.baseBranches` 列出基准分支，并用远程获取 URL 的路径命名各远程的仓库，使 URL 中的用户名或令牌留在宿主上。 |
| `revisit(session, signal)` | 重新检查被跟随 Session 的检出，返回检查到的状态，跟随方也会收到；没有读取方跟随该 Session 时返回 null。 |
| `requestWorktree(session, from, name, signal)` | 通过 `ctx.worktrees.request` 记录或替换请求。 |
| `requestFromCheckout(session, signal)` | 通过 `ctx.worktrees.inspectSource` 读取检出，并以其当前分支（HEAD 游离时为 HEAD）为基准、以自动生成的分支名记录请求。 |
| `cancelWorktree(session, signal)` | 撤回请求，让等待中的消息在当前检出中继续。 |
| `stopCreation(session, signal)` | 停止消息正在等待的创建；消息继续等待。 |
| `retryWorktree(session, fetch, signal)` | 为等待中的消息再做一次尝试，`fetch` 为 false 时不获取。 |
| `restoreWorktree(session, signal)` | 通过 `ctx.worktrees.restoreMissing` 重新检出已删除的工作树。 |
| `continueInProject(session, signal)` | 通过 `ctx.worktrees.continueInProject` 把 Session 移到源检出目录。 |
| `worktreeCleanup(sessionId, revision)` | 读取或等待 Session 检出目录的归档清理。 |

一个 Session 的所有跟随方共用一个观察对象，最后一个跟随方离开时结束；Session 仍在同一目录时，它的最后状态留给下一个观察对象。它在 Session 的每个 `workspace-root/change`、`tool/result` 与 `sandbox/mode` 事件之后检查，每次 `revisit` 时也检查（选项在窗口重新获得焦点或页面重新显示时调用它）：每次检查都调用 `ctx.worktrees.checkMissing`，请求仍可更改时还调用 `ctx.worktrees.inspectSource`；每次 `worktree/session-changed` 时重新发布状态。一个 `agent/inbox/inserted` 监听器对每条进入的消息调用 `ctx.worktrees.holdTurn`，因此只有本 Remote 挂载期间消息才会等待工作树；停止该 Remote 会结束这些暂留，消息继续执行。

服务的失败以这些 Remote 错误码到达浏览器：`worktreeUi/session-started`、基准为空时的 `worktreeUi/invalid-branch`、`worktreeUi/invalid-name`、`worktreeUi/branch-exists`、`worktreeUi/not-a-checkout`、`worktreeUi/no-worktree`、`worktreeUi/session-busy`、`worktreeUi/not-waiting` 与 `worktreeUi/restore-failed`。

浏览器入口先挂载 Remote，再挂载界面。每个 Session 一条流，供给选项与卡片；第一个订阅方出现时，先由一个 `worktreeUi` Session 引用打开该 Session 的历史再打开流，最后一个离开时关闭，传输重置后重新打开。选项是 `conversation.hero.options` 的 `worktree-ui.option` 条目，卡片是 `conversation.input.dock` 中 order 为 5 的 `worktree-ui.progress` 条目，toast 是 `shell.overlay` 的 `worktree-ui.toast` 条目。会话列表中的标记是 `sidebar.session.row.trailing` 中 order 为 5、`sidebar.session.row.hover` 中 order 为 15 的 `worktree-ui.row` 条目，排在 [forge 面板](../client-ui-forge/README.zh.md)在这两处注册的变更请求条目之前；它们读取会话列表的 `projectionValues.forgeWorktree`，不打开任何流。卡片显示正在进行的创建，有消息在等待时“取消”调用 `stopCreation`；或显示消息等待时失败或被停止的那次尝试，“重试”调用 `retryWorktree`，“不使用工作树”调用 `cancelWorktree`。设置表单是 forge 套件 `worktree` 行的 `plugins.row.config` 条目，编辑该行的 `retainOnArchive`。命名对话框把前缀复选框的选择保存在 `localStorage` 的 `dsh.forge.worktreeNamePrefixed` 下。

| 源码 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `worktreeUi` Remote 及其错误码 |
| [`src/watch.ts`](src/watch.ts) | 单个被跟随 Session 的状态与检查 |
| [`src/types.ts`](src/types.ts) | 可在浏览器中使用的状态类型与 Remote 错误码 |
| [`src/client/mount.ts`](src/client/mount.ts) | slot 条目、状态流、归档提示与设置表单 |
| [`src/client/source.ts`](src/client/source.ts) | 单个 Session 的状态流 |
| [`src/client/WorktreeToggle.tsx`](src/client/WorktreeToggle.tsx) | 新会话的工作树选项及其基准菜单 |
| [`src/client/base-list.tsx`](src/client/base-list.tsx) | 基准菜单的搜索状态与状态行 |
| [`src/client/WorktreeNameDialog.tsx`](src/client/WorktreeNameDialog.tsx) | 工作树分支的命名对话框 |
| [`src/client/branch-name.ts`](src/client/branch-name.ts) | 对话框在输入名称时检查的分支名规则 |
| [`src/client/worktree-prefix-store.ts`](src/client/worktree-prefix-store.ts) | 记住命名对话框前缀复选框的选择 |
| [`src/client/WorktreeProgress.tsx`](src/client/WorktreeProgress.tsx) | 工作树创建卡片与工作树已被删除卡片 |
| [`src/client/SessionListWorktree.tsx`](src/client/SessionListWorktree.tsx) | 会话行图标与悬浮卡片部分 |
| [`src/client/WorktreeSettings.tsx`](src/client/WorktreeSettings.tsx) | 插件页上 worktree 行的设置 |
| [`src/client/worktree-settings-form.ts`](src/client/worktree-settings-form.ts) | 这些设置的暂存值 |
| [`src/client/notices.ts`](src/client/notices.ts) | 工作树操作的提示 |
| [`src/client/WorktreeToast.tsx`](src/client/WorktreeToast.tsx) | 显示提示的 toast |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的词典 |

</details>

-----

<a id="further-exploration"></a>
## 深入探索

- [Worktree 子系统](../../../docs/subsystems/worktrees.zh.md)——Session 工作树类型与服务参考。
- [Worktree 服务](../worktree/README.zh.md)——工作树如何请求、创建与恢复。
- [Forge 面板](../client-ui-forge/README.zh.md)——检出行的“恢复”，以及会话列表中工作树标记旁的变更请求标记。
- [对话 slot](../../client/ui-conversation/README.zh.md)——新会话那一行与输入框上方的停靠区。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，经由 [worktree 服务](../worktree/README.zh.md#model-experience)与工作目录服务：关于 Session 新工作树的通知会加入第一次请求的消息，“在项目目录继续”会为下一次请求排入同类通知。

#### KV Cache 影响

新工作树的通知没有影响，因为它属于 Session 的第一次请求，那时还没有任何缓存前缀。“在项目目录继续”之后的通知追加在缓存前缀之后。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **保留检出**——worktree 服务只在 Session 的第一步之前创建所请求的 worktree，不删除已有的检出目录或分支；失败或被取消的尝试可能留下分支或检出。自动生成的分支名取自 Session id 与随机数字，而不是 Session 标题，因为那时标题还不存在；在命名对话框中指定的名称会取代它。
- **一轮进行中的消息**——Agent 正在运行一轮或其他维护任务时进入的消息不会被暂留：所请求的 worktree 改为在第一步创建，失败时这一轮结束且不带这条消息；已删除的 worktree 不会被检查，工作目录服务会把 Session 移回项目目录。
- **等待中的消息**——消息等待期间，Agent 以空闲状态处于维护任务中，输入框不提供停止；只有卡片上的操作、Agent 的取消或 Remote 的停止能放行它，等待 Agent 空闲的调用方也会一并等待。
- **恢复**——恢复会从分支重新检出；分支也已删除时，从它开始时的提交重新创建。从未提交的修改随被删除的目录一起丢失。[worktree 服务](../worktree/README.zh.md#use-this-package)校验记录的目标，只移除该目标缺失且未锁定的登记。已有或未恢复完成的目录仍会阻止恢复；请先保存其中的文件并移除目录再重试，或在源项目继续。
- **链接 worktree 项目**——项目本身是链接 worktree 时该选项不可用，除非沙箱策略授权了它的 Git 目录：在 workspace-write 下该目录位于可写根之外，新分支与之后的提交都无法写入。在 macOS 和 Linux 上，worktree 服务的[链接工作树授权](../sandbox-policy-git/README.zh.md)会为每个 Session 注册它，因此该选项在那里可用。选项显示期间注册的授权在下一次检查时生效。Windows 的进程忽略这类授权，因此在 Windows 上该选项可用但创建会失败。在创建出的 worktree 内提交同样需要该授权，见 [worktree 服务](../worktree/README.zh.md#known-limitations-and-deferred-work)的说明。
- **会话列表中未打开的 Session**——会话列表从缓存的摘要中读取未加载 Session 的工作树：没有缓存摘要的 Session 要打开之后才显示标记。
- **流中断**——选项或卡片显示期间，Session 的状态流结束后，两者都会消失，直到连接重新建立或有界面重新订阅；没有手动重试。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
