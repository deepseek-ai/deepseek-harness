# Agent Note: 继承历史在 Conversation 绑定中折叠

Status: implemented
Archived: 2026-12-13

[English](2026-11-26-conversation-inherited-history-fold.md) | 中文

## 问题

`/side` 分出的侧栏对话携带来源会话的全部历史。它的 tab 应当只显示子对话自己的内容；左侧栏不列出侧栏对话，tab 是子对话唯一的视图。继承的 `session/end-seed` 标记之前的行可以在三个位置隐藏：Host 的历史分页、Chat 视图，或两者之间的 Conversation 装配。

## 决策

折叠是 Conversation 绑定的属性，由 [`assembly.ts`](../../../../packages/client/ui-conversation/src/client/conversation/assembly.ts) 中的 `ConversationBinding.setInheritedHistoryFolded(folded)` 声明，并作为 `ConversationSnapshot.inheritedHistoryFolded` 发布。

- 折叠期间，绑定只把标记及其后的条目交给装配器，`hasMore` 覆盖被隐藏的行。所有目标、分组、轮次导航索引和滚动锚点看到同一个窗口；没有视图自行切分。切分只作用于设置折叠时已加载的窗口；之后加载的页不再切分，折叠期间 Chat 也不请求更早的页。解除折叠时重新装配完整窗口。
- 快照报告的是是否真的隐藏了行，而不是请求。侧栏对话打开时自己最多只有一轮，首页必然回溯到标记之前；聊得很长的子对话重新加载后首页不再到达标记，此时不隐藏任何行，仍提供自己更早的页；翻过标记后继承的行会显示出来，直到下一次完整重新装配再次切分。
- 侧栏对话插件拥有这项策略：其资源提供者在 tab 保留子对话期间折叠，在 abort 信号上解除，因为绑定与主区域共享，而在同一同步流程里重新打开的资源会在被释放的生成器恢复之前再次折叠。Conversation 折叠期间，Chat 视图隐藏自己的历史控件、不请求更早的页、轮次导航不合并整段日志的大纲；它不携带折叠选项，也没有展开控件。

## 曾考虑的替代方案

**对 `origin: 'side'` 的会话让 Host 历史分页停在标记处。** 历史控制器中的分页规则会对每个 Client 隐藏这些行，包括 Trajectory 视图和后来的消费者，并把一个展示层的选择绑定到会话来源上。评审要求把这项决策放在计算 Conversation 节点的位置。

**在 Chat 视图里依据 `foldInheritedHistory` owner prop 切分行。** 视图因此要重新计算分隔线位置、可见顺序、轮次项和大纲，而装配器已经导出了这些；该 prop 还要求每个 `conversation.session` 宿主去选择一个由“是否侧栏对话”决定的行为。评审同时否决了放置位置和这个选项。

**在 Chat snapshot builder 内部切分。** builder 对事件是确定性的，没有用户开关的发布路径，因此开关需要一个注册表重建路径并不提供的重建触发。

## 影响

- 折叠期间，标记之前的行对所有目标都离开窗口，因此子对话第一轮中的系统提示词更新在展开前不可见，这与同一页未加载时相同。
- 再次打开侧栏 tab 会重新折叠子对话；折叠随绑定存在，随保留结束。tab 打开期间，在主区域打开同一个子对话也会被折叠。

## 测试

[`conversation-registry.client.spec.ts`](../../../../packages/client/ui-conversation/tests/conversation-registry.client.spec.ts) 覆盖切分、标记加载前设置的折叠，以及未跟随时设置的折叠；[`chat-view.client.spec.tsx`](../../../../packages/client/ui-chat/tests/chat-view.client.spec.tsx) 覆盖被隐藏的历史控件和大纲；侧栏对话的测试覆盖打开时折叠和释放时解除；[`sidechat.e2e.ts`](../../../../apps/web/tests/sidechat.e2e.ts) 回放折叠的 tab 和重新加载。
