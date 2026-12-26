---
kind: upgrade-guide
description: 插件在 Chat 正文中渲染的内容不再继承 Conversation 的两个内容宽度变量。
---

# 按消息列确定正文内容的宽度

[English](guide.md) | 中文

## 变更

插件的样式表原来可以在 Conversation 内的任何位置读取 `--dsh-chat-content-width` 和 `--dsh-composer-card-max-width`。现在 Chat 正文的消息列会为其中的内容重置这两个变量，因为窗口、侧栏或宽度拖拽条的每次变化都会让整段正文重算样式。因此，在 `conversation.chat.node` 或消息内其他 slot 的渲染组件中，`var()` 会取它的回退值；没有回退值的声明会失效。

消息列之外的内容不受影响：输入区及其停靠区、首页、`conversation.chat.aside` slot 和其他 View 仍然继承这两个变量。

## 迁移

1. 在正文渲染组件的样式表中查找这两个变量名。
2. 把宽度 `var(--dsh-chat-content-width)` 改为 `100%`：正文中的一行与消息列同宽。
3. 把跟随用户消息气泡的上限 `min(calc(var(--dsh-chat-content-width, 748px) * 0.702), 82%)` 改为 `min(var(--dsh-chat-bubble-max-width, calc(748px * 0.702)), 82%)`。其他比例直接写成该行的百分比。
4. 打开一个显示这些内容的会话，拖动正文旁边的宽度拖拽条。内容在消息列中所占的比例保持不变。
