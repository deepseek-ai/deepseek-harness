---
kind: upgrade-guide
description: "timer 服务键现在是 `std:timer`；注入 `timer` 的插件不再激活，`ctx.timer` 由 `ctx.std.timer` 取代。"
---

# Timer 服务迁移到 `std:timer`

[English](guide.md) | 中文

## 变更

Cordis 将官方服务移入 `std` 命名空间。本版本迁移随仓库收录的 Timer 服务：服务键现在是 `std:timer`，可通过 `ctx.std.timer`（或 `ctx.get('std:timer')`）读取，`ctx.timer` 已移除。`ctx.timeout()`、`ctx.interval()`、`ctx.throttle()` 和 `ctx.debounce()`，以及已弃用的 `ctx.setTimeout()` / `ctx.setInterval()` 别名仍混入 `ctx`，但调用插件必须注入 `std:timer`。`@deepseek-ai/cordis-plugin-timer` 仍提供该服务，`TimerService` 导入不变。HMR、动态插件沙箱和生成目录已同步更新；若下游插件注入 `timer` 或读取 `ctx.timer`，需要迁移。

## 迁移

1. 在所有 `inject` 数组、`ctx.inject()` 列表、`@Inject()` 装饰器以及 `ctx.get()` / `ctx.provide()` / `ctx.isolate()` / `ctx.intercept()` 调用中，把 `timer` 改为 `std:timer`。
   ```diff
   - export const inject = ['timer']
   + export const inject = ['std:timer']
   ```
2. 把直接读取 `ctx.timer` 改为 `ctx.std.timer`（或 `ctx.get('std:timer')`）。混入的 helper 方法名称不变；消费插件调用前声明 `inject: ['std:timer']`。
3. 如果配置或测试夹具直接写 timer 服务名，按同样方式更新服务键；Loader 行的 `id` 可以继续使用 `timer`。
4. 确认插件源码中不再有 `'timer'` 服务键、`ctx.timer` 读取或 `inject: ['timer']`，再加载插件并验证 timeout 与 interval helper 正常工作。
