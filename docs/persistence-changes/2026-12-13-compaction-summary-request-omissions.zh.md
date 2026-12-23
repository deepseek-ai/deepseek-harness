---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-13-compaction-summary-request-omissions

[English](2026-12-13-compaction-summary-request-omissions.md) | 中文

## 概述

为 `compaction/summary` 增加可选的 `omittedSeqs` 与 `toolResultLimits`：摘要请求在摘要模型上放不下时，分别记录请求去掉的被替换节点，以及长工具结果被截短时所用的字符预算。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-13-compaction-summary-request-omissions
baseline: false
changes:
  - root: "event:compaction/summary"
    previous: "2026-09-16-session-format-v4"
    after: "4dcb5686a97c97b6461e7d1b0cace2672beffa19829779b2d1712b0cb54409b1"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：只要摘要请求原样带上了整个被替换范围，这两个属性就不出现，本次变更之前写入的记录都是这种情况。没有读取方用它们派生消息、价格或 surface；`shadowedRange`、`shadowedSeqs` 与紧随其后的替换含义不变，因此忽略新属性的旧读取方回放出相同的 surface。需要重建这次摘要请求的读取方用它们还原实际发出的请求；属性缺失表示请求完整带上了 `shadowedSeqs` 中的每个节点。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/compaction：15 个文件、347 个测试通过，其中区域事务用例断言了这两个属性，并回放了写入的日志。pnpm run test:snapshot -t 'compact|model-switch|overflow|agent-instructions'：把 ACP 图片压缩场景的摘要上限调低到其窗口放得下之后，13 个场景通过。

<a id="dev-note"></a>
## 开发备注

无。
