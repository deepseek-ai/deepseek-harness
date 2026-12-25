---
kind: upgrade-guide
description: The Conversation scrollport no longer reads the marks that a View sets for it.
---

# Style a Conversation View itself instead of marking it

English | [中文](guide.zh.md)

## Change

A `conversation.view` contribution used to change the Conversation scrollport and the composer with three attributes. They have no effect now:

- `data-conversation-overscroll="none"`: without a change, the scrollport overscrolls vertically at its ends.
- `data-conversation-scroll-anchor="none"`: without a change, the browser may move the scroll position when the layout changes.
- `data-conversation-composer-overlay`: without a change, the View ends above the composer, grows with its content, and the width handles take presses over it.

Views that set none of these attributes need no change.

## Migration

1. Replace `data-conversation-overscroll` and `data-conversation-scroll-anchor` with inline styles on the scrollport, the closest `[data-conversation-scroll]` ancestor of your View. Set `style.overscrollBehaviorY` or `style.overflowAnchor` to `'none'` before the first paint, under the same condition as the attribute, and to `''` when the condition ends or the View unmounts. Setting `overflow-anchor` on your own content is not enough: the browser can still anchor to an element around it.
2. Replace `data-conversation-composer-overlay` with these declarations on the element that your View component returns. Remove `height: 100%` from it.

   ```css
   .root {
     z-index: 1;
     flex: 1 1 0;
     min-height: 0;
     margin-block: 1px calc(-1 * var(--dsh-composer-height, 152px));
     overflow: hidden;
   }
   ```

   Keep the end of your own scrollers clear of the composer with `--dsh-composer-height`, as before.
3. Open a Session and show the View. In the browser's developer tools, the scrollport has the values that you set, and loses them when you switch to another View. A View with an overlay reaches the lower edge of the window under the composer, the composer stays where it is in Chat, and the wheel scrolls only your own scrollers.
