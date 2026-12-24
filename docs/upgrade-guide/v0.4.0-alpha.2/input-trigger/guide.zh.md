---
kind: upgrade-guide
description: "自定义 Web 组合需要在候选菜单之外挂载输入触发服务。"
---

# 输入触发服务和菜单

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-client-ui-input-trigger` 显示候选菜单，不再提供 `inputTriggers`。标准 Web 组合已包含触发服务和菜单。

## 迁移

1. 如果自定义组合直接挂载了菜单，请同时挂载 `@deepseek-ai/dsh-client-input-trigger`。
2. 从 `@deepseek-ai/dsh-client-input-trigger/client` 导入 `InputTriggerService` 和 `InputTriggerController` 的运行时值。
3. 启用命令后，在输入框中键入 `/`，确认出现候选项。
