---
kind: upgrade-guide
description: "以显式为空的 seed 创建没有 fork lineage 的 Session 时不再追加 `session/end-seed`；结果与省略 seed 创建的全新 Session 相同。"
---

# 空 seed 创建全新的 Session

[English](guide.md) | 中文

## 变更

此前，以显式为空的 `seed`（`[]`）创建没有 fork lineage（`meta.isSeeded` 为 false 或省略）的 Session 时，会在 seq 0 追加一个普通的 `session/end-seed {}` 标记，而不带 seed 的创建不追加任何事件。现在两者的日志都为空。涉及的调用是以 `ctx.sessionData.create(buildSessionHeader(id), { seed: [] })` 创建数据后调用 `Session.fromData(data, { mode: 'create' })` 或 `ctx.sessions.prepareFromData(data, { mode: 'create' })`，以及 `ctx.agents.create({ sessionId, seed: [] })`。

受影响的是在进程内向这些调用传入空 seed 的插件和嵌入 DSH 的应用。它们会观察到两处差异：

- 日志在 seq 0 没有 `session/end-seed`，因此之后每个事件的 `seq` 都小 1。
- `@deepseek-ai/dsh-permission-presets` 把该 Session 视为新会话：创建 Agent 时记录配置的 `defaultPreset` 及其沙箱模式和审批策略，而不是保留组合默认值。

以非空 seed 创建和恢复（`ctx.agents.resume()`、`Session.fromData(data, { mode: 'restore' })`、`ctx.sessions.prepareFromData(data, { mode: 'restore' })`，或对已打开的 Session 数据使用 `mode: 'restore'`）时，除非日志已经以该标记结尾，否则仍会追加它；恢复空的已存日志时同样追加。fork 子会话（`meta.isSeeded: true`）仍然必须提供 seed（可以为空），并且仍会得到它的 `{ inherited: true }` 标记。已存储的 Session 日志和 Session 格式不变。

## 迁移

1. 创建全新的 Session 时省略 `seed`；空数组现在得到相同的结果。
2. 当 Session 必须算作已有历史时，用 `ctx.agents.resume({ resumeSessionId })` 恢复已存储的 Session，或用 `ctx.sessionData.open(id, { mode: 'write' })` 打开它的数据，再用 `ctx.sessions.prepareFromData(data, { mode: 'restore' })` 构造 Session（[Session 数据服务](../session-data-package/guide.zh.md)）。否则把它的非空历史作为 `seed` 传入。
3. 更新期望以空 seed 创建的 Session 在 seq 0 出现 `session/end-seed`、或依赖其后序号的代码和测试。
4. 确认用 `ctx.sessionData.create(buildSessionHeader(id), { seed: [] })` 创建的 Session 数据与由 `Session.fromData(data, { mode: 'create' })` 构造的 Session 不包含事件；在挂载了 `@deepseek-ai/dsh-permission-presets` 的组合中，再确认以 `seed: []` 创建的 Agent 记录了配置的 `defaultPreset`。
