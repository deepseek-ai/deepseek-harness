---
kind: upgrade-guide
description: 桌面文件操作迁至 desktopFiles Remote 命名空间并改用新方法名，nativeOpen 配置迁至 workspace-files。
---

# 迁移原生桌面文件操作

[English](guide.md) | 中文

## 变更

原生文件操作移出 `session` Remote 命名空间。客户端和访问规则改为调用 `desktopFiles/canOpen`、`desktopFiles/open` 和 `desktopFiles/applications`，替代 `session/canOpenWorkspacePath`、`session/openWorkspacePath` 和 `session/workspacePathApplications`；参数和结果不变。`nativeOpen` 配置归 `workspace-files` 插件所有。`session-controller` 行中残留的 `nativeOpen` 值会让配置加载失败，不再被忽略。使用这些接口的自定义客户端、访问策略、profile、overlay 和 Host 插件都受影响。

## 迁移

1. 在客户端和授权规则中，把 `session/canOpenWorkspacePath` 改为 `desktopFiles/canOpen`，`session/openWorkspacePath` 改为 `desktopFiles/open`，`session/workspacePathApplications` 改为 `desktopFiles/applications`。保留每项授权原有的角色和资源。
2. 在 profile 和 overlay 中，把 `config.nativeOpen` 从 `session-controller` 行移至 `workspace-files` 行。保留两行中的其他配置字段。
3. TypeScript 调用方从 `@deepseek-ai/dsh-api-workspace-files/types` 导入 `DesktopFileOpenRequest`、`DesktopFileOpenValue` 和 `NativeFileApplication`，分别替换 `SessionOpenWorkspacePathRequest`、`SessionOpenWorkspacePathValue` 和 `SessionWorkspacePathApplication`。Host 插件把 `ctx.sessionController.workspaceDesktop()` 改为 `ctx.desktopFiles.hostDesktop()`。
4. 启动 profile，确认加载时没有 `session-controller` 配置错误。再通过 `desktopFiles/canOpen` 检查桌面可用性，并用有权限的桌面客户端在文件管理器中定位一个已知文件。
