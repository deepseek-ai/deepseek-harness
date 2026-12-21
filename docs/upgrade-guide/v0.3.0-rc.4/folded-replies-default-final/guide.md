---
kind: upgrade-guide
description: "An unset ui-chat.foldedReplies now folds intermediate Assistant replies with the Turn process instead of keeping every reply visible."
---

# Folded Turns show only the final answer by default

English | [中文](guide.zh.md)

## Change

Settings → General → Replies After Collapse is saved as the Host setting `ui-chat.foldedReplies`. In v0.3.0-rc.4 a profile without a saved value used `all`: a folded completed Turn hid its reasoning and tool calls and kept every Assistant reply visible.

From the next release:

- A profile without a saved value uses `final` on Desktop and Web. A folded Turn hides its intermediate replies with the process and shows only the final answer.
- Saved `all` and `final` values are unchanged.
- The setting is still hidden while Work details is Verbose, which never folds a Turn.

The final answer is the last Step's reply. When a Turn continues after answering, for example to reply to a background-job notice or to call a tool, the earlier answer now folds with the process, and a Turn whose last Step writes no reply shows none while folded. Opening the Turn's Completed in control shows the folded replies.

## Migration

1. To keep every reply visible, open Settings → General → Replies After Collapse and choose All replies. The client saves `all` to `ui-chat.foldedReplies`.
2. Confirm: complete a Turn in which the Assistant writes a reply before a tool call, and check that this reply stays visible below the folded Completed in control.
