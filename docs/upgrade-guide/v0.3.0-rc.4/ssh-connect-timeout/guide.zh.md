---
kind: upgrade-guide
description: "执行主机的 SSH 连接现在会在 10 秒后超时，除非将提供方的 `connectTimeoutMs` 设为更大的值。"
---

# SSH 执行主机的连接在 10 秒后超时

[English](guide.md) | 中文

## 变更

`exec-host-ssh` 现在会为其发起的每次 SSH 连接传入 `ConnectTimeout`。其 `connectTimeoutMs` 设置默认为 10000，因此如果目标的 SSH 连接需要超过 10 秒才能建立，就会在注册表的 60 秒打开时限之前失败。这类目标此前能够连接，例如网络较慢，或服务器延迟了初始 SSH 握手。提供方的值优先于 SSH 配置文件中的 `ConnectTimeout`。注册表的 `connectTimeoutMs` 仍限制整个打开过程，包括 Node 和守护进程的准备。

## 迁移

1. 对于显式配置的 SSH 执行主机，在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 的 `exec-host-ssh` 行上，将 `connectTimeoutMs` 设为最慢连接所需的毫秒数。对于 `exec-host-ssh-config` 贡献的别名，在该提供方的行上设置 `ssh.connectTimeoutMs`。设为 60000 可恢复此前对 SSH 连接尝试的等待时间。
2. 从该目标的 OpenSSH 配置文件中移除 `ConnectTimeout`，或把它的值移到提供方设置中；提供方的命令行选项优先。
3. 再次连接到该主机，例如添加其文件夹或在该主机上运行工具调用，确认连接能够打开。如果仍然超时，请调高该值。
