---
kind: upgrade-guide
description: "Cordis 的 bail 与 serial 分发现在会在监听器返回 false 时提前终止，并移除了 isBailed 导出。"
---

# Cordis bail 分发会在返回 false 时终止

[English](guide.md) | 中文

## 变更

`ctx.bail()` 与 `ctx.serial()` 会在第一个既不是 `null` 也不是 `undefined` 的监听器返回值处停止。监听器返回 `false` 现在也会提前终止：后续监听器不再运行，分发返回 `false`。此前 `false` 表示继续执行，只有其他非空值才会提前终止。导出的 `isBailed()` 辅助函数已移除。监听 bail 或 serial 事件、或曾导入 `isBailed` 的插件会受影响。

## 迁移

1. 在 bail 或 serial 事件的监听器中，如果希望后续监听器继续运行，请返回 `null` 或 `undefined`，而不要返回 `false`。若要有意终止分发，仍可返回 `false`。
2. 将来自 `@deepseek-ai/cordis` 的 `isBailed` 导入替换为来自 `@deepseek-ai/cosmokit` 的 `isNullable`，并在原来使用旧判断的地方对其取反。
3. 对插件运行类型检查，并分发每个受影响的 event。确认监听器返回 `null` 或 `undefined` 时会继续调用下一个监听器，而返回 `false` 会终止调用链并成为最终返回值。
