# Agent Note：Session 构造消费 Session 数据

Status: implemented
Archived: 2026-12-13

[English](2026-12-04-session-construction-over-data.md) | 中文

## 问题

Session 构造的头部与 seed 校验、存储所有权、fork 派生和 Store 发布分散在多个职责重叠的入口中。`Session.create` 与 `Session.fromRestore` 直接从借入或被接纳的数组构建脱离实例；Store 的构造与 fork 方法重复其中部分工作，并隐式铸造 id。数据服务已经创建、打开并 fork 相同材料，因此调用方面对两套校验、所有权与生命周期规则不同的构造模型。测试可以绕过 provider，而 Store 可用的 Session 也必须经由第二条构造路径才能从数据得到。

## 决策

Session 数据是构造材料的唯一生产者；`Session` 与 `SessionStore` 消费数据。

- `ctx.sessionData.create(id, meta?, options?)` 在内部构建当前格式头部并创建新数据或 fork 数据；`create(header, options?)` 重载接受完整头部。`open(id, { mode: 'write' })` 打开已存数据的写访问，`data.fork(childId, { at, meta? })` 通过 provider 创建可写子数据。这些操作拥有头部构建、seed 校验、格式迁移、崩溃修复与持久句柄获取。fork 默认继承源 header 的 `cwd`，由 `meta.cwd` 覆盖；其他 metadata 仍由调用方提供。
- `Session.fromData(data, options)` 是唯一公开 Session 构造入口。它通过数据重放 surface 并追加构造标记，但不进入 Store，也不接管数据。
- `SessionStore.prepare(data, options)` 使用 Store 的消息投影同步构造尚未进入、尚未公告的 Session。调用方保留所有权与顺序：必须在进入与公告前刷新数据。
- `SessionStore` 没有 fork 或发布方法。fork 从 `ReadonlySessionData.fork` 开始；得到的子数据交给 `AgentRegistry.createFromData`，或由调用方在拥有它的 fiber effect 中依次执行 `await data.flush()`、`sessions.enter` 与 `sessions.announce` 来发布。
- `SessionConstructionOptions` 是 `fromData` 与 `prepare` 共享的 `{ mode: 'create' | 'restore' }` 类型。调用方根据数据来源选择 mode：新数据或 fork 数据使用 `create`；打开的已存数据使用 `restore`。

### 所有权与失败

`prepare` 与 `Session.fromData` 把数据、句柄关闭、刷新与持久性顺序留给调用方。已进入的 Session 属于其 Store，进入者的 fiber effect 控制 detach 与 teardown。数据关闭与刷新属于 AgentLoop 事务或低层调用方。

### 明确排除项

Session 数据不携带构造 mode、生命周期状态或目标 Store。provider 不推断数据来自 create、open 还是 fork，`Session` 也不检查事件前缀来猜测。取得数据的调用方知道其来源，并显式提供 mode。持久化所有权、句柄获取与崩溃修复留在数据 provider；Store 所有权、事件发布、投影与 fiber 生命周期留在 Store。

## 备选方案

**在数据路径旁保留静态工厂。** 这会重复 provider 已经拥有的校验与快照逻辑，并允许调用方绕过拥有存储的数据服务构造 Session。已否决。

**给 Session 数据增加 mode 或构造标记。** 数据描述材料，而不是产生它的操作；保存可变生命周期 mode 会重复调用方知识，并在 open、fork 或修复后出现分歧。已否决，改为每个构造调用显式传选项。

**让 `SessionStore` 创建或发布 Session。** Store 创建会使其成为 provider 选择器，并把发布与存储获取耦合；发布封装仍会由调用方承担数据专用的 flush 与持久顺序，并重复每个发布者的进入与公告 effect。已否决；Store 只做准备。

**保留带 id 与边界默认值的 `SessionStore.fork`。** fork 派生依赖 provider 的父来源与持久子数据创建，隐式边界又隐藏了选定的稳定事件。因此 fork 属于数据，并且必须提供 `at`。

## 影响

- Host 扩展通过数据构造，并在拥有者的 fiber effect 或 Agent Loop 中发布；测试使用共享夹具或相同的公开原语。必须加载数据包才能使用增强的 Store 方法与 `Session.readonlyView`。
- 显式 mode、id、seed 与 fork 点取代隐式默认值。已存日志、头部、事件与持久化格式保持不变。
- 旧构造验收套件随其 API 一并删除；仍保留引擎行为的测试基于公开 Session 数据原语构造 Session。
- 对外可见的破坏性变更由 [Session 构造升级指南](../../../../docs/upgrade-guide/v0.2.3-alpha.3/session-construction-data/guide.zh.md)记录。

## 相关记录

- [Session 数据是一项服务，请求状态定义在其上](2026-12-01-session-data-service.zh.md)拥有数据 seam 与模块增强。
- [Session 定义与 Session Store 是独立包](2026-12-01-session-definitions-and-session-store.zh.md)拥有接口与类的拆分。
