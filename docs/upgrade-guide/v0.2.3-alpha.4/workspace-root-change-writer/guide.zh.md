---
kind: upgrade-guide
description: "`workspace-root/change` 用 `environment` 记录会话跟随的已保存环境；自己追加这条事件的插件会丢掉这条记录，所以每一次改动都要经过 `ctx.workingDirectory`。"
---

# `ctx.workingDirectory` 是 `workspace-root/change` 的唯一写入方

[English](guide.md) | 中文

## 变更

`workspace-root/change` 新增可选的 `environment: { id, additionalRoots }`：会话跟随的已保存环境，以及从它抄来的其余目录。每条事件都写完整状态，所以没有 `environment` 的事件表示会话不跟随任何环境。0.2.3-alpha.4 版本把选中的执行主机以 `{ id, cwd }` 存在同一个名字下；不能指望该版本打开本版本在工作区里创建的会话。[类型确认记录](../../../persistence-changes/2026-12-07-workspace-root-change-session-environment.zh.md)记录了读取规则；会话格式版本不变。

现在由 `WorkingDirectoryService` 写每一条这样的事件，并原样带上本次不改的部分。自己调用 `session.append('workspace-root/change', …)` 的插件仍能编译，但它写出的事件会终止会话的环境记录：会话失去其余目录的写授权，模型上下文里也不再列出它们，直到下一轮开始。只有自己追加这条事件的插件受影响。

## 迁移

1. 把追加的执行主机选择改为调用服务，它会保留目录和跟随的环境：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { Session } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-working-directory'

   declare const ctx: Context
   declare const session: Session

   ctx.workingDirectory.setHost(session, { id: 'ssh-build-box', cwd: '/srv/app' })
   ctx.workingDirectory.setHost(session, undefined)
   ```

2. 移动会话的目录仍然用 `ctx.workingDirectory.set(agent, path)`。
3. 确认源码里没有地方追加这条事件：`git grep -n "append('workspace-root/change'"` 只列出工作目录服务，以及模拟已存日志的测试。
