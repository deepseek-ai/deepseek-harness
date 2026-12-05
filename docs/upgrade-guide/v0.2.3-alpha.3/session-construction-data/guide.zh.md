---
kind: upgrade-guide
description: "Session 构造消费可写 Session 数据；旧静态工厂与 SessionStore 创建/fork 重载被移除。"
---

# 从 Session 数据构造 Session

[English](guide.md) | 中文

## 变更

`Session.create`、`Session.fromRestore`、`SessionStore.create(id, options)`、`SessionStore.prepare(id, options)` 与 `SessionStore.fork` 已移除，隐式 `session-<n>` id 也一并移除。`CreateSessionOptions`、`PrepareSessionOptions`、`RestoredSessionOptions` 与 `SessionForkSource` 被删除。调用方必须先通过 `ctx.sessionData` 取得可写 Session 数据。

剩余的构造路径使用 `SessionData`：

- `ctx.sessionData.create(id, meta?, options?)` 构建头部并创建新数据；`create(header, options?)` 接受由 `buildSessionHeader(id, meta?)` 构建的完整头部。
- `ctx.sessionData.open(id, { mode: 'write' })` 打开已存数据；构造其 Session 时使用 `mode: 'restore'`。
- `parentData.fork(childId, { at, meta? })` 生成可写子数据；`at` 必填。
- `ctx.sessions.prepare(data, options)` 使用 Store 投影同步构造尚未进入、尚未公告的 Session，数据所有权仍归调用方。
- `Session.fromData(data, options)` 是不经过 Store 的静态构造入口，所有权同样归调用方。

Store 发布保持显式：`await data.flush()`，然后在拥有者 fiber effect 中 `enter` 并 `announce` Session；teardown 后由调用方关闭数据。自定义 provider 实现 protected `createData(header, options)` 钩子；基类实现两个 `create` 重载。

Session 文件、头部、事件、fork 血缘字段与存储数据格式不变。只调用 Agent 或 Session Controller 公开操作无需修改数据层。

## 迁移

应用通常通过 Agent Loop（`ctx.agents.create`、`ctx.agents.resume`）创建与恢复 Session；只有直接嵌入 Session 层时才使用下面的原子接口。迁移流程如下：

1. 先构建数据，再构造 Session。把 `Session.create(id, seed, header)` 替换为 `ctx.sessionData.create(header, { seed })` 加 `Session.fromData(data, { mode: 'create' })`；实时 Session 则使用 `ctx.sessions.prepare(data, { mode: 'create' })`，随后 `await data.flush()` 并执行 enter/announce 生命周期。带 seed 创建时用 `buildSessionHeader(id, meta)` 构建头部。
2. 把恢复调用替换为 `await ctx.sessionData.open(id, { mode: 'write' })`，再使用 `Session.fromData(data, { mode: 'restore' })`，或 `ctx.sessions.prepare(data, { mode: 'restore' })` 后发布。`Session.fromRestore` 没有单独替代，因为头部、seed 校验与事件状态接纳现在由 provider 创建或打开数据时完成。
3. 把 `ctx.sessions.fork(source, boundary, childId)` 替换为 `source.readonlyView().fork(childId, { at: boundary })`，再把子数据交给 `ctx.agents.createFromData`，或通过 `ctx.sessions.prepare`、`await child.flush()`、`enter` 与 `announce` 准备并发布。必须显式传 boundary；旧方法的隐式末事件与生成 id 默认值已移除。fork 默认继承源 `cwd`，由 `meta.cwd` 覆盖；其他 metadata 仍由调用方提供。
4. 低层生命周期在同一个所有权 effect 中按顺序使用 `prepare(data, options)`、`await data.flush()`、`enter(session)` 与 `announce(session)`。数据所有权留在调用方，并在 teardown 后关闭。
5. 删除对已移除选项与来源类型的使用。头部元数据使用 `SessionHeaderMeta`；构造 mode 使用 `SessionConstructionOptions`。
6. 调用增强 Store 方法或 `Session.readonlyView` 的程序导入 `@deepseek-ai/dsh-session-data` 并声明依赖。用类型检查确认未引用已移除符号，然后在宿主中验证创建、关闭、恢复与 fork。
