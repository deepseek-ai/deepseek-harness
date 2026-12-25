---
kind: upgrade-guide
description: The Conversation scrollport reads a View's scroll marks only on itself and no longer supports the composer overlay mark.
---

# Set Conversation scroll marks on the scrollport

English | [中文](guide.zh.md)

## Change

A `conversation.view` contribution used to change the Conversation scrollport and the composer with three attributes on its own elements. Attributes inside the View have no effect now:

- `data-conversation-overscroll="none"` and `data-conversation-scroll-anchor="none"` still work, but only on the scrollport itself, the closest `[data-conversation-scroll]` ancestor of the View. Without a change, the scrollport overscrolls vertically at its ends, and the browser may move the scroll position when the layout changes.
- `data-conversation-composer-overlay` is gone. Without a change, the View ends above the composer, grows with its content, and the width handles take presses over it.

Views that set none of these attributes need no change.

## Migration

1. Move `data-conversation-overscroll` and `data-conversation-scroll-anchor` to the scrollport. In a layout effect, find `element.closest('[data-conversation-scroll]')` and set the attribute under the same condition as before. Remove it in the effect's cleanup, so that the next View does not inherit it.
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
3. Open a Session and show the View. In the browser's developer tools, the scrollport carries the marks that you set, and loses them when you switch to another View. A View with an overlay reaches the lower edge of the window under the composer, and the composer stays where it is in Chat.
