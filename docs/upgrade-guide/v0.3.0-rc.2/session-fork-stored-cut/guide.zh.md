---
kind: upgrade-guide
description: "`session.fork` 不再继承冷读取为崩溃 Session 补出的轮次结束事件，并拒绝把该事件作为 `atSeq`。"
---

# `session.fork` 只在已存储事件处截断

[English](guide.md) | 中文

## 变更

进程在某一轮次中途停止的 Session，其已存储 log 以这个未结束的轮次结尾。在不恢复它的情况下读取它，会在内存中用一个原因为 `interrupted` 的 `turn/end` 结束该轮次；只有下次以写入方式打开该 Session（恢复它就会这样做）时，已存储 log 才会得到这个事件。

在 0.3.0-rc.2 中，`session.fork` 把这个内存中的结束事件当作来源的一部分。对这样的 Session，不带 `atSeq` 的请求把该结束事件选为最近已结束轮次，子会话继承崩溃的轮次和该结束事件。`atSeq` 指向该结束事件的请求同样成功。

下一个版本只从已存储事件中选择截点。对最后一轮崩溃、此后未以写入方式打开过的已存储 Session：

- 不带 `atSeq` 的请求在最近已存储的已结束轮次处 fork，因此子会话不含崩溃的轮次。崩溃的轮次是唯一一轮时，请求以 `session/fork-unavailable` 失败。
- `atSeq` 指向内存中结束事件的请求以 `session/fork-unavailable` 失败。
- `atSeq` 指向崩溃轮次内某个已存储事件的请求与之前一样成功；子会话以原因 `forked` 结束该轮次。

live 的 Session、每个轮次都已结束的 Session，以及已恢复过的崩溃 Session 不受影响。进程内调用 `ReadonlySessionData.fork` 的代码遵循同一规则：位于或超过 `persistedEventCount` 的截点抛出错误码为 `INVALID_BOUNDARY` 的 `SessionForkError`。

## 迁移

1. 要让 fork 包含崩溃 Session 的最后一轮，先恢复它（例如在 Web 或 Desktop 中打开它，或向它发送提示），再调用 `session.fork`。恢复会存储 `interrupted` 结束事件。
2. 要在不恢复的情况下 fork，把最后一个已存储事件的 `seq` 作为 `atSeq` 传入。子会话继承未结束的轮次，并以 `forked` 结束它。
3. 对没有已存储的已结束轮次的 Session，处理 `session.fork` 返回的 `session/fork-unavailable`。
4. 在对为读取而打开的数据调用 `ReadonlySessionData.fork` 的代码中，选择小于 `persistedEventCount` 的 `at`。
5. 读取子会话确认结果：对显式截点，其 `inheritedEventCount` 等于 `atSeq + 1`，且继承的事件中没有来源尚未存储的、原因为 `interrupted` 的 `turn/end`。
