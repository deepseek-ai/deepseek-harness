---
kind: upgrade-guide
description: "在 POSIX 系统上，write 和 apply_patch 新建文本文件时请求 0644 权限，实际权限受宿主的 umask 限制。"
---

# 新建文本文件的默认权限为 `0644`

[English](guide.md) | 中文

## 变更

在 POSIX 系统上，`write` 和 `apply_patch`（`Add File`）新建文件时请求的权限从 `0600` 改为 `0644`。通过 `ctx.fs.writeText` 新建文件的插件也受此变更影响。使用 `umask 022` 时，其他用户如果能访问所在目录，就可以读取这些文件。更严格的掩码可以进一步限制访问。替换已有文件时保留其读、写和执行权限位。

## 迁移

1. 如果需要限制新文件仅供自己访问，请在启动 DSH 或负责写入文件的执行宿主的 shell 中设置 `umask 077`。
2. 用 `write` 新建 `notes.txt`，在写入文件的宿主上运行 `ls -l notes.txt`，确认权限以 `-rw-------` 开头。
