---
kind: upgrade-guide
description: "Bash 和 PowerShell 提供方将共享的本地执行器列为对等依赖，并通过 resolve() 校验设置。"
---

# 更新本地 shell 提供方的导入

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-bash-local` 和 `@deepseek-ai/dsh-pwsh-local` 新增了对等依赖 `@deepseek-ai/dsh-shell-local`，版本须匹配。两个包不再导出 `assertServiceableBashConfig` 和 `assertServiceablePwshConfig`。现有配置文件的键和命令设置保持不变。

## 迁移

1. 如果手动管理对等依赖，请在包的 manifest（元数据清单）中添加匹配版本的 `@deepseek-ai/dsh-shell-local`，并保留该提供方所需的 `@deepseek-ai/dsh-timeout`。
2. 删除对上述两个校验函数的调用。在已挂载的提供方上调用 `ctx.shell.resolve(request)` 即可校验当前设置并得到命令执行参数，无需启动进程。
3. 确认提供方能正常加载，且 `ctx.shell.resolve({ command: 'echo ok' })` 返回配置的超时时间和输出上限。无效的预算会在解析时触发错误。
