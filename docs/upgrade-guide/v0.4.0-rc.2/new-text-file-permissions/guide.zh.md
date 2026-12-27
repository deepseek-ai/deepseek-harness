---
kind: upgrade-guide
description: "在 POSIX 系统上，write 和 apply_patch 新建文本文件时请求 0644 权限，实际权限受宿主的 umask 限制。"
---

# 新建文本文件的默认权限为 `0644`

[English](guide.md) | 中文

## 变更

在 POSIX 系统上，`write` 和 `apply_patch`（`Add File`）新建文件时请求的权限从 `0600` 改为 `0644`。通过 `ctx.fs.writeText` 新建文件的插件也受此变更影响。使用 `umask 022` 时，其他用户如果能访问所在目录，就可以读取这些文件。更严格的掩码可以进一步限制访问。替换已有文件时保留其读、写和执行权限位。

## 迁移

1. 如需限制新文件仅供自己访问，请在 shell 中启动 DSH 前设置 `umask 077`。从图形会话启动的桌面应用继承该会话的掩码。SSH 使用远端辅助进程的掩码。如果无法控制写入进程的掩码，请在写入文件的宿主上运行 `mkdir -m 700 private`，将敏感文件放在此目录中。
2. 用 `write` 新建 `notes.txt`，在写入文件的宿主上运行 `ls -l notes.txt`。使用 `umask 077` 时应显示 `-rw-------`，使用 `umask 022` 时应显示 `-rw-r--r--`。如果依靠目录权限限制访问，请确认 `ls -ld private` 显示 `drwx------`。
