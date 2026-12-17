---
kind: upgrade-guide
description: "Session Controller 包移除了供客户端插件使用的 `/client/directories` 入口。"
---

# 通过 Sessions 服务读取工作目录

[English](guide.md) | 中文

## 变更

导入 `@deepseek-ai/dsh-api-session-controller/client/directories` 的客户端插件将无法解析该模块。Sessions 服务现可直接提供当前工作目录，列表快照也包含各 Session 的工作目录。

## 迁移

1. 删除该导入。若插件尚未声明依赖 `sessions`，请将其加入注入列表。
2. 在操作处理函数中，将 `sessionDirectory(sessions, sessionId)` 改为 `sessions.workingDirectoryOf(sessionId)`。原来调用 `effectiveSessionDirectory(sessions, sessionId)` 的地方，请给新方法传入第二个参数 `'execution'`。如需主机标识和目录，请读取已打开 Session 的 `workingDirectoryHost` 投影，并从 `@deepseek-ai/dsh-working-directory/types` 导入 `WorkingDirectoryHost` 类型。
3. 在读取列表的代码（包括 `useSessions` 选择器）中，将 `selectSessionDirectory(state, sessionId)` 改为 `state.workingDirectoryBySession[sessionId]`。为 `ISessions` 和 `SessionListState` 的测试替身补上对应的方法和字段。
4. 构建插件，确认 Session 工作目录变化后，相对路径会按新目录解析。
