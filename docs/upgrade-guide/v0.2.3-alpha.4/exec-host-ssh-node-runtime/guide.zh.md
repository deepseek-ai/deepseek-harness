---
kind: upgrade-guide
description: "除非指定目标机器上已有的 Node 可执行文件，否则 SSH 执行主机会准备受管理的 Node 可执行文件。"
---

# SSH 执行主机默认准备 Node

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-exec-host-ssh` 原先在未配置 `node` 时从远程 `PATH` 查找 `node`，现在会准备受管理的运行时。已有的显式 `node` 配置仍会选用目标机器上已安装的可执行文件。

## 迁移

1. 要继续使用目标机器的 `PATH`，请在提供方的 YAML 配置中设置 `node: node`。对于发现的主机，改在 `@deepseek-ai/dsh-exec-host-ssh-config` 的配置中设置 `ssh.node: node`。
2. 在该 SSH 执行主机上运行一个函数，确认连接成功且未准备运行时。若要改用受管理的 Node，请不要设置 `node`，并参阅 [运行时配置参考](../../../../packages/experimental/exec-host-ssh/README.zh.md#node-runtime)。
