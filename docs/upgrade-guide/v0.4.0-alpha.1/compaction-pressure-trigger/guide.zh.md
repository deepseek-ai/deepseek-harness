---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic 的压力触发阈值不再扣除请求输出上限，默认值改为 thresholdRatio 0.9、headroomTokens 32768；触发阈值留给摘要请求的输出不足 minSummaryTokens 时是配置错误。"
---

# `@deepseek-ai/dsh-compaction-basic` 计算压力触发阈值时不再扣除输出上限

[English](guide.md) | 中文

## 变更

设 `W` 为路由模型的上下文窗口，`O` 为请求的输出上限，自动压缩以前在 `floor(min(W × thresholdRatio, W − O − headroomTokens))` 处开始，默认值为 `0.8` 和 `65536`。

现在它在 `floor(min(W × thresholdRatio, W − headroomTokens))` 处开始，默认值为 `0.9` 和 `32768`。`O` 不再扣除；请求的输入留下的空间不足其输出上限时，请求以调低后的上限发送。默认的 DeepSeek 路由（窗口 1,048,576 tokens，上限 256,000 tokens）在 943,718 tokens 处压缩，以前是 727,040。挂载这一行的所有组合都会更晚压缩，设置了 `thresholdRatio` 或 `headroomTokens` 的组合也一样。

三条规则随公式一起变化：

- 摘要输出上限 `maxTokens` 跟随已配置的 `headroomTokens`，否则默认为 `65536`。
- 没有设置 `summarizationProvider` 与 `summarizationModel` 时，触发阈值必须给摘要请求留出 `minSummaryTokens` 的输出：`min(maxTokens, room − margin)` 必须达到这个值，其中 `room = W − trigger`，`margin = min(32768, room ÷ 4)`。否则该模型上第一次请求之后的步骤会记录一次 `step compaction failed: compaction-basic: <provider>/<model> compacts at … tokens …`，并跳过它的自动压缩；切换到该模型会以 `MODEL_SWITCH_COMPACTION_FAILED` 失败。由低于 `21846` 的 `headroomTokens` 决定触发阈值时，除非 `maxTokens` 或 `minSummaryTokens` 不超过它的四分之三，否则这项检查不通过。
- 窗口不大于 `O` 只在 `retainTail: true` 且使用 `retainRatio` 时是错误。

## 迁移

1. 要保持某条路由原来的触发阈值，把它的输出上限加到 `headroomTokens` 上；原来没有设置 `thresholdRatio` 的，设置 `thresholdRatio: 0.8`；原来没有设置 `maxTokens` 的，也要设置，因为摘要上限会跟随已配置的余量。以默认的 DeepSeek 路由为例：

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       thresholdRatio: 0.8
       headroomTokens: 321536
       maxTokens: 65536
   ```

   要采用新的触发阈值，不需要修改，也可以删掉只是重复原默认值的设置。

2. 对每个 `headroomTokens` 较小的 `modelPolicies` 条目，比较 `ceil(minSummaryTokens × 4 ÷ 3)` 与 `W − trigger`；`minSummaryTokens` 默认为 `min(16384, maxTokens)`。前者更大时，调高 `headroomTokens`、调低 `thresholdRatio`，或调低 `maxTokens` 或 `minSummaryTokens`：

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       modelPolicies:
         - provider: local
           model: small-context
           headroomTokens: 4096
           maxTokens: 2048
   ```

3. 在每个已配置的模型上运行一个至少有两次模型请求的会话，因为这项检查在第一次请求之后才进行。日志中没有 `step compaction failed: compaction-basic:` 警告，增长到触发阈值以上的会话记录了 `compaction/start`。
