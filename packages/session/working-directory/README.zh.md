---
description: "改变一个 Session 的工作目录，同时保留已有进程各自的目录。所选目录可通过回放恢复，并出现在用户上下文中。当前目录消失时，只要原始项目仍然存在，就恢复到原始项目。"
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory

[English](README.md) | 中文

## 概述

改变一个 Session 的工作目录，同时保留已有进程各自的目录。所选目录可通过回放恢复，并出现在用户上下文中。当前目录消失时，只要原始项目仍然存在，就恢复到原始项目。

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

与 `fs`、`sessionProjections` 和 `systemPrompt` 一起挂载。`defaultDirectory` 为没有原始目录的 Session 指定绝对回退目录；省略时使用启动目录。参见[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-working-directory)。

```yaml
- name: '@deepseek-ai/dsh-working-directory'
```

-----

读取 `workingDirectory` 与 `workingDirectoryEnvironment` 投影的 Client 程序从 `@deepseek-ai/dsh-working-directory/types` 导入它们的类型声明，该入口不加载运行时代码。`workingDirectoryEnvironment` 是最后一次 `workspace-root/change` 选定的工具环境，形式为 `{ id, cwd }`；工具调用在宿主上运行时为 null。打开的 Session 的客户端视图携带它，Session 列表摘要不携带。

`get(session)` 读取记录的目录；`environment(session)` 读取最后一次 `workspace-root/change` 选定的工具环境，调用在宿主上运行时为 undefined。需要与 Agent 的工具调用读取同一批文件的消费方（例如项目指令与 skill 发现）由 `environment` 决定其检出目录。`envProfile(session)` 读取 Session 跟随的已保存环境以及从它抄来的其余目录，不跟随任何环境时为 undefined。

本服务是 `workspace-root/change` 的唯一写入方，每条事件同时写明目录、工具环境和跟随的环境。`set(agent, path)` 移动目录、选定本机工具环境，并保留跟随的环境。`setEnvironment(session, selection)` 记录一次工具环境选择，`setEnvProfile(session, envProfile)` 记录跟随的环境及其完整的其余目录列表；两者都保留另外两部分，所给内容与已记录内容相同时不记录任何事件。自己追加这条事件的插件会丢掉它没有写的部分（[升级指南](../../../docs/upgrade-guide/v0.2.3-alpha.4/workspace-root-change-writer/guide.zh.md)）。

`registerOtherDirectory(session, directory)` 让 Session 的模型上下文多列出一个目录。这次注册是调用方上下文的 effect，只对该 Session 生效，从不存储：决定记录中哪些目录实际生效的插件，要为每个 Agent 重新注册。对 `envProfile` 里的目录来说，这个插件是[会话环境插件](../session-env-profile/README.zh.md)。

目录验证与发布通过 `working-directory/access` 委派，使正在删除某目录的所有者可以阻塞进入该目录的 `ensure` 与 `set`，直到其操作结束。监听器只为请求路径或当前路径上的操作等待，等待时遵守请求的 `signal`，其余情况立即调用 `next()`；拒绝会使本次访问失败并保持记录的目录不变，不做回退。已有子进程保留各自的目录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

Session 投影拥有当前目录，并通过 Session observation 暴露它，因此冷态读取方无需激活 Agent 即可使用；header 继续标识原始项目。每次变更都是服务通过同一个私有入口写出的 `workspace-root/change`，它写明完整状态：`cwd`、可选的 `environment`（后续工具调用所针对的工具环境及其目录），以及可选的 `envProfile`（跟随的已保存环境及其其余目录）。目录折叠只读取 `cwd`；另有 `workingDirectoryEnvironment` 投影折叠该选择供 `environment(session)` 读取，并向打开的 Session 的客户端视图提供同一个值；仅宿主可见的 `envProfile` 投影折叠跟随的环境，供 `envProfile(session)` 读取。移动不写 `environment`，因此会选择本地环境，并原样带上已记录的 `envProfile`。其他插件为模型上下文注册的目录存在服务按 Session 保存的映射里，不在日志中。折叠忽略早期版本存储的 `working-directory/change` 事件，现在没有写入方，因此模型曾选择的目录永远不会成为工作区。每个 Session 的变更串行执行，通过文件系统 provider 验证，并检查取消状态与 Agent 生命周期，提交事件后排入用户上下文通知。若提交后通知入队失败，操作仍返回已提交的目录并记录警告；下一次请求或恢复仍会收到必需的目录上下文。提示词组装在发布必需的上下文条目前验证当前目录。已有进程与沙箱授权继续由各自的服务拥有。[服务实现](src/index.ts) 定义 API。失败均为 `WorkingDirectoryError`：路径为空或格式错误时为 `WORKING_DIRECTORY_INVALID`，请求切换到不存在的目录时为 `WORKING_DIRECTORY_NOT_FOUND`，当前目录与原始项目都不存在或服务已释放时为 `WORKING_DIRECTORY_UNAVAILABLE`。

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

### 工作目录上下文

#### 模型可见内容

当前值为 `Current working directory: <JSON-quoted absolute path>.` 有其余目录为该 Session 注册时，同一行后面接着 `Other directories of this session: <JSON array of absolute paths>.`，按注册顺序排列且不重复。每次已提交的目录变更（包括自动恢复）都会尝试通过普通 Agent 收件箱排入用户上下文通知；其余目录的变化不排入通知。取消或销毁可能丢弃尚未进入请求的通知；持久化目录仍可供下一次请求使用。目录上下文不进入系统提示词，即使可选运行时上下文被禁用，也仍然保留。

#### Token 影响

初始快照与变更值增加用户上下文 token；未变化的快照不会重复。

#### KV Cache 影响

目录变更追加上下文，不替换稳定的系统提示词前缀。目录变化、恢复或其余目录集合的变化会在保留的历史之后生成新上下文；没有其余目录的 Session 渲染的文本与之前相同。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **已存储的目录变更** — 早期版本存储的 Session 在原始项目中恢复，即使它进入过工作树或模型切换过目录。`enter_worktree` 或其他 Host 移动可以让它回到工作树。
- **原始项目缺失** — 当前目录与原始项目均不可用时，提示词组装会拒绝每个模型轮次，包括纯聊天轮次。服务不会另选或重建仓库。请先恢复原始目录，或通过 SDK 的 `setWorkingDirectory`（Python 中为 `set_working_directory`）或 `ctx.workingDirectory.set` 选择现有的绝对目录，再重试。已有 shell 保留各自进程的目录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护工作上下文 — 点击展开</summary>

无。

</details>
