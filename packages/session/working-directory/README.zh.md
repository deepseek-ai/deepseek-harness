---
description: "改变一个 Session 的工作目录，同时保留已有进程各自的目录。所选目录可通过回放恢复，且每次变更都会为模型排入一条通知。当前目录消失时，只要原始项目仍然存在，就恢复到原始项目。"
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory

[English](README.md) | 中文

## 概述

改变一个 Session 的工作目录，同时保留已有进程各自的目录。所选目录可通过回放恢复，且每次变更都会为模型排入一条通知。当前目录消失时，只要原始项目仍然存在，就恢复到原始项目。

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

与 `fs` 和 `sessionProjections` 一起挂载。`defaultDirectory` 为没有原始目录的 Session 指定绝对回退目录；省略时使用启动目录。参见[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-working-directory)。在它旁边挂载 [`dsh-working-directory-context`](../../context/working-directory-context/README.zh.md)，即可在每次模型请求中给出该目录。

```yaml
- name: '@deepseek-ai/dsh-working-directory'
```

-----

读取 `workingDirectory` 与 `workingDirectoryHost` 投影的 Client 程序从 `@deepseek-ai/dsh-working-directory/types` 导入它们的类型声明，该入口不加载运行时代码。`workingDirectoryHost` 是最后一次 `workspace-root/change` 选定的执行主机，形式为 `{ id, cwd }`；工具调用在本地主机上运行时为 null。打开的 Session 的客户端视图携带它，Session 列表摘要不携带。

`get(session)` 读取记录的目录；`host(session)` 读取最后一次 `workspace-root/change` 选定的执行主机，调用在本地主机上运行时为 undefined。需要与 Agent 的工具调用读取同一批文件的消费方（例如项目指令与 skill 发现）由 `host` 决定其检出目录。`environment(session)` 读取 Session 跟随的已保存环境，不跟随任何环境时为 undefined。

`setEnvironment(session, { id })` 用一条 `environment/change` 事件记录 Session 跟随的已保存环境；传入已记录的环境时不写任何内容。事件只写环境的标识，环境的目录留在存储环境的注册表里。已记录的环境只会被替换，不会被移除：没有方法能让 Session 重新变为不跟随任何环境。这条记录不移动目录，也不选择执行主机，所以 `workspace-root/change` 不携带它。

目录验证与发布通过 `working-directory/access` 委派，使正在删除某目录的所有者可以阻塞进入该目录的 `ensure` 与 `set`，直到其操作结束。监听器只为请求路径或当前路径上的操作等待，等待时遵守请求的 `signal`，其余情况立即调用 `next()`；拒绝会使本次访问失败并保持记录的目录不变，不做回退。已有子进程保留各自的目录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

Session 投影拥有当前目录，并通过 Session observation 暴露它，因此冷态读取方无需激活 Agent 即可使用；header 继续标识原始项目。服务记录的每次变更都是只含 `cwd` 的 `workspace-root/change`。其他插件可以记录保持 `cwd` 不变的此类事件，并在可选的 `host` 中给出后续工具调用所针对的执行主机及其目录；目录折叠只读取 `cwd`，另有 `workingDirectoryHost` 投影折叠该选择供 `host(session)` 读取，并向打开的 Session 的客户端视图提供同一个值，而服务自身的变更不带 `host`，因此会选择本地主机。另有一个仅 Host 可见的 `environment` 投影折叠 `environment/change`，供 `environment(session)` 读取。折叠忽略早期版本存储的 `working-directory/change` 事件，现在没有写入方，因此模型曾选择的目录永远不会成为工作区。每个 Session 的变更串行执行，通过文件系统 provider 验证，并检查取消状态与 Agent 生命周期，提交事件后排入用户上下文通知。若提交后通知入队失败，操作仍返回已提交的目录并记录警告；下一次请求或恢复仍会通过 `dsh-working-directory-context` 的必需运行时上下文收到该目录。已有进程与沙箱授权继续由各自的服务拥有。[服务实现](src/index.ts) 定义 API。失败均为 `WorkingDirectoryError`：路径为空或格式错误时为 `WORKING_DIRECTORY_INVALID`，请求切换到不存在的目录时为 `WORKING_DIRECTORY_NOT_FOUND`，当前目录与原始项目都不存在或服务已释放时为 `WORKING_DIRECTORY_UNAVAILABLE`。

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

每次已提交变更（包括自动恢复）都会尝试通过普通 Agent 收件箱排入一条用户上下文通知：Host 移动时为 `The working directory changed from <previous> to <directory>.`，恢复时为 `The working directory <previous> is unavailable. The working directory is now <directory>.`，其中每个目录都使用 JSON 引号。取消或销毁可能丢弃尚未进入请求的通知；持久化目录仍可供下一次请求使用。`Current working directory` 运行时上下文行属于 [`dsh-working-directory-context`](../../context/working-directory-context/README.zh.md#model-experience)。

#### Token 影响

每次已提交变更都会向对话历史添加一条简短通知；目录未变化时不添加任何内容。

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
