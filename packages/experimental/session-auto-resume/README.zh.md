---
description: "继续被 Host 重启中断的会话：正常重启后继续，反复崩溃时先询问，并在 Web 恢复卡片中报告进度。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-session-auto-resume

[English](README.md) | 中文

## 概述

继续被 Host 重启或崩溃中断的会话。启用这个可选 bundle 后，Host 会为每个正在运行回合的普通会话做标记。下次启动时，它恢复每个被中断的会话并发送一条记入日志的继续消息；如果上一次 Host 进程启动后很快就退出（反复崩溃重启时就是这样），它会把这些会话列在 Web 恢复卡片中，等待你决定。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在 GUI 中打开插件页，点击“更多”进入“实验性插件”，打开“会话续跑”。安装包默认附带该 bundle 但处于关闭状态；“更多”列表中 bundle 的展示与启用方式见[插件管理页面](../../client/ui-plugin-manager/README.zh.md#use-this-package)。只有 bundle 打开期间会话才会被标记，因此打开时已经在运行的会话不会被继续。关闭后卡片移除、不再标记；已存储的标记和报告保留到下次打开。如果安装过树外插件 `@turtle1999/session-auto-resume`，请先关闭它：两者注册同一个 `sessionAutoResume` 服务，并打开同一个 `session_auto_resume` 存储域。

该 bundle 插入一个 Host 行，显式组合也可以直接挂载：

```yaml
- id: session-auto-resume
  name: '@deepseek-ai/dsh-session-auto-resume'
```

Host 半包注入 `agents`、`sessions`、`storageDomain`、`sessionController`、`sessionProjections` 和 `typert`。浏览器半包注入 `remote`、`remoteAccess`、`slots`、`locale` 和 `uiWorkspace`，只在 Peer 可以调用 `sessionAutoResume/watch` 时把卡片注册到整个窗口的 `shell.overlay` 列表插槽；除非 Remote 访问策略授权，只有 owner 可以调用。

### 配置

profile patch 会替换该行的整个 `config`；省略的字段取默认值。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `policy` | `resume` | 上一次 Host 进程已稳定运行时，如何处理被中断的会话：`resume`、`ask` 或 `off`。 |
| `unsettledPolicy` | `ask` | 上一次 Host 进程在稳定前就退出时的同一选择。 |
| `settleMs` | `60000` | 启动后以及最近一次恢复开始后经过多少毫秒，进程才算稳定。 |
| `concurrency` | `2` | 同时恢复的会话数上限；恢复后的会话随后并行运行各自的回合。 |
| `selectionLimit` | `10` | 卡片逐个列出的待决定会话数上限；超过时只提供“全部继续”和“全部不继续”。 |

`resume` 恢复会话并发送继续消息。`ask` 把会话列在卡片中，直到用户继续或放弃。`off` 在启动时忘记它。要手动终止重启循环，可把两个策略都设为 `off`，或关闭此 bundle。

### 哪些会话会被继续

启动时，服务不读取日志，直接对每个已标记会话应用策略，并以其标记记录的标题列出它。subagent 会话从不被标记，因为由其父 agent 决定是否重新委派。恢复会话时，只有当它最后一个回合从未结束、以 `interrupted` 结束或因 Agent 释放而取消时，服务才继续它；最后一个回合已完成、失败、受阻或被用户取消的会话会被忘记，不发送消息，并离开卡片。仍在本进程中运行的会话（例如本插件重新加载后）保留标记并被跳过。在 `ask` 下列出但未决定的会话，下次启动时会再次询问，即使上一次运行已稳定，除非所选策略为 `off`。如果有人先在会话中开始了回合，该会话离开卡片，也不会收到消息。

### 恢复卡片

卡片位于窗口右上角、标题栏下方。它询问要继续哪些待决定的会话：所有会话默认勾选，有两个及以上会话时显示“全选”，部分取消勾选时显示混合状态，“继续所选”忘记未勾选的会话，“全部不继续”忘记全部会话。之后卡片在会话继续期间显示进度条，并显示每个会话的状态；恢复失败时显示原因，对会话控制器的 `session/agent-busy`、`session/writer-held` 代码显示本地化说明，持久化未确认继续消息的已继续会话会注明消息可能未保存。做出决定后，焦点移到进度标题或卡片；决定后没有可显示的内容时，卡片关闭。每次重启的结果都保留到用户关闭：Host 存储每次运行中已继续和失败的会话，因此刷新页面或再次重启 Host 后报告仍在，较早的报告显示为单独的“…重启后的恢复”区块，各有自己的“关闭”。点击会话会打开它。长列表在卡片内滚动，窗口较矮时只有列表缩小；窗口宽度小于 480 px 时卡片横跨窗口。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

### 模块

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `SessionAutoResume`、其 `Config`、`session/event` 观察者、启动扫描、恢复队列，以及 `@Remote watch()` / `decide()` |
| [`src/domain.ts`](src/domain.ts) | `session_auto_resume` 存储域、仅限 Host 的 `sessionAutoResumeTurn` 会话投影、`wasInterrupted()` 和继续消息文本 |
| [`src/types.ts`](src/types.ts) | `sessionAutoResume` 命名空间的传输类型 |
| [`src/client/`](src/client/index.ts) | 带退避的视图流、恢复卡片和本地化词典 |
| [`cordis.patch.yml`](cordis.patch.yml) | 可选 bundle 行 |

### 标记与稳定标志

`session_auto_resume` 存储域有一张 `running` 表，为每个最近回合已开始的普通会话保存一个标记；除 Agent 释放外，任何原因的 `turn/end` 都会删除它。标记带有回合开始时会话的 `title`，并随之后的 `session/title` 事件更新；`awaitingDecision: true` 保留一个待决定的 `ask` 会话。全局 `settled` 标志在启动时以及每次恢复开始时写为 `false`，恢复开始的时刻在会话已加载并确认被中断之后、发送继续消息之前；这次写入失败的恢复会报告失败并保留标记。该标志在 `settleMs` 内没有新的恢复后写为 `true`。所有写入都发生在 Host 运行期间，服务停止后不再写入，因为 Host 关闭时会并发释放插件，存储可能先关闭。出于同样原因，正常停止常常让日志缺少 `turn/end`，所以日志无法区分正常停止和崩溃；稳定标志承担这项区分。`runs` 表保存每次 Host 运行中已结束的条目，直到用户关闭该运行的报告。

### 恢复

恢复在没有发起者的情况下通过 `sessionController.resolveAgent()` 进行，因此会话保留其 preset，agent-loop 的恢复会关闭被中断的回合，并为每个未完成的工具调用写入错误结果。随后服务读取已加载会话的 `sessionAutoResumeTurn` 投影，这是一个仅限 Host、大小固定的状态，保存最近回合边界的类别和最新标题；如果最近回合不是被中断的，服务忘记标记，不发送消息。否则服务调用 `followup()` 发送继续消息，并等待 `sessions.flush()`。如果持久化没有确认这次写入或写入抛出异常，消息已经排队，其回合照常运行，因此该条目仍算作已继续，带有 `errorCode: SESSION_AUTO_RESUME_UNFLUSHED`，并保留标记，由该回合自身的事件更新。服务正在停止、有人已开始回合或 Agent 正在运行时，不发送消息。已不存在的会话（`session/not-found`）会被忘记，不产生报告条目。其他失败会记入日志、连同代码显示，并忘记标记；`session/writer-held` 例外，其标记留给持有写入权的进程。同时最多运行 `concurrency` 个恢复。启动时的写入失败会使插件启动失败，存储域由服务的清理流程关闭。

### Remote 命名空间

`watch` 流式发送完整的 `{ previousRun, selectionLimit, items, earlierRuns }` 帧，合并连续变化；每个条目有 `sessionId`、可选的 `title`、`status`（`awaiting-decision`、`queued`、`resuming`、`resumed`、`failed`），失败时有 `error` 和可选的 `errorCode`。服务停止时流结束；浏览器随即隐藏卡片，并在退避后重新打开流，退避从 1 秒开始，每次翻倍，最长 30 秒。`decide({ resume, dismiss, acknowledge? })` 把待决定的会话加入队列，忘记被放弃的待决定会话，从本次运行的报告中移除被关闭的已结束条目，并删除被确认的较早报告；处于其他状态的 id 会被忽略。卡片从下一帧获取效果，调用失败时重新启用其控件。

</details>

-----

<a id="model-experience"></a>
## 模型体验

### 继续请求

#### 模型看到的内容

服务继续的每个会话，在 agent-loop 恢复关闭被中断的回合并为其未完成的工具调用写入错误结果后，收到一条来源为 `{ kind: 'session-auto-resume' }` 的 `user/message`。Web 对话界面把它显示为标题为“收到执行请求”的通用回合触发行。

##### 继续消息

```markdown
The Harness was restarted while you were working in this session. The user wants you to continue the previous work. Review the conversation, check the outcome of any interrupted tool calls before repeating them, and continue from where you stopped. Subagents that were running were interrupted too and will not reply on their own; continue them or delegate again if you still need their results.
```

#### Token 影响

这条消息为恢复的会话增加约 80 个输入 token，并开始一个新回合，该回合的请求像其他回合一样发送全部保留的历史。

#### KV Cache 影响

这条消息追加在已有历史之后，前缀仍可复用；如果配置发生变化，恢复后的 Agent 的系统提示和工具可能与被中断的进程不同，从该处起复用失效。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **停止不会结束工作**——在 `policy: resume` 下，停止 Host 并不会结束被中断的工作：下次启动时会继续。如需每次重启都确认，请使用 `policy: ask`。
- **运行期间的释放**——Host 继续运行时，因 Agent 被释放（例如配置重新加载）而取消的回合，会在下一次服务启动时继续：Host 启动或本插件重新加载。
- **稳定后崩溃视为稳定**——进程在启动和最近一次恢复后运行超过 `settleMs` 再崩溃，会被视为已稳定。
- **每个主目录一个 Host**——共享同一 DSH 主目录的进程共享标记和稳定标志。恢复另一进程正在运行的会话会以 `session/writer-held` 失败，标记保留。
- **过期标记进入卡片**——回合完成时未被删除的标记（例如因为 Host 先停止），在 `ask` 下会像被中断的会话一样列出；用户选择继续或不继续它时，或在 `resume` 下恢复时，它都会被忘记，且不发送任何消息。已不存在的会话的标记在恢复时被忘记。
- **最后时刻未标记**——崩溃前一刻才开始的回合可能还没有持久化的标记，不会被继续。恢复失败后不会重试。
- **英文诊断**——没有本地化代码的失败会在“无法继续：”后显示 Host 的英文消息。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

`tests/service.host.spec.ts` 针对真实的会话、会话投影、Agent 和存储服务，以脚本化的恢复覆盖标记、稳定标志、分类、决定、报告、恢复失败和启动失败；`tests/composition.host.spec.ts` 通过 profile 补丁路径和 Loader 组合随包发布的 `cordis.patch.yml`，在真实存储、会话持久化与投影、生产会话控制器以及生产 agent loop 上跨越两次 Host 运行，包括崩溃后缺少 `turn/end` 的存储日志；`tests/*.client.spec.*` 覆盖卡片和浏览器挂载。keyless Web 快照 `snapshots/web/session-auto-resume/`（驱动为 `apps/web/tests/session-auto-resume.e2e.ts`）写入一个因 Agent 释放而结束的回合及其带标题的标记，在运行中打开 bundle，并回放继续回合；其模型回复是编写的（`recording: authored`），因为该场景检查的是继续请求而不是回复。继续消息对模型可见：修改时须同时更新模型体验一节和组合测试。

</details>
