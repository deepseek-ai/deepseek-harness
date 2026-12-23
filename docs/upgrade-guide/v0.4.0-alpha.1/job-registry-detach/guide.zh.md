---
kind: upgrade-guide
description: "外部 @deepseek-ai/dsh-jobs 使用方须实现 JobRegistry.detach() 并处理 JobEvent 的 'detached' 事件分支。"
---

# 实现 `JobRegistry.detach()` 并处理 `'detached'` 事件

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-jobs` 在 `JobRegistry` 中新增了抽象方法 `detach(id: JobId, caller?: SessionId): void`，并在 `JobEvent` 联合类型中新增了 `'detached'` 事件分支。前台 shell 调用现在以 `attached: true` 注册，在调用 `detach()` 转入可见后台名册之前不会出现在 `job.list` 和 `job_list` 中。继承 `JobRegistry` 或对 `JobEvent['type']` 进行穷尽 `switch` 检查的外部插件在更新前将无法通过 TypeScript 编译。

## 迁移

1. 在每个继承 `JobRegistry` 的自定义子类或测试桩中实现 `detach(id: JobId, caller?: SessionId): void`。沿用与 `get()` 相同的会话归属校验规则，在任务处于附着状态时幂等地清除 `attached`，并携带更新后的 `JobView` 发出 `{ type: 'detached', job }` 事件。
2. 在每个对 `JobEvent` 的 `event.type` 执行穷尽 `switch` 的位置新增 `case 'detached':` 分支（通常按生命周期刷新处理；若仅消费输出或结算事件则可保持空操作）。
3. 运行所在包的 TypeScript 类型检查，确认所有 `JobRegistry` 子类与 `JobEvent` 消费方均能正常编译。
