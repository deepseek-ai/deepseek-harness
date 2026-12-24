---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-23-max-tokens-lowered-cap

[English](2026-12-23-max-tokens-lowered-cap.md) | 中文

## 概述

嵌在 `assistant/message` 和 `assistant/attempt` 里的 `finish` 流块，其 `max-tokens` 结束原因增加可选的 `maxTokens`：`LlmRuntime` 为放进上下文窗口而把输出上限调低到请求上限以下时，适配器实际收到的上限。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-23-max-tokens-lowered-cap
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-12-21-response-identifiers"
    after: "da51ffeeb2a2483f3e24ff6726ae23944b3a69b347a1da59f607531e50977b6d"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-12-21-response-identifiers"
    after: "774afd28977b7a34f1e7265a0b110bf8dd287e8b699d05109e6552e11ed378e3"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效。缺少该值表示适配器收到的是请求自身的上限，或者写入该记录的版本不报告调低后的上限。没有任何读取方从日志里的这个字段推导行为：请求组装、回放、恢复和投影都不读取它，`dsh-compaction-basic` 只从刚结束的那次尝试的实时 `agent/request-finish` 负载里读取它。旧读取方把它当作不透明数据保留：`expandAssistantStream` 原样返回原始 `chunk` 记录里的流块，agent loop 和压缩摘要器只读取 `max-tokens` 原因的 `kind`。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/llm/llm/tests/output-cap.spec.ts packages/llm/llm/tests/assistant-stream.spec.ts packages/compaction/compaction-basic/tests/compaction-loop-repro.spec.ts：67 个测试通过。其中包括：在调低后的上限处被截断的回复，其结束原因带有该上限；在请求自身上限处被截断的回复，其原因不带该字段；一次 Agent 轮次写入日志的 `assistant/attempt` 保留了调低后的上限。pnpm run test:snapshot snapshots/session/headless.snapshot.ts -t 'compaction-reply-cut'：1 个测试通过；回放会话的 JSONL 日志里有结束原因带调低后上限的 `assistant/attempt`。

<a id="dev-note"></a>
## 开发备注

无。
