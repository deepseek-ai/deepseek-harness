---
kind: upgrade-guide
description: "插件写入整个文件时必须指定新建文件的权限，远端写入需要兼容的 SSH 辅助进程和执行主机守护进程。"
---

# `writeText` 和 `writeBytes` 必须指定新建文件的权限

[English](guide.md) | 中文

## 变更

`writeText` 和 `writeBytes` 的第三个参数由可选守卫改为必填的 `FsWriteOptions` 对象。插件可根据文件用途指定新建权限，不受内容类型限制。省略该对象或直接传入守卫会报 `FS_INVALID_ARGUMENT`。SSH 辅助进程和执行主机守护进程会在写入前拒绝不兼容的对端，避免丢失写入守卫。

## 迁移

1. 修改插件和文件系统提供方。对于工作区内的共享文件，将第三个参数 `expected` 改成 `{ createMode: 0o644, expected }`。私有文件使用 `0o600`。无条件写入时省略 `expected`，保留 `createMode`。直接构造 `FileOperationRequest` 时，将同一对象传入 `write` 操作的 `options` 字段。
2. 选择 `0o000` 到 `0o777` 之间的整数（含两端，类型为 [`FsCreateMode`](../../../../packages/fs/fs/README.zh.md#use-this-package)）。此前，写入文本时请求 `0o644`，写入字节时请求 `0o600`。在 POSIX 系统上，`writeBytes` 现在也会按写入端的 umask 限制文件所有者的权限。例如，设置 `umask 0200` 时，请求 `0o600` 所得的新文件权限从 `0600` 变为 `0400`。替换文件时保留原有的读、写和执行权限位。重新编译，确认使用过期版本替换文件时会报 `FS_STALE_VERSION`。
3. 对于 SSH，将客户端和[辅助进程](../../../../packages/ssh/ssh/README.zh.md)一同升级到协议版本 4，并更新 `helperHash`。重新连接后，用 `write` 创建一个远端文件。
4. 对于[执行主机](../../../../packages/experimental/exec-host-ssh/README.zh.md)，协议 2.0 默认使用 `daemon-2.js`。如果手动设置了 `daemonPath`，请为每个主版本指定独立的路径。重新连接，在执行主机上验证写入功能。
