---
kind: upgrade-guide
description: "投影变更通知对每个被驱动事件发布一帧、以其值反映到的日志 watermark 标记，并在客户端可见单元首次被驱动时发布一次。"
---

# 投影变更通知按被驱动事件发布

[English](guide.md) | 中文

## 变更

`ctx.sessionProjections` 现在对每个事件分两遍驱动：state 遍折叠每个单元；view 遍把每个客户端可见单元的 state 与它上次比较过的引用比较并推导视图。由此有三点可观察结果：

- 在注册表驱动前推进了单元状态的读取（排在前面的 `session/event` 监听器调用 `stateOf`/`snapshot`/`checkpoint`）不再吞掉该事件的帧。监听器可能收到旧版本会丢弃的帧。
- `onChanged` 与 `onEventChanged` 的 `seq` 是值反映到的 watermark。`session.append([...])` 只驱动日志末尾的成员：监听器对整批收到一次调用，携带最后一个成员的 seq 与整批的最终值，而不再是每个成员一次调用。
- view 遍尚未比较过的客户端可见单元会在下一次被驱动的事件发布一次当前视图（它的首个观测值），即使该事件未改变其 state。Session 创建时就存在的单元仍然只发布相对其初始状态的变化。

host-only 单元仍不发布；快照、检查点、停止以及 restore/hydrate 读取不变。受影响方：变更通知监听器、`observeProjections` 订阅方、`SessionControl` `projection` 帧的消费方，以及统计帧数的测试。

## 迁移

1. 把每帧与每个已提交事件一一对应的消费方：把 `seq` 当作值反映到的 watermark。对一批追加，从最后一个成员 seq 处的单帧读取最终值；逐成员的值从日志推导。
2. 期望帧列表的测试：把一批的帧合并为最后一个成员 seq 处的一帧；接受每个客户端可见单元在首次被驱动事件处的一帧初始值（统计单个单元时按 `key` 过滤）；删除“先前的读取会抑制帧”的期望。
3. 验证方法：追加两成员的一批（`onEventChanged` 只调用一次，seq 为第二个成员、值为最终值），再在 Session 存在后注册一个客户端可见单元并追加任意事件（该单元发布一帧当前视图）。
