---
kind: upgrade-guide
description: "Workspace Files 在全部六个 RPC 中改用 WorkspaceLocation（{ path, hostId? }），将 WorkspaceFileScope.workspaceRoot 替换为 roots 绑定，并要求传入绝对路径。"
---

# 向 Workspace Files 传递显式 WorkspaceLocation 坐标

[English](guide.md) | 中文

## 变更

`workspaceFiles` 远程命名空间、`WorkspaceFileScope` 和 `FileAddress` 调整了传输与宿主签名，使执行主机选择显式化。

1. 全部六个 `workspaceFiles` RPC（`read`、`readBytes`、`stat`、`changes`、`list`、`search`）现接收 `(sessionId, location: WorkspaceLocation, ...)`，其中 `location` 为 `{ path, hostId? }`，并要求绝对 `location.path`（`readBytes` 传入绝对 `options.baseFile` 时除外）。
2. `WorkspaceFileScope` 移除 `workspaceRoot`，改为提供 `roots`，即 `{ host, rootDir }` 绑定列表，通过单一 `workspaceFileScope` 查找统一授权主机选择与目录包含范围。
3. `sessionFileAddress` 与 `fileAddressFor` 新增可选 `hostId`，在 `dsh-resource://file/session/<sessionId>/<path>` 中编码为 `?host=<hostId>`。`fileMediaUrl` 新增可选 `{ sessionId, hostId }`，供远程 `GET /api/file` 读取使用。
4. 宿主和客户端调用 `officeKit.render` 时，第二个参数均由 `path: string` 改为 `location: WorkspaceLocation`，且 `officeKit.render` 与 `officePreview.open` 均要求传入绝对路径（相对路径以 `gateway/bad-request` 拒绝）。

## 迁移

1. 更新所有 `workspaceFiles.read`、`readBytes`、`stat`、`changes`、`list` 与 `search` 调用方，改为传入 `(sessionId, { path, hostId? }, ...)` 与绝对路径（相对 `readBytes` 传入绝对 `options.baseFile`）。
2. 更新 `WorkspaceFileScope` 的宿主使用方，改为读取 `scope.roots` 而非 `scope.workspaceRoot`，直接调用 `ctx.workspaceFiles` 方法时传入 `{ path, hostId? }`。
3. 为远程执行主机构造 `FileAddress` 和 `ContextMenuTargetMap['file' | 'directory' | 'image']` 目标时携带 `hostId`。使用 `fileMediaUrl(base, path, { sessionId, hostId })` 构造媒体链接。验证远程文件预览会隐藏本机打开动作，并从目标主机加载图片。
4. 从已打开的 Session 绑定读取 `workingDirectoryHost`，列表行不提供该投影。
5. 在宿主上调用 `officeKit.render(workspaceFileScope, { path, hostId? }, priority, signal)`，在客户端调用 `officeKit.render(sessionId, { path, hostId? }, priority, signal)`。调用 `officeKit.render` 与 `officePreview.open` 时均需传入绝对路径，文件位于远程执行主机时还需传入 `hostId`。
