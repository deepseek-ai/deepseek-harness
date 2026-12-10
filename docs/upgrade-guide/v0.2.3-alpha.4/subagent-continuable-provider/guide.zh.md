---
kind: upgrade-guide
description: "本地 subagent 提供方以 continuable 声明代替 prepareContinuable()，由 subagent 管理器选定子级继承的父级历史。"
---

# 将本地 subagent 提供方声明为可继续

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-subagent` 包移除了 `SubagentProvider.prepareContinuable()`、`ContinuableCreateRequest` 和 `ContinuableCreateSpec`。本地提供方设置 `continuable: true`，由 subagent 管理器创建其子级。设置 `inheritsParentContext: true` 时，管理器把父级已完成的轮次 fork 给每个子级。提供方不能再返回自己的 `seed`。`childSessionMeta()` 不再接受 `isSeeded` 参数；管理器在把继承前缀传给 `ctx.agents.create()` 时把子级标记为带 seed。

注册本地 subagent 提供方或调用 `childSessionMeta()` 的插件会受到影响。

## 迁移

1. 在提供方中用 `readonly continuable = true` 替换 `prepareContinuable()`。
2. `prepareContinuable()` 返回 `seed` 时设置 `inheritsParentContext: true`，返回 `{}` 时设置为 `false`。
3. 去掉 `childSessionMeta(parent, depth, isSeeded, preset)` 中的 `isSeeded` 参数。通过 `ctx.agents.create({ seed })` 创建带 seed 子级的代码，在 seed 旁设置 `meta.isSeeded: true`。
4. 通过 `ctx.subagents.startActivation()` 启动子级。继承了已完成轮次的子级带有 `header.isSeeded: true`，并在继承的前缀之后带有表示继承的 `session/end-seed` 标记；全新子级两者都没有。
