---
kind: upgrade-guide
description: "`sessionActivities` 服务重命名为 `sessionPanelActivities` 并更新注册方法与条目类型，客户端入口移除了内部面板与分栏组件属性类型的重导出。"
---

# 更新会话面板活动注册与客户端类型导入

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-client-ui-session-panel/client` 现由 `ctx.sessionPanelActivities` 统一驱动会话面板的实时活动分栏：

- `ctx.sessionActivities`（`SessionActivities.registerSource`）替换为 `ctx.sessionPanelActivities`（`SessionPanelActivities.register`），`SessionActivitySource` 替换为 `SessionPanelActivity`，`SessionActivityStatus` 替换为 `SessionPanelActivityItemStatus`，旧的 `{ id, status }` 条目替换为 `SessionPanelActivityItem`。
- `@deepseek-ai/dsh-client-ui-session-panel/client` 移除面板、开关、会话岛、工作目录行与「环境」分栏的内部组件类型重导出（`SessionPanelProps`、`SessionPanelInjected`、`SessionPanelToggleProps`、`SessionPanelToggleInjected`、`SessionIsland`、`SessionIslandPart`、`SessionPanelDockable`、`SessionPanelVisibility`、`SessionPanelProbes`、`SessionPanelSectionEntry`、`ProjectRowProps`、`ProjectRowInjected`、`EnvironmentSectionProps`），仅保留插件注册分栏、活动、工厂或活动项插槽所需的类型。
- `@deepseek-ai/dsh-client-ui-jobs/client` 移除 `JobsSectionProps` 与 `JobsSectionInjected`，`@deepseek-ai/dsh-client-ui-agent-team/client` 移除 `TeamBoardProps` 与 `TeamProgressProps`，因为两个插件均已改为通过 `sessionPanelActivities` 渲染而非自定义分栏组件。

受影响范围：注册到 `ctx.sessionActivities` 或从上述包入口导入已移除类型的外部客户端插件。

## 迁移

1. 将 `ctx.inject(['sessionActivities'], ...)` 与 `ctx.sessionActivities.registerSource(...)` 替换为 `ctx.inject(['sessionPanelActivities'], ...)` 与 `ctx.sessionPanelActivities.register(...)`，并把 `SessionActivities`／`SessionActivitySource`／`SessionActivityStatus` 类型导入替换为 `SessionPanelActivities`、`SessionPanelActivity`、`SessionPanelActivityItem` 与 `SessionPanelActivityItemStatus`（见[会话活动与会话岛](../../../../packages/client/ui-session-panel/README.zh.md#session-island)）。
2. 移除对 `@deepseek-ai/dsh-client-ui-session-panel/client`、`@deepseek-ai/dsh-client-ui-jobs/client` 与 `@deepseek-ai/dsh-client-ui-agent-team/client` 中已删除内部组件属性及快照类型的导入；注册分栏或活动插槽的插件改用 `SessionPanelSectionOwnerProps`、`PanelFoldProps`、`PanelDetailsProps` 与 `SessionPanelActivityItem*OwnerProps`。
3. 运行 TypeScript 类型检查（`pnpm run typecheck`），确认不再引用任何已重命名或已移除的导出。
