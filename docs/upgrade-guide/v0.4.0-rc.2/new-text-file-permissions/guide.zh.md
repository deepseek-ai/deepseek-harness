---
kind: upgrade-guide
description: "在 POSIX 系统上，write 和 apply_patch 新建文本文件时请求 0644 权限，实际权限受宿主的 umask 限制。"
---

# 新建文本文件的默认权限为 `0644`

[English](guide.md) | 中文

## 变更

在 POSIX 系统上，`write` 和 `apply_patch`（`Add File`）新建文件时请求的权限从 `0600` 改为 `0644`。使用 `umask 022` 时，其他用户如果能访问所在目录，就可以读取这些文件。更严格的掩码可以进一步限制访问。替换已有文件时保留其读、写和执行权限位。

插件必须在调用 `writeText` 和 `writeBytes` 时指定创建权限。原先作为第三个参数传入的可选守卫已移至必填的 `FsWriteOptions` 对象中。SSH 客户端和辅助进程改用协议版本 4。

## 迁移

1. 如需限制新文件仅供自己访问，请在 shell 中启动 DSH 前设置 `umask 077`。从图形会话启动的桌面应用继承该会话的掩码。SSH 使用远端辅助进程的掩码。如果无法控制写入进程的掩码，请在写入文件的宿主上运行 `mkdir -m 700 private`，将敏感文件放在此目录中。
2. 用 `write` 新建 `notes.txt`，在写入文件的宿主上运行 `ls -l notes.txt`。使用 `umask 077` 时应显示 `-rw-------`，使用 `umask 022` 时应显示 `-rw-r--r--`。如果依靠目录权限限制访问，请确认 `ls -ld private` 显示 `drwx------`。
3. 在插件和文件系统提供方中，将第三个参数 `expected` 改为 `{ createMode: 0o644, expected }`。私有文件使用 `0o600`。原先省略守卫的调用仍需传入 `{ createMode: 0o644 }` 或 `{ createMode: 0o600 }`。直接构造 `FileOperationRequest` 时，将 `write` 请求的守卫移到 `options.expected`，并设置 `options.createMode`。重新编译插件，确认版本过期的写入仍会失败。
4. 使用 SSH 时，请同步更新客户端和[辅助进程](../../../../packages/ssh/ssh/README.zh.md)，更新配置中的 `helperHash`，然后重新连接。版本不匹配时握手失败。
