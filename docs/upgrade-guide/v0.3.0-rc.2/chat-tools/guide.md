---
kind: upgrade-guide
description: "The built-in Chat preset omits the working directory line and limits tools to Web search and fetch."
---

# Chat mode tools and working directory context

English | [中文](guide.zh.md)

## Change

On Web, Desktop and the `sdk-preset` profile, the built-in `chat` preset now offers only `web_search` and `web_fetch` when available. Previously, enabling plugins such as Computer use or Change requests & worktrees could also expose their tools in Chat. Calls to excluded names now return `UNKNOWN_TOOL`.

Chat omits the routine `Current working directory` line. Earlier messages remain in Session history. A resumed Session may receive a notice that its earlier runtime context no longer applies. Directory changes and automatic recovery can still send separate notices.

## Migration

1. For tasks that need other tools, start a new Session in Standard mode. In `sdk-preset`, select `standard` as the [default preset](../../../../packages/bundle/sdk-preset/README.md#use-this-package).
2. If your profile patch replaces `preset-chat.config.plugins`, it retains your own list. To match the built-in behavior, include the `tool-registry-native` and `optional-working-directory-context` rows from the [Chat preset](../../../../packages/bundle/web-app/presets/chat.patch.yml) in that list, replacing any existing root registry row. Keep `includeRuntimeContext: false` on the persona.
3. Check the first request of a new Chat Session. It lists only available Web tools and omits the working directory line.
