---
kind: upgrade-guide
description: "Bash 和 PowerShell 提供方将共享的本地执行器列为对等依赖，并通过 resolve() 校验设置。"
---

# 更新本地 shell 提供方的导入

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-bash-local` 和 `@deepseek-ai/dsh-pwsh-local` 新增了对等依赖（peer dependency）`@deepseek-ai/dsh-shell-local`。共享执行器依赖 `@deepseek-ai/dsh-timeout` 和 `@deepseek-ai/dsh-error`。两个提供方不再导出 `assertServiceableBashConfig` 和 `assertServiceablePwshConfig`。随产品发布的 profile 无需更改配置。

使用 `onExpiry: 'kill'` 时，只有执行器自己的定时器先到期才会报告 `timedOut: true`。若调用方先取消，即使原因也使用 `BASH_TIMEOUT`，准备中的 `execute()` 仍以原取消原因拒绝，运行中的命令则报告 `aborted: true`。对于 `'kill'` 和 `'none'`，在 `done` 完成后、首次读取 `result()` 前取消请求不会再改变结果。

`resolve()` 校验预算失败时抛出 `LocalShellError`。提供方设置无效时，工具结果会记录错误名称和 `LOCAL_SHELL_INVALID_CONFIG`，返回给模型的文本保持不变。

## 迁移

1. 如果手动管理对等依赖，请在 `package.json` 中添加与提供方版本相同的 `@deepseek-ai/dsh-shell-local`，并保留 `@deepseek-ai/dsh-timeout` 和 `@deepseek-ai/dsh-error`。仍按原方式挂载具体提供方。
2. 删除对上述两个校验函数的调用。在已挂载的提供方上调用 `ctx.shell.resolve(request)` 即可校验当前设置并得到命令执行参数，无需启动进程。
3. 确认提供方能正常加载，且 `ctx.shell.resolve({ command: 'echo ok' })` 返回配置的超时时间和输出上限。遇到 `LOCAL_SHELL_INVALID_CONFIG` 时，请修正提供方设置。遇到 `LOCAL_SHELL_INVALID_REQUEST` 时，请修正单次调用的覆盖值。
4. 处理准备阶段的取消时，请捕获 `execute()` 的拒绝原因。获取句柄后，请读取 `result()` 中的标记来判断命令的停止原因。
