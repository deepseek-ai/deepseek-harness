---
kind: upgrade-guide
description: "执行环境改用线协议 1.0，并把 SSH 守护进程安装在以协议 major 命名的路径，因此整数协议 3 的守护进程会被拒绝，而不是被替换。"
---

# 执行环境的守护进程改用协议 1.0

[English](guide.md) | 中文

## 变更

在 0.2.3-alpha.3 中，`@deepseek-ai/dsh-environment` 用单个整数 `3` 标识线协议，两端必须完全相等；[`@deepseek-ai/dsh-environment-ssh`](../../../../packages/experimental/environment-ssh/README.zh.md) 把守护进程安装在远程 `~/.cache/dsh/environment/daemon.js`。

升级后，协议是 `{ major: 1, minor: 0 }`，并附一份能力清单，协议 1.0 中该清单为空。守护进程产物首行在包版本和 Node 范围旁给出这两项，`auth` 握手也会交换它们。默认远程路径带上 major，即 `~/.cache/dsh/environment/daemon-1.js`，因此不会指向 0.2.3-alpha.3 的文件。显式设置的 `daemonPath` 仍可指定其他路径。

SSH 提供方会复用 major 相同的已安装守护进程，替换版本相同但字节不同的文件，并且绝不替换或降级其他协议的守护进程。某个 `daemonPath` 同时被 0.2.3-alpha.3 的 Harness 使用、且其中是协议 3 的守护进程时，该文件会被拒绝：提供方报告 `ENVIRONMENT_DAEMON_UPGRADE_REQUIRED`，写明该文件、其版本和协议 3，保持文件不变，并在该环境重新加载之前停止连接它。在这样的共用路径上，0.2.3-alpha.3 的提供方也会以 `ENVIRONMENT_SSH_DAEMON_INCOMPATIBLE` 拒绝新的守护进程。

受影响的有：每个 `environment-ssh` 注册项，包括 `@deepseek-ai/dsh-environment-ssh-config` 贡献的别名。`@deepseek-ai/dsh-environment-local` 启动本发布自带的守护进程，不安装文件。

## 迁移

1. 在每台运行 SSH 环境的机器上升级 `dsh`。使用默认路径时，下一次调用会安装 `daemon-1.js`，无需其他操作。首次连接时，目标机器（失败时改由宿主）还会从 npm 注册表获取固定版本的 ripgrep；在受限网络中，请将 `npmRegistry` 设为提供该包的镜像。
2. 目标机器针对协议 3 的守护进程报告 `ENVIRONMENT_DAEMON_UPGRADE_REQUIRED` 时，升级所有使用该 `daemonPath` 的 Harness，检查后删除协议 3 的文件，再重启 `dsh`；下一次调用会在该处安装新的守护进程。若要在该机器上保留 0.2.3-alpha.3 的 Harness，则改为给每个 Harness 设置不同的 `daemonPath`。
3. 原先的 `~/.cache/dsh/environment/daemon.js` 只服务 0.2.3-alpha.3 的 Harness；确认已没有这样的 Harness 连接该机器后，检查并删除它。
4. 在目标机器上用 `head -1 <daemonPath>` 确认：该行显示 `"protocol":{"major":1,"minor":0}` 和 `"capabilities":[]`，并且该处的下一次调用不再出现上述任一错误码。
