---
kind: upgrade-guide
description: The Conversation scrollport no longer reads the marks that a View sets for it.
---

# Style a Conversation View itself instead of marking it

English | [中文](guide.zh.md)

## Change

A `conversation.view` contribution used to change the Conversation scrollport and the composer with three attributes. They have no effect now:

- `data-conversation-overscroll="none"`: the scrollport does not overscroll vertically while it shows a View, with or without the attribute.
- `data-conversation-scroll-anchor="none"`: without a change, the browser anchors the scroll position to the View's content.
- `data-conversation-composer-overlay`: without a change, the View ends above the composer, grows with its content, and the width handles take presses over it.

Views that set none of these attributes need no change.

## Migration

1. Remove `data-conversation-overscroll`. It needs no replacement.
2. Replace `data-conversation-scroll-anchor` with `overflow-anchor: none` in your stylesheet, on the element that carried it and under the same condition.
3. Replace `data-conversation-composer-overlay` with these declarations on the element that your View component returns. Remove `height: 100%` from it.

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
4. Open a Session and show the View. It reaches the lower edge of the window under the composer, the composer stays where it is in Chat, and the wheel scrolls only your own scrollers.
