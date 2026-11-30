---
kind: upgrade-guide
description: "Chat 节点 renderer 改由节点槽位提供 usePresentation，导出类型 PresentationInjected 被删除。"
---

# Chat 节点 renderer 由槽位提供 `usePresentation`

[English](guide.md) | 中文

## 变更

每个 `conversation.chat.node` renderer 现在都由节点槽位本身获得工作步骤展示策略 hook `usePresentation`。`@deepseek-ai/dsh-client-ui-chat/client` 导出的以下类型有变化：

- 删除 `PresentationInjected`。注册不再需要自行注入 `hooks: { presentation }` 来读取该策略。
- `ChatNodeHookContext` 新增必需成员 `usePresentation`，`ChatNodeInjected.hooks` 新增 hook 工厂 `presentation`。
- `ChatPresentationPolicy` 新增必需成员 `programCallsOpen`，仅在「完全展开」工作步骤展示模式下为 `true`。
- `UseDisclosure` 接受可选参数 `defaultExpanded`；不传该参数的既有调用仍默认收起。

引用 `PresentationInjected` 的扩展，以及自行构造 `ChatNodeHookContext` 或 `ChatPresentationPolicy` 值的代码（例如调用节点槽位 hook 工厂的测试桩）受影响。

## 迁移

1. 删除对 `PresentationInjected` 的引用。`conversation.chat.node` renderer 从 props 读取 `usePresentation`；从其注册的 `inject` 中去掉 `hooks: { presentation }` 成员。
2. 在扩展构造的每个 `ChatNodeHookContext` 值中补上 `usePresentation`，在每个 `ChatPresentationPolicy` 字面量中补上 `programCallsOpen`。
3. 运行扩展的类型检查，确认没有缺少导出或缺少成员的编译错误。
