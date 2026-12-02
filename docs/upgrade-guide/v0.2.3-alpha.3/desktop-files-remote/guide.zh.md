---
kind: upgrade-guide
description: 桌面文件操作迁至 desktopFiles Remote 命名空间，nativeOpen 配置迁至 workspace-files。
---

# 迁移原生桌面文件操作

[English](guide.md) | 中文

## 变更

客户端和访问规则通过 `desktopFiles` 调用原生文件操作。桌面可用性由 `workspace-files` 插件配置。

## 迁移

1. 在客户端和授权规则中，把 `canOpenWorkspacePath`、`openWorkspacePath` 和 `workspacePathApplications` 的 `session/` 前缀改为 `desktopFiles/`。保留每项授权原有的角色和资源。
2. 在 profile 和 overlay 中，把 `config.nativeOpen` 从 `session-controller` 行移至 `workspace-files` 行。保留两行中的其他配置字段。
3. TypeScript 调用方从 `@deepseek-ai/dsh-api-workspace-files/types` 导入 `OpenWorkspacePathRequest`、`OpenWorkspacePathValue` 和 `NativeFileApplication`，分别替换 `SessionOpenWorkspacePathRequest`、`SessionOpenWorkspacePathValue` 和 `SessionWorkspacePathApplication`。Host 插件通过 `ctx.desktopFiles.workspaceDesktop()` 获取桌面信息。
4. 通过 `desktopFiles/canOpenWorkspacePath` 检查桌面可用性，再用有权限的桌面客户端在文件管理器中定位一个已知文件。
