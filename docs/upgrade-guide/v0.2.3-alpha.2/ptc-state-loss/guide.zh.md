---
kind: upgrade-guide
description: 自定义持久 PTC 提供方需要报告环境失效，模型才能在宿主重置后收到提醒。
---

# 持久 PTC 提供方的状态丢失通知

[English](guide.md) | 中文

## 变更

此前，提供方的 `release(agent)` 成功返回后，`PtcToolRegistry.reset(agent)` 就会排入一条模型提醒。现在注册表收到 `ptc-runtime/state-lost` 后投递提醒。内置 Node 提供方已发出该事件。

## 迁移

1. 在启用 `retainsState` 的自定义 `PtcRuntime` 中，先前可用的环境永久失效时调用一次 `ctx.emit('ptc-runtime/state-lost', this, owner)`。传入交给 `run` 的同一个 `stateOwner` 对象。
2. 释放一个保存了变量的环境，确认 Agent 的下一个模型请求收到提醒。再次释放同一所有者时应无新增提醒。
