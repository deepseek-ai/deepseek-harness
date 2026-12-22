---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-response-identifiers

[English](2026-12-21-response-identifiers.md) | 中文

## 概述

增加服务端响应的两个可选诊断标识：嵌在 `assistant/message` 和 `assistant/attempt` 里的 `finish` 流块增加 `requestId` 与 `traceId`；`LlmFailure` 在已有的 `requestId` 旁增加 `traceId`，`assistant/attempt`、`llm/retry` 和 `turn/end` 都内嵌它。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-response-identifiers
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "23d537089d6cc315bd5ee0ee532a99072cb6a4f8728a7d4abead9e0e7e4880c1"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "a764f7e0d1ec4f5976d823f10586589b3333a58106895baab7b2df00a562b318"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-09-14-image-offload"
    after: "1855eaeee43a00e9b1a410e91a535e7ec29109ff18326a790afb60054effdfb1"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-09-16-session-format-v4"
    after: "ef3b6ebfc589a99b177cb7f396e4c71ebcb7387afb773699f65301713507e191"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效。缺少某个标识表示日志没有记录它：响应没有携带，或写入该记录的版本不为这类响应记录标识。两个标识可以只出现一个。没有读者依据这些字段改变行为：请求组装、回放、恢复、重试决策和投影都不读取它们。旧版本读者把它们当作不透明数据保留：`expandAssistantStream` 只检查原始 `chunk` 记录的键，不检查其中流块的键；`BlockAssembler` 只从 finish 流块读取 `reason` 和 `replayState`；当前格式没有读者检查 failure 的键。旧版本的 `LlmError.fromFailure` 在重新抛出的运行时错误里丢掉不认识的 `traceId`，已存储的记录不变。本次变更没有修改这些读者。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/llm/llm/tests/assistant-stream.spec.ts packages/llm/llm/tests/adapter-failure.spec.ts packages/llm/llm-deepseek/tests/adapter.spec.ts packages/session/session-persistence-jsonl/tests/jsonl.spec.ts：295 个测试通过。其中包括：带两个标识的 finish 流块原样通过 `AssistantStreamAccumulator` 和 `expandAssistantStream`；JSONL 会话里 `assistant/message` 的 finish 流块、`assistant/attempt` 的 failure 和 `turn/end` 的 failure 在进程重启后读回时保留两个标识；一次 Agent 回合写入日志的 finish 流块带有两个响应头的值。

<a id="dev-note"></a>
## 开发备注

无。
