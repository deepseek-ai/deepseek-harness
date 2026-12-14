---
kind: upgrade-guide
description: "SSH 执行主机的顶层 ripgrep 下载设置移入 `bootstrap`。"
---

# SSH ripgrep 下载设置移入 `bootstrap`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-exec-host-ssh` 原先从顶层字段读取 ripgrep 下载设置，现在只从 `bootstrap` 对象读取（受管理 Node 的设置也在其中），并在加载时拒绝旧字段：

| 旧字段 | 新字段 |
|---|---|
| `npmRegistry` | `bootstrap.ripgrep.sources`，即不带附加部分的注册表基础 URL 列表 |
| `downloadTimeoutMs` | `bootstrap.ripgrep.downloadTimeoutMs` |
| `ripgrepInstallTimeoutMs` | `bootstrap.ripgrep.setupTimeoutMs`，它限制所有下载尝试以及校验、上传和安装的总时长 |
| `downloadStallTimeoutMs` | `bootstrap.downloadStallTimeoutMs`，它也限制 Node 下载源和校验值的探测时间 |

默认值不变。受影响的是设置了任一旧字段的提供方配置行，包括 `@deepseek-ai/dsh-exec-host-ssh-config` 的 `ssh` 设置。

## 迁移

1. 在每个 `@deepseek-ai/dsh-exec-host-ssh` 配置行和每个 `@deepseek-ai/dsh-exec-host-ssh-config` 的 `ssh` 对象中，将每个旧字段移到对应的新字段。将 `npmRegistry: <url>` 写为 `bootstrap.ripgrep.sources: [<url>]`。下载源不能包含凭据、查询参数或片段；对于需要认证的注册表 URL，请改用无需这些部分即可提供固定 tarball 的镜像，或用 `bootstrap.ripgrep.file` 指定本地 ripgrep 可执行文件。
2. 启动 dsh，并在该 SSH 执行主机上运行 `grep`。配置加载时不报未识别字段错误，搜索在目标机器上运行。参阅 [二进制文件准备参考](../../../../packages/experimental/exec-host-ssh/README.zh.md#binary-bootstrap)。
