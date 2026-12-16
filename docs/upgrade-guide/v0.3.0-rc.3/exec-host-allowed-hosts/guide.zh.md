---
kind: upgrade-guide
description: "Session 只能使用为它添加的执行主机，exec-host-policy 插件的 `allowHostSwitch` 设置已移除。"
---

# Session 只使用为它添加的执行主机

[English](guide.md) | 中文

## 变更

此前，每个 Session 都可以使用每一台已注册的执行主机：`parameter` 和 `prefix` 风格接受任何已注册的主机，`switch` 风格在插件的 `allowHostSwitch` 设置为 true 时提供 `list_host` 和 `change_host`。

现在每个 Session 都有一份允许的机器列表，在插件更改它之前，列表中只有本机。在每种风格下，模型只能指定列表中的机器，机器不在列表中的工具调用以 `HOST_NOT_ALLOWED` 失败。只有列表包含多于一台机器时，模型才能切换主机：此时 `switch` 风格向该 Session 提供 `list_host` 和 `change_host`，模型上下文会标明路径所在的主机。列表不包含本机的 Session 不能移动其本地目录：`ctx.workingDirectory.set()` 和进入 worktree 都以 `HOST_NOT_ALLOWED` 失败。`allowHostSwitch` 设置以及服务的 `allowHostSwitch` 字段已移除。仍然设置该键的 profile 可以加载，该键不起作用。

受影响的是注册了执行主机并依赖模型能够到达这些主机的 profile、读取 `allowHostSwitch` 的插件，以及在升级前选择过执行主机的 Session。这样的 Session 没有列表，因此它在该主机上的工具调用以 `HOST_NOT_ALLOWED` 失败。

## 迁移

1. 从 `cordis.yml`、`cordis.patch.yml` 和 overlay 的 `exec-host-policy` 行中移除 `allowHostSwitch`。
2. 添加每个 Session 可以使用的主机。[执行主机 bundle](../../../../packages/experimental/client-ui-exec-host/README.zh.md) 会添加人选择的主机。没有这个 bundle 的 profile 需要一个 Host 插件，在 Session 启动时调用 [exec-host-policy 服务](../../../../packages/experimental/exec-host-policy/README.zh.md)：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type {} from '@deepseek-ai/dsh-agent'
   import type {} from '@deepseek-ai/dsh-exec-host-policy'

   export const inject = ['execHostPolicy']

   export function apply(ctx: Context): void {
     ctx.on('agent/created', ({ agent, source }) => {
       const { parentSession, isSeeded } = agent.session.header
       if (source === 'resume' || parentSession !== undefined || isSeeded) return undefined
       ctx.execHostPolicy.setAllowedHosts(agent.session, [
         { kind: 'local' },
         { kind: 'exec-host', id: 'build', cwd: '/srv/build' },
       ])
       return undefined
     })
   }
   ```

   恢复的 Session、fork 和子 Session 保留其日志中记录的列表。
3. 在插件中，把对 `allowHostSwitch` 的读取替换为 `ctx.execHostPolicy.canSwitchHosts(session)`。
4. 对于升级前选择过执行主机的 Session，请在新的 Session 中继续其工作。
5. 启动一个列表包含两台机器的 Session，确认在 `switch` 风格下模型的工具包含 `change_host`，它能到达这两台机器，并且拒绝列表之外主机的名称。
