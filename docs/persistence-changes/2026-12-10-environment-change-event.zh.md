---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-10-environment-change-event

[English](2026-12-10-environment-change-event.md) | 中文

## 概述

新增 `environment/change` 事件，按 id 写明会话跟随的已保存环境。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-10-environment-change-event
baseline: false
changes:
  - root: "event:environment/change"
    previous: null
    after: "720aefd2d82ed70bd3a7093188afe277772270dfebdf9b7fe7d4b01403965fda"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

这是新事件，已存储的记录都不变：`workspace-root/change` 的字段及其含义保持原样。日志里没有 `environment/change` 的会话不跟随任何已保存环境，也没有其余目录，更早的日志都按这个含义读取。这个事件读取时是必需的，没有标记为可忽略。不认识这个类型的读取方会拒绝整个日志，而不是丢掉这条记录：按 0.2.3-alpha.4 版本的源码（本记录没有实际运行它），`validateStoredEvents` 会拒绝含有未知事件类型的日志，所以该版本打不开日志里含有这个事件的会话。事件只携带环境的 id。环境的目录留在 `workspace` 存储域里，读取方在那里找不到这个环境时不给会话任何其余目录，这不会扩大会话可以写入的范围。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/session/session-environment：47 个测试通过，其中包括从整份日志读出的记录与从检查点加其后事件读出的记录相同、属于某个工作区的 Session 在一轮的第一步记下环境、子 Agent 的 Session 记下创建者日志里写明的环境、没有这个事件的 Session 不跟随环境，以及环境已不在注册表里的 Session 保留记录但没有其余目录。声明移到 `@deepseek-ai/dsh-session-environment` 之后，`pnpm --silent run verify-persistence-changes --json` 报告的摘要值不变。

<a id="dev-note"></a>
## 开发备注

无。
