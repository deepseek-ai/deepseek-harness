---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-27-persistent-shell-reset

[English](2026-11-27-persistent-shell-reset.md) | 中文

## 概述

为 shell 状态丢失提醒新增 persistent-bash-reset 和 persistent-pwsh-reset 两种消息来源。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-persistent-shell-reset
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-19-plugin-reference-source"
    after: "2829e907ed45d6753cd28e7777f55cbd848e684a6392a4a9d3043862031e9584"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-19-plugin-reference-source"
    after: "989e4d667f668d91fffce859793af2b5bce189ebca85618b8e4100ca60f01fdd"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-19-plugin-reference-source"
    after: "e042c5a50337c398312b1a827f1dde3f5eaf0ee586aa9f5d9e7140a5f98f840b"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-19-plugin-reference-source"
    after: "619a6249d48fa2429f18c9d2d0fda024029826b719b362c747bbb49aeb7fa30a"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

V4 用户消息仍包含文本块和非空来源标识。旧版 V4 读取器保留未知生产者的来源标识并传递文本。当前读取器仍可读取没有这类提醒的旧日志。PTC 沿用 ptc-mode 来源。

<a id="verification"></a>
## 验证

agent-loop/tests/resume.spec.ts 的冷恢复与派生会话测试检查了通过 JSONL 持久化的 Agent 循环送入模型的消息来源与文本。

<a id="dev-note"></a>
## 开发备注

无。
