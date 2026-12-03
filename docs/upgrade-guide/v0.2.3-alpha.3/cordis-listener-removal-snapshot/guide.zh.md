---
kind: upgrade-guide
description: "活跃 dispatch 中在其轮次之前被注销的监听器不再执行；各分发模式都会跳过它，`waterfall` 链继续到下一个监听器。"
---

# 活跃 dispatch 中被移除的监听器不再执行

[English](guide.md) | 中文

## 变更

此前每次分发都会对监听器拍快照，即使某个监听器在同一次分发中已被注销，它仍会被调用；注销只对之后的分发生效。现在 `ctx.on()` 返回的 disposer 会把监听器标记为已移除，`ctx.emit()`、`ctx.parallel()`、`ctx.serial()`、`ctx.bail()`、`ctx.waterfall()` 与 `ctx.events.dispatch()` 都会跳过在其轮次之前被移除的监听器。`waterfall` 链会继续到下一个监听器；`ctx.events.dispatch('waterfall', …)` 返回的回调若对应监听器已被移除，则改为调用它的 `next` 参数。在活跃 update 期间被移除的 `internal/update` 监听器会委托给 `next`，而不是执行。

影响范围：在同一次分发中由另一个监听器注销某监听器、或 dispose 其所属 fiber 的插件，以及在后续移除之前就解析 `ctx.events.dispatch()` 的代码。分发期间新增的监听器仍然等到下一次分发。

## 迁移

1. 如果某项工作必须在移除监听器的那次分发中完成，请在调用 disposer 之前完成。
2. 在 `waterfall` 链中，不要依赖被移除的监听器产生中间值；链会跳到下一个仍注册的监听器，因此请把该步骤移到保持注册的监听器上。
3. 用一个事件上的两个监听器验证：让第一个 dispose 第二个。现在一次分发只会调用第一个，而此前两个都会执行。
