---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-25-latest-reminder-source

[English](2026-11-25-latest-reminder-source.md) | 中文

## 概述

记录聊天模式在用户输入之后追加的日期、星期、平台和语言一行。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-25-latest-reminder-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-session-auto-resume-source"
    after: "bbaf3b547acc57b787877577452902595597d28b2ca824c5efdbe2a3378143ce"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "25e87e1ff1fa7068e6cee2eeb4ad2ed7b11d3b3b6dd37995642069e7118c5905"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-session-auto-resume-source"
    after: "72bf31bd7313c210b3a33cfcb67eaebc912d6657c828adf841a8e3d5bdb3f825"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "a0a395e3c04af9f7587cfeb37edfaa8a3ec83fd8d61b16b23adaf066557d9409"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

latest-reminder 来源新增一个判别变体，不改变已有消息载荷。已发布的 V4 读取方保留未知生产方的来源元数据和消息内容；当前读取方继续接受已有来源。这一行是建议性的 user 角色上下文，使用 time-context 已在使用的快照形式，不是新的控制事件，因此 Session 格式版本保持不变。

<a id="verification"></a>
## 验证

latest-reminder 的单元测试和 headless Loader 测试覆盖所记录的来源与文本：14 个单元测试和 1 个组合测试通过。chat-preset Web 快照重放了一个含有该记录的 Session：3 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
