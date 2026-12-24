---
kind: upgrade-guide
description: "自定义 Web 组合必须在 ui-commands 之前加载客户端命令服务定义。"
---

# 在 `ui-commands` 之前加载 `client-commands`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-client-ui-commands` 原先既定义又提供 `ctx.commandUi`，现在从 `@deepseek-ai/dsh-client-commands/client` 导入服务定义。挂载了 `ui-commands` 但缺少该模块的自定义 Web 组合无法加载此插件。标准 Web 组合包已包含这两行，无需修改。

## 迁移

1. 将 `@deepseek-ai/dsh-client-commands` 加入负责解析插件行的包的依赖。在自定义 `cordis.yml` 或组合包补丁中，在 `ui-commands` 之前添加一行，设置 `id: client-commands` 和 `name: '@deepseek-ai/dsh-client-commands'`。保留这两行，单独挂载服务定义不会提供 `ctx.commandUi`。
2. TypeScript 消费者可以沿用原有的命令注册 API。`ctx.commandUi.popupFor(scope)` 现在仅对外声明 `dismiss()`；读取弹窗状态和选择选项的代码应留在提供方内部。
3. 重启 Web 应用并重新加载页面。在会话输入框中键入 `/`，确认菜单列出命令。如果使用模型选择器，选择 `/model` 并确认弹窗打开。
