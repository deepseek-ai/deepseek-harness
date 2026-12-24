---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic 不再发送输入在摘要模型上下文窗口中留给输出的空间不足 minSummaryTokens 的摘要请求；maxTokens 几乎占满窗口的小窗口策略必须调低它，或设置 minSummaryTokens。"
---

# `@deepseek-ai/dsh-compaction-basic` 按摘要模型的上下文窗口检查摘要请求

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-compaction-basic` 以前发送每个摘要请求时，都把已配置的 `maxTokens` 作为输出上限，不考虑输入有多大。

现在它先估算输入。设 `W` 为撰写摘要的模型的上下文窗口，输出上限为 `min(maxTokens, room − margin)`，其中 `room = W − input`，`margin = min(32768, room ÷ 4)`。这个上限低于新增的 `minSummaryTokens` 配置项时，请求不会发出：压缩先在请求中截去长工具结果的中段，再从请求中去掉最旧的消息；只剩最新的消息仍放不下时，压缩失败。`minSummaryTokens` 默认为 `16384`，`maxTokens` 更小时取 `maxTokens`。适配器没有声明上下文窗口的模型不做检查。

使用默认设置时，压力阈值处至少剩余 32,768 tokens 的空间，因此压力下的压缩仍然摘要全部历史，除非某一步让历史增长了约 10,000 tokens 以上；只是发送的上限可能更低。受影响的是小窗口的模型策略：`maxTokens` 低于 16,384 时，它同时就是最小值，请求需要 `ceil(maxTokens × 4 ÷ 3)` tokens 的空间。`maxTokens` 几乎占满窗口的策略（例如 10,000 tokens 的窗口配 `maxTokens: 8192`）将无法再生成摘要。压力阈值处剩余空间不足这个数的策略，会在其模型首次使用时被拒绝，见[压力触发阈值指南](../../v0.4.0-alpha.1/compaction-pressure-trigger/guide.zh.md)。

会话日志中的 `compaction/summary.maxTokens` 记录实际发送的上限，它可能低于配置值。

## 迁移

1. 对 `@deepseek-ai/dsh-compaction-basic` 这一行所服务的每个小窗口模型，比较 `ceil(minSummaryTokens × 4 ÷ 3)` 与压力阈值处剩余的空间 `W − threshold`。前者更大时，调低该 `modelPolicies` 条目的 `maxTokens`，或添加窗口放得下的 `minSummaryTokens`：

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       modelPolicies:
         - provider: local
           model: small-context
           headroomTokens: 4096
           maxTokens: 4096
           minSummaryTokens: 1024
   ```

   显式的 `minSummaryTokens` 高于它所对应的 `maxTokens` 时，插件加载失败。

2. 在该模型上让会话超过阈值，或运行 `/compact`，然后查看会话日志中的 `compaction/summary` 事件。它的 `maxTokens` 不低于 `minSummaryTokens`；摘要读到了全部历史时，事件没有 `omittedSeqs` 属性。仍然放不下的请求会以 `summarization input of about … tokens leaves fewer than … output tokens in the …-token context window of <provider>/<model>` 失败。
