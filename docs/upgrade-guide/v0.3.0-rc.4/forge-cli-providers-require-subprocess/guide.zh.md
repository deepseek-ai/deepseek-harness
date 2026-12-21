---
kind: upgrade-guide
description: "GitHub 与 GitLab forge 提供方现在注入 `subprocess` 服务，没有该服务的组合里挂载它们将不再注册提供方。"
---

# GitHub 与 GitLab forge 提供方需要 `subprocess` 服务

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-experimental-forge-github` 与 `@deepseek-ai/dsh-forge-gitlab` 的 `inject` 新增 `subprocess`，此前只有 `forge`。`ghCommand` 或 `glabCommand` 是不带路径的命令名时，两者每次运行前都通过 `ctx.subprocess.resolveExecutable` 在宿主的 `PATH` 上查找它，因此未安装的命令行工具在 Windows 上也和其他系统一样报告为 `tool-missing`。

挂载了其中任一提供方、却没有 `subprocess` 提供方的组合会受影响：插件等待该服务，不注册提供方，`ctx.forge` 不服务任何 GitHub 或 GitLab 主机。随附的 profile 不受影响，因为 base 插件包挂载了 `@deepseek-ai/dsh-subprocess-local`，Forge 插件包叠加在它之上。手写的 `cordis.yml`，或以 `ctx.plugin()` 挂载这两个提供方的程序，在没有挂载 `subprocess` 提供方时受影响。

## 迁移

1. 在 forge 提供方之前挂载一个 `subprocess` 提供方，在 `cordis.yml` 中：

   ```yaml
   - name: '@deepseek-ai/dsh-subprocess-local'
   - name: '@deepseek-ai/dsh-experimental-forge'
   - name: '@deepseek-ai/dsh-experimental-forge-github'
   ```

   或在代码中，用 `@deepseek-ai/dsh-subprocess-local` 的默认导出执行 `await ctx.plugin(LocalSubprocessRuntime)`。
2. 确认提供方已注册：`ctx.forge.repositoryFromRemote('https://github.com/owner/name.git')` 返回一个仓库，代码评审页列出该主机。
