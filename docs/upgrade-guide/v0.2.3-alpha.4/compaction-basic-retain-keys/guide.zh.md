---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic 拒绝 compactionRetries；retainRatio 与 retainTokens 改为限制检查点引用的对话，不再决定保留多少原始消息。"
---

# `@deepseek-ai/dsh-compaction-basic` 在检查点中引用近期对话，并移除 `compactionRetries`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-compaction-basic` 原先把最新的消息作为原始消息保留在检查点之后。这段尾部的大小由 `retainRatio`（上下文窗口减去输出预留后的比例）或 `retainTokens` 决定；两者同时设置，或尾部不小于压力阈值，都会报错。压力仍高于阈值时，压缩最多再执行 `compactionRetries` 次。

现在，压缩把截至最后一条助手消息及其工具结果的全部历史替换为一个检查点。检查点在 `<compacted-summary>` 之前的 `<recent-messages>` 块中，以文本形式引用最新的用户消息与助手消息；工具调用、工具结果和推理不会被引用。`retainRatio` 改为整个上下文窗口的比例，默认 `0.16`；`retainTokens` 默认 `32768`；两者同时限制引用的大小，较小的一个生效。每次压力检查和模型切换只生成一次摘要；`compactionRetries` 成为未知键，会让插件加载失败。

受影响的是在 `cordis.yml`、patch 或 overlay 中设置了这三个键之一的部署，以及读取检查点文本、或预期检查点之后仍有原始消息的代码。

## 迁移

1. 从 `@deepseek-ai/dsh-compaction-basic` 行和每个 `modelPolicies` 项中删除 `compactionRetries`。否则插件加载会失败，并报告 `BasicCompactionConfig: unknown key "compactionRetries"`。

2. 检查 `retainRatio` 与 `retainTokens`。只设置其中一个键时，另一个键的默认值也会生效；要引用超过 `min(32768, floor(contextWindow × 0.16))` tokens 的对话，需要同时设置两个键。`retainTokens: 0` 表示不引用对话。

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       retainRatio: 0.25
       retainTokens: 65536
   ```

3. 更新解析 `source.kind` 为 `compact-checkpoint` 的 `user/message` 的代码：它的第一个文本块使用新的前导，并且在 `<compacted-summary>` 之前可能有一个 `<recent-messages>` 块。

4. 启动一个会话，在得到第一次回答后运行 `/compact`，然后在会话日志中读取检查点消息：其中有 `<compacted-summary>`；引用的对话放得下时，它前面还有 `<recent-messages>`。
