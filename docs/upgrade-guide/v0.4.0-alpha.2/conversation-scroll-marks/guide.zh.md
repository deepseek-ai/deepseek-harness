---
kind: upgrade-guide
description: Conversation 滚动区域只读取自己身上的滚动标记，不再支持输入框浮层标记。
---

# 把 Conversation 滚动标记写在滚动区域上

[English](guide.md) | 中文

## 变更

此前，`conversation.view` 贡献可以在自己的元素上用三个属性改变 Conversation 滚动区域和输入框。现在，写在 View 内部的属性不起作用：

- `data-conversation-overscroll="none"` 和 `data-conversation-scroll-anchor="none"` 仍然有效，但只在滚动区域本身，即 View 最近的 `[data-conversation-scroll]` 祖先上有效。不修改时，滚动区域滚到两端会过度滚动，布局变化后浏览器可能移动滚动位置。
- `data-conversation-composer-overlay` 已移除。不修改时，View 止于输入框上方，高度随内容增长，宽度拖拽条会拦截 View 上的点击。

没有设置这些属性的 View 不需要修改。

## 迁移

1. 把 `data-conversation-overscroll` 和 `data-conversation-scroll-anchor` 移到滚动区域上。在 layout effect 中用 `element.closest('[data-conversation-scroll]')` 找到它，按原来的条件设置属性，并在 effect 的清理函数中移除，避免影响下一个 View。
2. 把 `data-conversation-composer-overlay` 换成以下声明，写在 View 组件返回的元素上，并删除该元素的 `height: 100%`。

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
3. 打开一个会话并显示该 View。在浏览器开发者工具中，滚动区域带有你设置的标记，切换到其他 View 后消失。使用浮层的 View 延伸到窗口底部、位于输入框下面，输入框的位置和 Chat 中相同。
