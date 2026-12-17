---
description: "改变一个 Session 的工作目录，同时保留已有进程各自的目录。所选目录可通过回放恢复，且每次目录变更都会为模型排入一条通知。当前目录消失时，只要原始项目仍然存在，就恢复到原始项目。"
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory

[English](README.md) | 中文

## 概述

改变一个 Session 的工作目录，同时保留已有进程各自的目录。所选目录可通过回放恢复，且每次目录变更都会为模型排入一条通知。当前目录消失时，只要原始项目仍然存在，就恢复到原始项目。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

与 `fs` 和 `sessionProjections` 一起挂载。`defaultDirectory` 为没有原始目录的 Session 指定绝对回退目录；省略时使用启动目录。参见[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-working-directory)。在它旁边挂载 [`dsh-working-directory-context`](../../context/working-directory-context/README.zh.md)，即可验证该目录并默认在模型请求中给出该目录。

```yaml
- name: '@deepseek-ai/dsh-working-directory'
```

-----

读取 `workingDirectory` 与 `workingDirectoryHost` 投影的 Client 程序从 `@deepseek-ai/dsh-working-directory/types` 导入它们的类型声明，该入口不加载运行时代码。`workingDirectoryHost` 是最后一次 `workspace-root/change` 选定的执行主机，形式为 `{ id, cwd }`；工具调用在本地主机上运行时为 null。打开的 Session 的客户端视图携带它，Session 列表摘要不携带。

`get(session)` 读取记录的目录；`host(session)` 读取最后一次 `workspace-root/change` 选定的执行主机，调用在本地主机上运行时为 undefined。需要与 Agent 的工具调用读取同一批文件的消费方（例如项目指令与 skill 发现）由 `host` 决定其检出目录。

`setHost(agent, host, signal?)` 选择 Session 后续工具调用所在的机器，并保持其目录不变：对执行主机，`host` 为 `{ id, cwd }`；对本地主机为 `null`。它不读取任何文件，不排入通知，选择未变化时不记录任何内容。同一个 Session 的 `ensure`、`set` 和 `setHost` 按调用顺序逐个运行，因此同时发出的一次移动和一次选择按该顺序提交。`working-directory/access` 监听器不得为它正在处理其访问的那个 Session 调用其中任何一个，因为这次调用会等待那次访问。

目录验证与发布通过 `working-directory/access` 委派，使正在删除某目录的所有者可以阻塞针对该目录的 `ensure`、`set` 与 `setHost`，直到其操作结束。请求携带这次访问将选择的执行主机：`set` 和 `setHost` 传入各自的 `host`，本机为 `null`，不指明主机的访问不携带主机。监听器只为请求路径或当前路径上的操作等待，等待时遵守请求的 `signal`，其余情况立即调用 `next()`；拒绝会使本次访问失败并保持记录的目录和选择不变，不做回退。监听器可以用这种方式拒绝一次选择，[worktree 插件](../../experimental/worktree/README.zh.md)就这样为目录位于工作树中的 Session 拒绝执行主机。已有子进程保留各自的目录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

Session 投影拥有当前目录，并通过 Session observation 暴露它，因此冷态读取方无需激活 Agent 即可使用；header 继续标识原始项目。服务是 `workspace-root/change` 唯一的写入方：Host 操作只选定目录时，`set` 只记录 `cwd`；该操作同时选定了 Session 后续工具调用所针对的执行主机时，则连同 `host` 一起记录；`setHost` 连同已记录的 `cwd` 记录一次选择。服务按原样记录 `host`：它既不检查该主机是否已注册，也不检查 Session 是否可以使用它，因此二者都由调用方决定。目录折叠只读取 `cwd`；另有 `workingDirectoryHost` 投影折叠 `host`（后续工具调用所针对的执行主机及其目录）供 `host(session)` 读取，并向打开的 Session 的客户端视图提供同一个值；不带 `host` 的变更会选择本地主机。折叠忽略早期版本存储的 `working-directory/change` 事件，现在没有写入方，因此模型曾选择的目录永远不会成为工作区。每个 Session 的变更串行执行，通过文件系统 provider 验证，并检查取消状态与 Agent 生命周期，提交事件后排入用户上下文通知；`setHost` 不读取任何文件，而只记录 `host` 的变更，以及提交后 Session 的工具调用仍在执行主机上运行的变更，都不排入通知，因为该通知报告的是这些调用不使用的本地目录。目录消失时由 `ensure` 提交的恢复，在一个事件中记录它恢复的目录和 Session 所选的执行主机，因此不得使用本机的 Session 不会被送回本机，也不会有第二个事件。请求指向 Session 当前所在的目录时不算移动，已记录的目录写法不同时也是如此：两边都通过文件系统 provider 解析，因此指向当前目录的符号链接、末尾分隔符或 `..` 路径段不记录任何内容。无法解析的已记录目录按另一个目录处理，因此这样的请求会移动 Session。若提交后通知入队失败，操作仍返回已提交的目录并记录警告；目录上下文可见时，`dsh-working-directory-context` 仍会在下一次请求或恢复时提供该目录。已有进程与沙箱授权继续由各自的服务拥有。[服务实现](src/index.ts) 定义 API。失败均为 `WorkingDirectoryError`：路径为空或格式错误时为 `WORKING_DIRECTORY_INVALID`，请求切换到不存在的目录时为 `WORKING_DIRECTORY_NOT_FOUND`，当前目录与原始项目都不存在或服务已释放时为 `WORKING_DIRECTORY_UNAVAILABLE`。

不发布 `./invariant` 伴生模块，因为服务从 Session 投影读取唯一的目录状态，并在使用时检查文件系统有效性。

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [工作目录](../../../docs/subsystems/working-directory.zh.md) — 共享运行时行为。
- [Session 包组](../README.zh.md) — 持久化 Session 服务。
- [测试](../../../docs/testing.zh.md) — 组合与回放验证。

-----

<a id="model-experience"></a>
## 模型体验

### 目录变更通知

#### 模型可见内容

每次已提交的目录变更（包括自动恢复）都会尝试通过普通 Agent 收件箱排入一条用户上下文通知，提交后 Session 的工具调用仍在执行主机上运行时除外，这些调用使用的是该主机的目录。通知在 Host 移动时为 `The working directory changed from <previous> to <directory>.`，恢复时为 `The working directory <previous> is unavailable. The working directory is now <directory>.`，其中每个目录都使用 JSON 引号。取消或销毁可能丢弃尚未进入请求的通知；持久化目录仍可供下一次请求使用。`Current working directory` 运行时上下文行属于 [`dsh-working-directory-context`](../../context/working-directory-context/README.zh.md#model-experience)。

#### Token 影响

每次已提交的目录变更都会向对话历史添加一条简短通知；目录未变化时不添加任何内容，只记录 `host` 的变更以及提交后 Session 的工具调用仍在执行主机上运行的变更也不添加。

#### KV Cache 影响

仅追加：通知位于保留的历史之后，稳定的系统提示词前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **已存储的目录变更** — 早期版本存储的 Session 在原始项目中恢复，即使它进入过工作树或模型切换过目录。`enter_worktree` 或其他 Host 移动可以让它回到工作树。
- **原始项目缺失** — 当前目录与原始项目均不可用时，`ensure` 会拒绝；`dsh-working-directory-context` 在每次提示词组装之前调用它，因此每个模型轮次都会失败，包括纯聊天轮次。服务不会另选或重建仓库。请先恢复原始目录，或通过 SDK 的 `setWorkingDirectory`（Python 中为 `set_working_directory`）或 `ctx.workingDirectory.set` 选择现有的绝对目录，再重试。已有 shell 保留各自进程的目录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护工作上下文 — 点击展开</summary>

无。

</details>
