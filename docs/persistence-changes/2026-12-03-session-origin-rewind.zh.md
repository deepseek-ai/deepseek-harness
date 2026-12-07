---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-session-origin-rewind

[English](2026-12-03-session-origin-rewind.md) | 中文

## 概述

新增 Session origin `rewind`：撤回消息后接替来源的子会话。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-session-origin-rewind
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-11-20-side-session-origin"
    after: "4fe7052c7eb901c4ea3ac607088bba874a6521c73150e59666aa78ee14246f62"
    decision: same-version
  - root: "SessionHeader"
    previous: "2026-11-20-side-session-origin"
    after: "41f2693ae216fdad8259fc0752d88d462a2d2de6f445fcf3694f6f8596d9b2c3"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：`subagent` 和 `side` 含义不变，只有回退插件会在 `parentSession` 指向来源的子会话上写 `rewind`。本版本的读者把这样的子会话当作普通 Session 列出；它指向的来源在回退时被归档。早期版本的格式 v4 校验只接受 `subagent` 和 `side`，会拒绝带该值的头部，因此不会误读子会话；冻结的 v2 头部编解码器看不到该值，v4 编解码器像拆分 `side` 一样把它拆出。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/session/session-format-v3-to-v4 packages/session/session-persistence-jsonl/tests/jsonl.spec.ts packages/session/session-persistence-sqlite/tests/codec.spec.ts packages/core/session-store/tests/session.spec.ts packages/core/session packages/experimental/client-ui-rewind：v4 往返、jsonl 与 sqlite 头部编解码、Session store 与回退用例通过。

<a id="dev-note"></a>
## 开发备注

无。
