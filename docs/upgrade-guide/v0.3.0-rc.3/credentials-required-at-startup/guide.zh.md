---
kind: upgrade-guide
description: "`credentials` 条目无法激活的 profile 现在会在启动时停止，不再在没有凭据存储的状态下启动。"
---

# `credentials` 条目在启动时成为必需项

[English](guide.md) | 中文

## 变更

id 为 `credentials` 的 Loader 条目加入了启动时必须激活的条目。此前，`credentials` 条目激活失败只输出一条警告，进程继续运行；随附的 `web` profile 随后不会打印访问地址，因为 token 认证要等凭据存储。现在 `dsh` 会打印 `startup failed`，列出 `credentials (required)` 和提供方的报错，保存启动诊断，并以退出码 1 结束。Desktop 会显示启动恢复对话框。

所有启用了 id 为 `credentials` 的条目的 profile 都受影响，包括在这个 id 下用其他提供方替换 `@deepseek-ai/dsh-credentials-local` 的组合。随附的 profile 中，`web`、`acp`、`sdk` 和 `sdk-preset` 启用了该条目，Desktop 也是。`headless` 禁用了它，`sdk-minimal` 和 `cua-mcp` 不包含它；这三个不受影响。

随附的提供方在以下情况无法激活：`$DSH_HOME/.credentials.yaml` 的 YAML 无效、`version` 不受支持、`refs` 或 `records` 中有不合规的条目、权限位超出属主，或文件无法读取。

## 迁移

1. 启动应用。启动因 `credentials (required)` 停止时，阅读这一行下面提供方的报错。
2. 文档被拒绝时，修正报错指出的那一行，或者把文件改名后以空凭据启动，再重新登录并填写 API Key。权限错误时，运行报错里给出的 `chmod 600` 命令。
3. 必须在没有凭据存储的情况下运行的组合，在它的 patch 里禁用这个条目：

   ```yaml
   - id: credentials
     disabled: true
   ```

4. 再次启动，确认不再出现 `startup failed` 报告；对 `dsh web`，确认打印了访问地址。
