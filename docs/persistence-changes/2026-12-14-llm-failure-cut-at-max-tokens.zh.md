---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-14-llm-failure-cut-at-max-tokens

[English](2026-12-14-llm-failure-cut-at-max-tokens.md) | 中文

## 概述

为 `LlmFailure` 新增可选的 `cutAtMaxTokens`：为放进上下文窗口而把请求的 `maxTokens` 调低后，回复停止时所在的输出上限。该类型内嵌于 `assistant/attempt`、`assistant/message`、`llm/retry` 与 `turn/end`。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-14-llm-failure-cut-at-max-tokens
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-12-21-response-identifiers"
    after: "50b8134eec3b65e0ba2019dc3c6b1c7018ae741f279488a6dc6aded3d3db681c"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-12-21-response-identifiers"
    after: "c14c15d805ec007335af086462410230631e030b3b2f560f2780b83697e94fb9"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-12-21-response-identifiers"
    after: "0a42636a3ba23eefc2c4a86eb70bbfd2b47be11ca9db949628b29e3ccff8a929"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-12-21-response-identifiers"
    after: "0bce7a39beb36e75a3b335eafdb325dcdfe9a81824bc172d3d263f816a63ce7f"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：此前写入的失败以及提供方报告的失败都没有这个属性。没有读取方从日志中的值推导消息、surface 或重试决定；compaction-basic 只从正在运行的步骤的失败中读取它。忽略它的旧读取方看到的是一次带现有 code `CONTEXT_WINDOW_EXCEEDED` 的失败尝试，并回放出相同的 surface。它的 `tokenUsage` 总量不含被截断尝试的用量，因为它用下一次尝试的样本替换已结束尝试的样本；该总量是展示数据，不进入任何请求。

<a id="verification"></a>
## 验证

对 compaction-basic 的循环与单元 spec、token-meter 的两个用量 spec 以及 llm service spec 运行 vitest run：5 个文件、393 个测试通过，其中的 agent 循环用例断言了日志中带 `cutAtMaxTokens` 的失败与重新生成的回复。pnpm run test:snapshot：330 个测试通过、2 个跳过，其中新增的 `compaction-reply-cut` 场景的录制日志包含该属性。

<a id="dev-note"></a>
## 开发备注

无。
