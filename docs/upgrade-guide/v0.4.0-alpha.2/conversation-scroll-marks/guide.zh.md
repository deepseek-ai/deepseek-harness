---
kind: upgrade-guide
description: Conversation 滚动区域不再读取 View 给它设置的标记。
---

# 由 Conversation View 自己写样式，不再设置标记

[English](guide.md) | 中文

## 变更

此前，`conversation.view` 贡献可以用三个属性改变 Conversation 滚动区域和输入框。现在它们都不起作用：

- `data-conversation-overscroll="none"`：不修改时，滚动区域滚到两端会过度滚动。
- `data-conversation-scroll-anchor="none"`：不修改时，布局变化后浏览器可能移动滚动位置。
- `data-conversation-composer-overlay`：不修改时，View 止于输入框上方，高度随内容增长，宽度拖拽条会拦截 View 上的点击。

没有设置这些属性的 View 不需要修改。

## 迁移

1. 把 `data-conversation-overscroll` 和 `data-conversation-scroll-anchor` 换成滚动区域（View 最近的 `[data-conversation-scroll]` 祖先）上的行内样式。在首次绘制之前，以原来的条件把 `style.overscrollBehaviorY` 或 `style.overflowAnchor` 设为 `'none'`；条件结束或 View 卸载时设为 `''`。只在自己的内容上设置 `overflow-anchor` 不够，浏览器仍可能以外层元素为锚点。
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
3. 打开一个会话并显示该 View。在浏览器开发者工具中，滚动区域带有你设置的值，切换到其他 View 后清除。使用浮层的 View 延伸到窗口底部、位于输入框下面，输入框的位置和 Chat 中相同，滚轮只滚动 View 自己的滚动容器。
