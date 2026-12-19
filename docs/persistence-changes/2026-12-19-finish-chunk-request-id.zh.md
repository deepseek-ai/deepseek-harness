---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-19-finish-chunk-request-id

[English](2026-12-19-finish-chunk-request-id.md) | 中文

## 概述

给嵌在 `assistant/message` 和 `assistant/attempt` 里的 `finish` 流块增加可选的 `requestId`：服务端为一次成功响应分配的标识，供排查问题使用。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-19-finish-chunk-request-id
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "bad4a4e890f2797fe9d7ba88fefd7e1b1cb921cf1e9b89f788167dd9bed4c83f"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "2f83d814bc330fb2e6c2a907f7426c58d1f9031dc2da5443d87bba9b8ce1bc7b"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效；缺少 `requestId` 表示适配器没有报告标识。没有读者依据该字段改变行为：请求组装、回放、恢复和投影都不读取它。旧版本读者把它当作不透明数据保留，因为 `expandAssistantStream` 只检查原始 `chunk` 记录的键，不检查其中流块的键，而 `BlockAssembler` 只从 finish 流块读取 `reason` 和 `replayState`。本次变更没有修改这两个读者。失败的响应仍把标识记在已有的 `reason.failure.requestId`。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/llm/llm/tests/assistant-stream.spec.ts packages/llm/llm-deepseek/tests/adapter.spec.ts packages/session/session-persistence-jsonl/tests/jsonl.spec.ts：285 个测试通过。其中包括：带 `requestId` 的 finish 流块原样通过 `AssistantStreamAccumulator` 和 `expandAssistantStream`；JSONL 会话里 `assistant/message` 的 finish 流块在进程重启后读回时保留 `requestId`；一次 Agent 回合写入日志的 finish 流块带有响应头的值。

<a id="dev-note"></a>
## 开发备注

无。
