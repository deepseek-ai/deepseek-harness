---
kind: upgrade-guide
description: "`ArraySessionData` 与 `ReadonlyArraySessionData` 的构造函数新增第二个参数——创建它们的 `sessionData` 服务；服务实例随其插件过期，此后 `create`、`open` 与其数据的 `fork` 在触及存储之前拒绝。"
---

# 数组 Session 数据用它所绑定的 `sessionData` 服务构造

[English](guide.md) | 中文

## 变更

在 `@deepseek-ai/dsh-session-data` 中，`new ArraySessionData(log)` 与 `new ReadonlyArraySessionData(log)` 改为 `new ArraySessionData(log, service)` 与 `new ReadonlyArraySessionData(log, service)`。数据在整个生命周期内绑定这个 `sessionData` 服务——创建它的那个实例，并通过受保护的 `service` getter 取得它；之后挂载的服务永远不会接管这份数据。构造函数本身不会失败。

`SessionDataService` 实例随其插件卸载或原地 `fiber.restart()` 而过期。`SessionDataService.create` 与持久化 provider 的 `open` 在触及存储之前先调用受保护的 `assertLive(id)`，实例过期后以错误码 `SESSION_DATA_SERVICE_UNAVAILABLE`（此前只用于数组数据被拒绝的 `fork`）的 `HarnessError` 拒绝；随后 `createData(header, options)` 构造绑定服务自身的数据。服务支撑的数据的 `fork` 经绑定服务的 `create` 进入，子数据绑定同一个实例，因此 provider 重载或 restart 之后，旧 Session 数据的 fork 会被拒绝且不写入任何存储，正如该 Session 的持久化已损坏时那样；要 fork 它，通过当前服务重新打开该 Session。接替的服务永远不会接管既有数据，也没有服务把自己的数据移交给另一个服务。

`@deepseek-ai/dsh-session-data-persisted` 的 `ReadonlyPersistedSessionData` 同样改为 `(log, service, options?)`，并不再有受保护的 `ctx` 字段。直接构造数组数据、扩展这两个类、或提供 `sessionData` 服务的插件与测试受影响；`@deepseek-ai/dsh-agent-loop-testkit` 的 `MemorySessionDataService` 把数据绑定到自身，因此 mock 其 `create` 的测试要在已挂载的实例上调用原实现。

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

2. 在 `ReadonlyArraySessionData` 或 `ReadonlyPersistedSessionData` 的子类中，把服务转发给 `super(log, service)`，并用继承的 `service` getter 替换 `ctx` 字段；在 `sessionData` provider 中，存储成功后用 `this` 构造数据，并在覆写的 `open` 里先调用 `assertLive(id)`。
3. 原先跨 provider 重载 fork 数据的代码，改为通过当前的 `ctx.sessionData` 打开已存储的 Session，再 fork 打开得到的数据。
4. 用 `pnpm run typecheck` 与改动包的测试确认：没有只传一个参数的构造调用，provider 重载后的 fork 在触及存储之前以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝。
