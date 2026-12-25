---
kind: upgrade-guide
description: "智能体团队协作开关也会设置新根 Session 的默认值。"
---

# 新 Session 的 Team 模式

[English](guide.md) | 中文

## 变更

模型与推理等级菜单原先只改变当前会话树的模式。现在菜单还会将选择保存为新根 Session 的默认值 `agent-team.defaultEnabled`，重启后仍然生效。

`TeamService.Config(raw)` 返回的已解析配置中，`defaultEnabled` 现在是实时引用。`ctx.plugin(TeamService, config)` 和 `new TeamService(ctx, config)` 仍接受原始配置，其中 `defaultEnabled?: boolean` 保持不变。

## 迁移

1. 如需只在一个 Session 中使用 Team 模式，请先在该 Session 中开启，再到新建的根 Session 中打开**智能体团队协作**面板，关闭开关。
2. 再新建一个根 Session，确认其 Team 模式已关闭，最初的 Session 仍然开启。
3. 若使用 `ConstructorParameters<typeof TeamService>[1]` 表示原始输入类型，请改用 `@deepseek-ai/dsh-agent-team` 导出的 `Config`。
4. 对于 `const resolved = TeamService.Config(raw)`，让 TypeScript 推断类型，或使用 `ReturnType<typeof TeamService.Config>`。调用 `resolved.defaultEnabled.get()` 读取当前布尔值。
