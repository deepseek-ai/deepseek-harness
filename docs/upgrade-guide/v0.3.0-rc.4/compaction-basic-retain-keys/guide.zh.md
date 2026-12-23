---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic 拒绝 compactionRetries；默认在检查点中引用近期对话，不再保留一段原始消息尾部；retainTail 选择保留形式。"
---

# `@deepseek-ai/dsh-compaction-basic` 在检查点中引用近期对话，并移除 `compactionRetries`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-compaction-basic` 原先把最新的消息作为原始消息保留在检查点之后。这段尾部的大小由 `retainRatio`（上下文窗口减去输出预留后的比例）或 `retainTokens` 决定；两者同时设置，或尾部不小于压力阈值，都会报错。压力仍高于阈值时，压缩最多再执行 `compactionRetries` 次。

现在，压缩把截至最后一条助手消息及其工具结果的全部历史替换为一个检查点。还没有助手消息跟在后面的工具结果，连同发起这些调用的助手消息，留在检查点之后；溢出恢复会把它们一并替换。`</compacted-summary>` 之后的 `<recent-messages>` 块以文本形式引用最新的消息与工具步骤：长工具参数与长工具结果会被截去中段，结果为错误的工具调用和推理不会被引用。新增的 `quoteRatio`（整个上下文窗口的比例，默认 `0.16`）与 `quoteTokens`（默认 `32768`）同时限制引用的大小，较小的一个生效。

新增的 `retainTail` 键默认为 `false`，即选择这种形式。`retainTail: true` 改为把最新的消息保留在检查点之后，大小仍由 `retainRatio` 或 `retainTokens` 决定，并且不引用对话；否则这两个键不起作用。设置 `retainTail` 后，保留的消息从最旧一个保留步骤开头的输入开始（只保留未读工具结果那一步时除外），溢出恢复与 `/compact` 不保留尾部。每次压力检查和模型切换只生成一次摘要；`compactionRetries` 成为未知键，会让插件加载失败。

受影响的是在 `cordis.yml`、patch 或 overlay 中设置了 `compactionRetries`、`retainRatio` 或 `retainTokens` 的部署，以及读取检查点文本、或预期检查点之后仍有原始消息的代码。对 TypeScript 代码而言，包根不再导出 `ResolvedRetention`；`ResolvedConfig`、`ResolvedTargetPolicy` 与 `ResolvedCompactSpec` 不再有 `compactionRetries`，并新增与新键对应的字段。

## 迁移

1. 从 `@deepseek-ai/dsh-compaction-basic` 行和每个 `modelPolicies` 项中删除 `compactionRetries`。否则插件加载会失败，并报告 `BasicCompactionConfig: unknown key "compactionRetries"`。

2. 选择保留形式。要在检查点之后保留原始消息，加上 `retainTail: true`；已有的 `retainRatio` 或 `retainTokens` 随后照原样生效。

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       retainTail: true
       retainRatio: 0.16
   ```

   要改用引用，删除 `retainRatio` 与 `retainTokens`，用 `quoteRatio` 与 `quoteTokens` 设置引用的大小。`quoteTokens: 0` 表示不引用对话。

3. 更新解析 `source.kind` 为 `compact-checkpoint` 的 `user/message` 的代码：它的第一个文本块使用新的前导，最后一个文本块在 `</compacted-summary>` 之后可能有一个 `<recent-messages>` 块。

4. 在 TypeScript 代码中，删除对 `ResolvedRetention` 的导入和对 `compactionRetries` 的读取；在构造这些类型的地方补上新增字段。

5. 启动一个会话，在得到第一次回答后运行 `/compact`，然后在会话日志中读取检查点消息：其中有 `<compacted-summary>`；`retainTail` 不为 `true` 且引用的对话放得下时，它后面还有 `<recent-messages>`。
