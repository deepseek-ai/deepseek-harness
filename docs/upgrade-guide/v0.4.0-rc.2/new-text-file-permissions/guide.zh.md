---
kind: upgrade-guide
description: "在 POSIX 系统上，write 和 apply_patch 新建文本文件时请求 0644 权限，实际权限受宿主的 umask 限制。"
---

# 新建文本文件的默认权限为 `0644`

[English](guide.md) | 中文

## 变更

在 POSIX 系统上，`write` 和 `apply_patch`（`Add File`）新建文件时请求的权限从 `0600` 改为 `0644`。使用 `umask 022` 时，其他用户如果能访问所在目录，就可以读取这些文件。更严格的掩码可以进一步限制访问。替换已有文件时保留其读、写和执行权限位。

插件必须在调用 `writeText` 和 `writeBytes` 时指定创建权限。第三个参数从可选守卫改为必填的 `FsWriteOptions` 对象，其中 `createMode` 字段接受 `0o000` 到 `0o777` 之间的任意整数（含两端，类型为 [`FsCreateMode`](../../../../packages/fs/fs/README.zh.md#use-this-package)）。可选守卫通过 `options.expected` 传入。SSH 客户端和辅助进程改用协议版本 4。

## 迁移

1. 如需限制新文件仅供自己访问，请在 shell 中启动 DSH 前设置 `umask 077`。从图形会话启动的桌面应用继承该会话的掩码。SSH 使用远端辅助进程的掩码。如果无法控制写入进程的掩码，请在写入文件的宿主上运行 `mkdir -m 700 private`，将敏感文件放在此目录中。
2. 用 `write` 新建 `notes.txt`，在写入文件的宿主上运行 `ls -l notes.txt`。使用 `umask 077` 时应显示 `-rw-------`，使用 `umask 022` 时应显示 `-rw-r--r--`。如果依靠目录权限限制访问，请确认 `ls -ld private` 显示 `drwx------`。
3. 迁移插件和文件系统提供方。共享文本使用 `{ createMode: 0o644, expected }`，下载的附件使用 `{ createMode: 0o600, expected }` 保持私有。已发布版本中，两种方法创建的文件都仅限所有者访问。只有在允许其他用户读取字节文件时才请求 `0o644`。无条件写入时省略 `expected`。省略选项对象或直接传入守卫会报 `FS_INVALID_ARGUMENT`。直接构造 `FileOperationRequest` 时，请设置 `options.createMode` 并将守卫移到 `options.expected`。重新编译，确认版本过期的写入仍会失败。
4. 使用 SSH 时，请将客户端和[辅助进程](../../../../packages/ssh/ssh/README.zh.md)一起升级到协议版本 4，并更新 `helperHash`。重新连接并用 `write` 创建远端文件。版本不匹配时握手失败。
5. 对于执行主机，协议 2.0 要求为 `env.files` 显式提供写入选项。默认 SSH 安装路径下的 `daemon-2.js` 与 `daemon-1.js` 可以共存。如果覆盖了 `daemonPath`，请为每个主版本指定独立路径。重新连接并确认远端写入成功。协议主版本不同时，双方会在运行开始前拒绝连接。
