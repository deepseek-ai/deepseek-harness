---
kind: upgrade-guide
description: ToolExecutionInput.parent 现在是一个对象，包含外层执行的 token 与目标，不再是 token 本身。
---

# 从 `parent.token` 读取外层执行的 token

[English](guide.md) | 中文

## 变更

在 `@deepseek-ai/dsh-tools` 中，`ToolExecutionInput.parent`（因而 `ToolExecution.parent`）原先是外层程序执行的 `ToolExecutionToken`。现在它是 `ToolCallParent`：`{ token, environment }`，其中 `token` 就是原来那个 `ToolExecutionToken`，`environment` 是外层执行准备时定下的目标，嵌套调用继承它。程序内调用仍带 `parent`，模型直接发起的调用仍不带。

受影响的是：把 `exec.parent` 与 token 比较、拿它当 map 键，或为 `ctx.tools.execute()` 或 PTC registry 构造带 `parent` 的 `ToolExecutionInput` 的插件。

## 迁移

1. 把当作 token 使用的 `exec.parent` 改为 `exec.parent?.token`，例如 `exec.parent === outerToken` 改为 `exec.parent?.token === outerToken`，`map.get(exec.parent)` 在确认 `parent` 存在后改为 `map.get(exec.parent.token)`。
2. 插件自己构造嵌套调用时，从外层 `ToolExecution` 传 `parent: { token: exec.token, environment: exec.environment }`，而不是 `parent: exec.token`。
3. 类型检查可以确认迁移完成：`ToolCallParent` 不能赋给 `ToolExecutionToken`，旧写法剩下的每一处都会编译失败。
