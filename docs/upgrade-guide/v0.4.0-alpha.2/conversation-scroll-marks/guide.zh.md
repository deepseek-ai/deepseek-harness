---
kind: upgrade-guide
description: Conversation 滚动区域不再读取 View 给它设置的标记。
---

# 由 Conversation View 自己写样式，不再设置标记

[English](guide.md) | 中文

## 变更

此前，`conversation.view` 贡献可以用三个属性改变 Conversation 滚动区域和输入框。现在它们都不起作用：

- `data-conversation-overscroll="none"`：显示 View 时，无论有没有这个属性，滚动区域都没有纵向过度滚动。
- `data-conversation-scroll-anchor="none"`：不修改时，浏览器会以 View 的内容为锚点调整滚动位置。
- `data-conversation-composer-overlay`：不修改时，View 止于输入框上方，高度随内容增长，宽度拖拽条会拦截 View 上的点击。

没有设置这些属性的 View 不需要修改。

## 迁移

1. 删除 `data-conversation-overscroll`，不需要替代。
2. 把 `data-conversation-scroll-anchor` 换成样式表中的 `overflow-anchor: none`，写在原来带有它的元素上，条件不变。
3. 把 `data-conversation-composer-overlay` 换成以下声明，写在 View 组件返回的元素上，并删除该元素的 `height: 100%`。

   ```css
   .root {
     z-index: 1;
     flex: 1 1 0;
     min-height: 0;
     margin-block: 1px calc(-1 * var(--dsh-composer-height, 152px));
     overflow: hidden;
   }
   ```

   和之前一样，用 `--dsh-composer-height` 让自己的滚动容器末尾避开输入框。
4. 打开一个会话并显示该 View。它延伸到窗口底部、位于输入框下面，输入框的位置和 Chat 中相同，滚轮只滚动 View 自己的滚动容器。
