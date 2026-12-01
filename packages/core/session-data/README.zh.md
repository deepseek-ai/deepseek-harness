---
description: "面向包作者的会话数据层：单个 Session 的头部、继承切点与事件日志的只读视图和可写视图，以及创建、打开它们所用的抽象 ctx.sessionData 服务。"
kind: "package-library"
---

# @deepseek-ai/dsh-session-data

[English](README.md) | 中文

## 概述

`dsh-session-data` 定义 `ReadonlySessionData` 与 `SessionData`：单个 Session 的头部、继承切点与事件日志，以及存储已追加事件的写句柄。`SessionDataService` 是抽象的 `ctx.sessionData` 服务，由实现方创建新数据、打开已存储的数据。本包还提供经过校验的内存日志所使用的数组实现，并通过模块增强为 `Session` 与 `SessionStore` 接口贡献 `readonlyView` 与 `prepareFromData`。它是库而非插件：服务由 `dsh-session-data-persisted` 这类持久化 provider 提供。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

从包根导入类型与纯辅助函数；挂载 provider 是组合的职责。

```ts
import { SessionDataService } from '@deepseek-ai/dsh-session-data'
import type { ReadonlySessionData, SessionData } from '@deepseek-ai/dsh-session-data'
```

`ctx.sessionData.create(header, options)` 返回尚未构建任何 Session 的可写 `SessionData`；`ctx.sessionData.open(id, options)` 对以写入方式恢复的已存储 Session 返回可写数据，对读取返回 `ReadonlySessionData` 快照。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

| 文件 | 职责 |
|---|---|
| [`src/data.ts`](src/data.ts) | 数据接口、服务定义、`Context.sessionData` 声明、错误码 |
| [`src/data-array.ts`](src/data-array.ts) | `ReadonlyArraySessionData`、`ArraySessionData` 与转发的只读视图 |
| [`src/augment.ts`](src/augment.ts) | 贡献 `Session.readonlyView` 与 `SessionStore.prepareFromData` 的模块增强 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`dsh-session`](../session/README.zh.md) — 数据所承载的事件、头部与接口定义。
- [`dsh-session-store`](../session-store/README.zh.md) — 构建在这些数据之上的 `Session` 与 `ctx.sessions`。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
