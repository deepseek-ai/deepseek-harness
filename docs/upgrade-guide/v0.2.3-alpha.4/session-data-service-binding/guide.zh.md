---
kind: upgrade-guide
description: "`ArraySessionData` 与 `ReadonlyArraySessionData` 的构造函数新增第二个参数——数据要绑定的 `sessionData` 服务；`create` 与 `open` 在触及存储之前解析它，上下文解析不到时拒绝。"
---

# 数组 Session 数据用它所绑定的 `sessionData` 服务构造

[English](guide.md) | 中文

## 变更

在 `@deepseek-ai/dsh-session-data` 中，`new ArraySessionData(log)` 与 `new ReadonlyArraySessionData(log)` 改为 `new ArraySessionData(log, service)` 与 `new ReadonlyArraySessionData(log, service)`。数据在整个生命周期内绑定这个 `sessionData` 服务，并通过受保护的 `service` getter 取得它；之后挂载的服务永远不会接管这份数据。构造函数本身不会失败。

`SessionDataService.create` 与持久化 provider 的 `open` 在触及存储之前先用受保护的 `resolveService(id)` 从调用上下文解析该服务，解析不到时以错误码 `SESSION_DATA_SERVICE_UNAVAILABLE`（此前只用于数组数据被拒绝的 `fork`）的 `HarnessError` 拒绝；`createData` 通过第三个参数收到解析到的服务并用它构造数据。服务支撑的数据的 `fork` 经绑定服务的 `create` 进入，子数据绑定 `create` 在那一刻解析到的服务，因此 provider 重载或原地 `fiber.restart()` 之后，旧 Session 仍能 fork，子会话归当前 provider 所有。

`@deepseek-ai/dsh-session-data-persisted` 的 `ReadonlyPersistedSessionData` 同样改为 `(log, service, options?)`，并不再有受保护的 `ctx` 字段。直接构造数组数据、扩展这两个类、或提供 `sessionData` 服务的插件与测试受影响；`@deepseek-ai/dsh-agent-loop-testkit` 的 `MemorySessionDataService` 从自己的上下文解析服务，因此 mock 其 `create` 的测试要在已挂载的实例上调用原实现。

## 迁移

1. 把数据要绑定的 `sessionData` 服务作为第二个参数传给每处直接构造 `ArraySessionData` 与 `ReadonlyArraySessionData` 的调用，例如测试上下文上挂载的 Memory provider：

   ```ts
   import { Context } from '@deepseek-ai/cordis'
   import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
   import { checkSessionLog } from '@deepseek-ai/dsh-session'
   import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
   import { ArraySessionData } from '@deepseek-ai/dsh-session-data'

   declare const header: SessionHeader
   declare const events: SessionEvent[]

   const testContext = new Context()
   new MemorySessionDataService(testContext)
   const data = new ArraySessionData(checkSessionLog(header.id, header, events, undefined, 'snapshot'), testContext.sessionData)
   ```

2. 在 `ReadonlyArraySessionData` 或 `ReadonlyPersistedSessionData` 的子类中，把服务转发给 `super(log, service)`，并用继承的 `service` getter 替换 `ctx` 字段；在 `sessionData` provider 中，接收 `createData` 的第三个参数，并在存储成功后用它构造数据。
3. 用 `pnpm run typecheck` 与改动包的测试确认：没有只传一个参数的构造调用，provider 重载后的 fork 仍然成功。
