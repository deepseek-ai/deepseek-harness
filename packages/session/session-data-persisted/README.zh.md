---
description: "面向组合与维护者的持久化 SessionData 服务说明，用于创建、打开、fork 或调试由已挂载会话持久化后端存储的内存 Session 日志。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-data-persisted

[English](README.md) | 中文

## 概述

`dsh-session-data-persisted` 让 agent（智能体）创建新 Session、以写入方式恢复已存储 Session、以快照方式读取已存储 Session，并以完整继承日志启动 fork 子会话。每个打开的 Session 都把事件保留在内存中，由已挂载的会话持久化后端存储。没有后端时，创建的 Session 仅留在内存中，每次打开都报告 `SessionPersistenceNotFoundError`。每个创建或恢复 agent 的组合都应选择本包；随产品交付的 base 与 SDK bundle 会挂载它。主要代价是每个打开的 Session 在内存中持有一份完整日志。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在会话存储与持久化后端旁挂载本服务。Agent 工厂与 Session 读取方通过 `ctx.sessionData` 访问它。

### 何时选择

只要组合挂载了注入 `sessionData` 的 Agent 循环，就选择本包。它是 [`dsh-session-data`](../../core/session-data/README.zh.md) 中 `SessionDataService` 定义的随产品交付提供方。不需要存储的 AgentLoop 测试可以改为挂载 [`dsh-agent-loop-testkit`](../../test-support/agent-loop-testkit/README.zh.md) 的 `MemorySessionDataService`。

### 最小配置

```yaml
- name: '@deepseek-ai/dsh-session-store'
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: /absolute/path/to/session-logs
- name: '@deepseek-ai/dsh-session-data-persisted'
```

本服务没有配置字段。它不注入 `sessionPersistence`：每次 `create` 与 `open` 调用都在调用时于服务所在的隔离域中解析 `ctx.sessionPersistence`。因此后端可以加载、卸载或重载而无需重载本服务；没有挂载后端时创建的数据仅留在内存中。

### 创建 Session 数据

`create(header, options)` 校验 header、seed 与继承切点，而 `create(id, meta, options)` 先构建 header；两种形式随后都向已挂载后端申请写句柄。普通创建不向后端传递事件；数据在首次 `flush()` 时写入其 seed 以及 Session 进入 Store 之前追加的事件。fork 子会话（存在 `parentSource`）会追加继承标记，使用 Store 的消息投影通过 surface 回放，并把父前缀之后的事件作为 fork continuation 交给后端，因此无效的 fork 日志在存储任何内容之前就会失败，而后端从父会话的已存储日志取得继承前缀。服务在创建期间将 `signal` 转交给后端。没有后端时，`create` 返回同一个数据类，但不带写句柄；其 `flush()` 与 `close()` 不做任何事。

`create`、`fork` 和 `open(id, { mode: 'write', signal })` 遵循[等待写句柄时的取消规则](../../core/session-data/README.zh.md#use-this-package)。若后端在取消后才返回写句柄，服务会直接关闭句柄，不再读取日志。

### 打开已存储的 Session 数据

`open(id, { mode: 'write' })` 获取后端写句柄，读取完整的已存储日志，并用合成结束事件关闭中断的最后一轮。它在返回前存储这些结束事件，因此返回的数据已与存储一致。数据在 `close()` 前拥有该句柄；`close()` 是幂等的，`flush()` 与 `close()` 按调用顺序运行，因此失败的 flush 不会阻塞之后的 close。读取或修复失败会释放句柄，并以原始错误拒绝。

`open(id, { mode: 'read' })` 读取完整的已存储日志，在返回前释放读句柄，并把中断轮次的结束事件仅保留在内存中；读取方从不写入存储。结果是只读快照（`ReadonlyPersistedSessionData`），其 `persistedEventCount` 只统计已存储事件，其 `append` 以 `SESSION_DATA_READONLY` 拒绝。未通过 Session 校验的已存储日志以 `SESSION_DATA_CORRUPT` 拒绝，并携带校验消息与原因。挂载了 `ctx.sessionProjectionCache` 时，读打开会用身份与所打开数据匹配的行（`checkpointRowsFor`）播种该数据的 State Map，并把每个播种的 key 折叠到日志末尾以校验其行；被已注册的 `stateVersion`、`stateSchema` 或转移函数拒绝的行会被丢弃，该 key 在首次读取时从 `init` 折叠。打开绝不因某一行而抛错。`getStatesFromCache(header, keys?, options?)` 解码缓存为某个 header 接受的行（`checkpointRowsForHeader`），不运行转移函数、不打开日志；`options.acceptLowerFormatVersion: true` 也接受更低 Session 格式版本写下的记录，更高的永远不接受。

没有挂载后端或后端报告 Session 不存在时，两种模式都以 `dsh-session-persistence` 的 `SessionPersistenceNotFoundError` 拒绝。后端抛出的错误原样传出。

### 对 Session 数据执行 fork

创建和打开得到的数据，无论可写还是只读，都在整个生命周期内绑定创建或打开它的那个 `sessionData` 服务实例，之后挂载的服务永远不会接管这份数据。`fork` 经该绑定服务的 `create` 进入，子数据绑定同一个实例。实例随其插件卸载或 restart 而过期：此后 `create` 与 `open` 在触及存储之前就以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝，因此绑定过期实例的数据的 fork 会被拒绝且不写入任何存储，正如该 Session 的持久化已损坏时那样；要再次 fork 旧 Session，通过当前服务重新打开它即可。检查先于存储，因此已写入存储的内容永远不会缺少它的数据。状态读取经基类服务持有的 State Map：对本服务的任意数据调用 `getState(key)` 读取已注册 key 的 cell，读打开可能已从投影缓存播种了它。

`fork(childId, { at, meta?, signal? })` 通过绑定的 `sessionData` 服务的 `create` 创建可写的子数据，以本 Session 为父来源，以事件 `[0..at]` 为继承前缀。共享的父前缀止于 `at + 1`，即子数据的 `inheritedEventCount`。`at` 不是该数据的已存储事件时，fork 以 `SessionForkError`（错误码 `INVALID_BOUNDARY`）拒绝，这包括位于或超过 `persistedEventCount` 的切点：为读取而打开的数据在那里持有存储中没有的中断轮次结束事件；绑定的服务已过期时，在触及存储之前以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释本服务如何与存储分工；可观察行为已在[使用本包](#use-this-package)中说明。

### 设计理念

本服务建立在 `dsh-session-data` 的数组支撑 Session 数据之上。`ReadonlyPersistedSessionData` 包含全部持久化数据行为：绑定的 `sessionData` 服务、一个可选的自有持久化写句柄及该句柄已存储事件的计数、为读取而打开的数据的 `persistedEventCount`，以及对 `fork` 的覆写，因为 fork 经绑定的 `sessionData` 服务进行。`flush()` 追加尚未存储的后缀，一个串行队列为 `flush()` 与 `close()` 排序；没有句柄时两者都不做任何事。继承来的 `writable` 标志区分两种实例：`create` 和写打开返回的 `PersistedSessionData` 只置位该标志。崩溃修复在存储之上运行：后端返回物理有效的日志，本服务添加中断轮次的结束事件。Agent 循环把 Session 放入 Store 之后，后端的 `session/event` 监听器按 Session id 把实时事件路由到同一个写句柄，因此 `flush()` 只覆盖该时刻之前追加的事件。`create` 与 `open` 在触及存储之前先拒绝过期实例，之后再构造绑定服务自身的数据，因此存储创建句柄期间卸载的服务仍会收到它的数据。

`ReadonlyPersistedSessionData` 与 `PersistedSessionData` 定义在 [`src/data.ts`](src/data.ts)，实现或测试可从 `@deepseek-ai/dsh-session-data-persisted/src/data.ts` 子路径导入。插件根入口只导出 `PersistedSessionDataService`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`PersistedSessionDataService`、创建与两种打开模式 |
| [`src/data.ts`](src/data.ts) | `ReadonlyPersistedSessionData` 及其可写子类 `PersistedSessionData`：内存日志，支持 fork，带一个可选的自有写句柄，按序 flush 与 close |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级约定不够用时阅读以下页面。它们从 Session 数据接口延伸到其所访问的存储。

- [Session 数据包](../../core/session-data/README.zh.md)——Session 数据接口、服务定义、增量状态求值与按事件 fork。
- [会话持久化 seam](../session-persistence/README.zh.md)——本服务打开的写句柄与读句柄。
- [JSONL 后端](../session-persistence-jsonl/README.zh.md)——随产品交付的后端、其延迟物化与实时事件路由。
- [会话持久化子系统](../../../docs/subsystems/persistence.zh.md)——后端无关的存储语义。
- [Agent 循环测试工具包](../../test-support/agent-loop-testkit/README.zh.md)——供 AgentLoop 测试使用的非持久服务。

-----

<a id="model-experience"></a>
## 模型体验

通过 `dsh-session` 定义的中断轮次结束事件间接影响；写入打开会存储这些事件，读取打开则仅在内存中添加它们。

#### KV Cache 影响

本身无影响；结束事件追加在已存储历史之后，因此可复用请求前缀保持不变。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明本服务尚未负责的内容。它们是当前包约束，不是任务积压。

- **实时事件经由后端而非数据到达存储**——Session 进入 Store 后，持久化后端的 `session/event` 监听器存储每个已提交事件；`flush()` 只写入该时刻之前追加的事件。
- **每个打开的 Session 在内存中持有完整日志**——两种打开模式都在返回前读取整个已存储日志。
- **仅内存数据无法再次打开**——没有后端时，即使是本服务创建的 Session，`open` 也报告 `SessionPersistenceNotFoundError`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
