---
kind: upgrade-guide
description: "Session 只能使用为它添加的执行主机，exec-host-policy 插件的 `allowHostSwitch` 设置已移除。"
---

# Session 只使用为它添加的执行主机

[English](guide.md) | 中文

## 变更

此前，每个 Session 都可以使用每一台已注册的执行主机；在 `switch` 风格下，`allowHostSwitch` 设置决定是否提供 `list_host` 和 `change_host`。

现在每个 Session 都有一份允许的机器列表，在插件更改它之前，列表中只有本机；模型只能指定列表中的机器。列表之外的机器按风格报告：`switch` 风格以 `HOST_NOT_ALLOWED` 拒绝所选的机器；`parameter` 风格把这样的主机名作为无效参数拒绝，并在列表不包含本机时以 `HOST_NOT_ALLOWED` 拒绝省略的参数；`prefix` 风格只提供列表中主机的副本，因此其他主机的带前缀名称属于未知工具。只有列表包含多于一台机器时，模型才能切换主机：此时 `switch` 风格提供 `list_host` 和 `change_host`，模型上下文会标明路径所在的主机。对列表不包含本机的 Session，`ctx.workingDirectory.set()` 改到另一个目录会以 `HOST_NOT_ALLOWED` 失败，除非它指明列表中的某台主机。Session 的调用在执行主机上运行期间，创建或进入 worktree 以 `WORKTREE_HOST_UNSUPPORTED` 失败。列表不包含本机的 Session 可以运行程序；列表限制的是这些程序的工具调用。

`setCurrentHost` 现在要求机器在列表中（否则抛出 `ExecHostSelectionError`）。`SkillLookupOptions.hostIsOnlyMachine` 默认为 `false`：要得到原先的单机读取方式，请在向 `ctx.skills.list`、`snapshot` 或 `get` 传入 `host` 时同时传入 `true`；省略它时还会读取本机的 skill（技能）根目录。

`allowHostSwitch` 设置以及服务的 `allowHostSwitch` 字段已移除；仍然设置该键的 profile 可以加载，该键不起作用。

受影响的是注册了执行主机并依赖模型能够到达这些主机的 profile、读取 `allowHostSwitch` 或向 skill 查找传入 `host` 的插件，以及在升级前选择过执行主机的 Session；在 `switch` 风格下，这样的 Session 在该主机上的调用以 `HOST_NOT_ALLOWED` 失败。

## 迁移

1. 从 `cordis.yml`、`cordis.patch.yml` 和 overlay 的 `exec-host-policy` 行中移除 `allowHostSwitch`。
2. 添加每个 Session 可以使用的主机。[执行主机 bundle](../../../../packages/experimental/client-ui-exec-host/README.zh.md) 会添加人选择的主机；否则由 Host 插件在 Session 启动时调用 [exec-host-policy 服务](../../../../packages/experimental/exec-host-policy/README.zh.md)：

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
4. 升级前选择过执行主机的 Session，请在新的 Session 中继续。
5. 确认列表包含两台机器的 Session 的 `change_host` 能到达这两台机器，并拒绝列表之外的主机。
