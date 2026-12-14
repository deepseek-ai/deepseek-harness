# Agent Note: 会话投影与命令生命周期日志

Status: implemented

[English](2026-07-27-session-projection-and-command-log.md) | 中文

## 问题

待办列表、目标和待生效的计划模式选择需要在重新加载后保留，并在各标签页间保持一致。客户端可能只加载了部分会话内容，若自行回放，就得在缺少部分历史的情况下复现 Host 的判断。只靠命令响应，其他标签页和恢复后的会话都无法获知执行结果。

## 决策

领域声明持久化事件和同步的 `init`、`apply` 状态转换。对客户端可见的单元通过 `wire.view` 返回完整值。记录待办列表等替换操作的领域写入完整的新值，使读取方无需在未知修订版本上应用补丁。`SessionProjectionMap` 为两端定义这些值的类型。

[会话数据](2026-12-07-session-state-ownership.zh.md)管理状态单元，[投影注册表](2026-08-19-session-projection-mandatory-seam.zh.md)管理视图和通知。依赖状态的读取方在激活时声明依赖并等待[注册](2026-10-12-session-projection-registration-handles.zh.md)完成。若注册表缺失时返回空投影，就会掩盖配置故障。

Host 可从带版本的检查点恢复并回放后缀。版本或身份不匹配的检查点不能复用。[缓存身份规则](2026-09-19-projection-cache-listing-identity-and-cached-rows.zh.md)区分只读取会话头的查询和还需要知道继承范围的状态计算。[列表摘要](2026-10-18-session-list-summary-projections.zh.md)只选取部分键。[观测决策](2026-08-25-session-observations-and-projection-owned-client-state.zh.md)规定如何一致地读取单个会话。

订阅基线携带 `asOfSeq`。[客户端存储](../../../../packages/api/session-controller/src/client/sessions/projection-store.ts)按键比较带序号的更新。迟到的基线无法覆盖更新的值。缓存值可填补缺失的键，但让位于带序号的值。组件通过 `useProjection` 读取结果。

[命令服务](../../../../packages/interaction/commands/src/index.ts)在调用已解析的命令之前记录 `command/run`，按 `commandId` 将其与 `command/done` 配对。这些事件可以出现在模型轮次之外。开始事件追加失败会阻止调用。未知命令没有处理函数的生命周期。[计划模式](../../../../packages/plan/plan-mode/src/index.ts)从这些记录派生待生效的选择，在步骤被接纳时记录 `plan/mode`。这样，回放时可以区分已选模式与生效模式。

## 备选方案

**通过不透明的读取函数返回计算结果。** 框架无法为转换状态创建检查点，也无法在冷读时恢复。单元定义同时提供初始化和增量回放。

**在客户端再次计算领域状态或维护第二张类型表。** 部分历史缺少早期输入。另一套实现和类型声明可能偏离 Host。

**通过独立 RPC 获取各投影，或用变更响应更新状态。** 这会增加往返和序号比较，还可能与更新的通知竞争。仅发送失效信号会迫使客户端再次读取 Host 已有的完整值。

**由异步监听器收集视图。** 各监听器可能观察到不同的日志位置。在同一游标同步生成视图才能使 `asOfSeq` 有明确含义。

**为计划选择单设 RPC、事件或仅在运行时存在的叠加状态。** 命令已记录用户选择与执行结果。运行时叠加状态在重新加载后会丢失待生效的意图。

**将注册表放到 Web 网关上，或反向扫描最后一个匹配事件。** 仅在 Host 运行的领域也需要状态。部分转换需要组合多种事件，仅凭最新事件无法重建。

## 后果

各领域在提交时承担同步状态转换的开销。无关事件保留原状态引用。注册表可以跳过未变化的视图，摘要选键限制列表载荷。检查点丢失会增加回放工作量，日志内容保持不变。通知无法弥补缺失的持久化输入。

注册测试覆盖清理期间的释放。[客户端测试](../../../../packages/api/session-controller/tests/projection-store.client.spec.ts)覆盖过时的基线和缓存值。[命令测试](../../../../packages/interaction/commands/tests/commands.spec.ts)覆盖执行与结算。
