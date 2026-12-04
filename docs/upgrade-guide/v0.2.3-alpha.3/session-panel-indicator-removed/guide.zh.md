---
kind: upgrade-guide
description: "`conversation.session.panel.indicator` 插槽已移除，会话面板开关上不再渲染角标。"
---

# 不用角标在会话面板开关上报告

[English](guide.md) | 中文

## 变更

在 0.2.3-alpha.3 中，插件可以注册到 `conversation.session.panel.indicator`，在会话面板开关的图标上绘制标记（例如圆点）。升级后开关不再声明该插槽：通过 `ctx.slots.inject` 的贡献会一直等待不会出现的声明，什么也不渲染，直接调用 `ctx.slots.register` 则在加载时失败；`@deepseek-ai/dsh-client-ui-session-panel/client` 也不再导出 `SessionPanelIndicatorOwnerProps` 类型。forge 套件的提醒点随之移除。

## 迁移

1. 删除注册到 `conversation.session.panel.indicator` 的条目，以及对 `SessionPanelIndicatorOwnerProps` 的导入。
2. 要在开关上显示运行中的工作，用 `ctx.sessionActivities.registerSource` 注册一个活动来源，并以相同的 `id` 作为 `key` 在 keyed 插槽 `conversation.session.panel.activity.icon` 注册其 16px 图标，见[会话岛](../../../../packages/client/ui-session-panel/README.zh.md#session-island)。在 `observe(sessionId)` 中返回该 Session 活动及其状态的 `ObservableSnapshot`；开关统计其中 `running` 或 `stopping` 的活动。让来源使用你的 `conversation.session.panel.section` 注册的 `id`，它就排在用户分栏顺序中的相应位置。
3. 运行类型检查，确认不再引用已移除的插槽或类型。工作运行且面板隐藏时，开关显示该来源的图标和标题。
