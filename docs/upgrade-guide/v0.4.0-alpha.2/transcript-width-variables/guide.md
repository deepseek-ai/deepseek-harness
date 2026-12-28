---
kind: upgrade-guide
description: Content that a plugin renders inside the Chat transcript no longer inherits the Conversation's two content-width variables.
---

# Size transcript content from the message column

English | [中文](guide.zh.md)

## Change

A plugin's stylesheet could read `--dsh-chat-content-width` and `--dsh-composer-card-max-width` anywhere in a Conversation. The message column of the Chat transcript now resets both for its content, because every change of the window, a sidebar, or a width handle restyled the whole transcript. In a renderer for `conversation.chat.node` or another slot inside a message, `var()` therefore takes its fallback, and a declaration without a fallback is dropped.

Contributions outside the message column are not affected: the composer and its dock, the hero, the `conversation.chat.aside` slot, and other Views still inherit both variables.

## Migration

1. In the stylesheets of your transcript renderers, search for the two names.
2. Replace a width of `var(--dsh-chat-content-width)` with `100%`: a transcript row is as wide as the message column.
3. Replace a cap that follows the user's message bubble, `min(calc(var(--dsh-chat-content-width, 748px) * 0.702), 82%)`, with `min(var(--dsh-chat-bubble-max-width, calc(748px * 0.702)), 82%)`. Write any other share as a percentage of the row.
4. Open a Session that shows your content and drag a width handle beside the transcript. Your content keeps its share of the message column.
