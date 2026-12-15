---
kind: upgrade-guide
description: "The built-in Chat preset no longer exposes extra tools registered by Host plugins or directly on the Agent."
---

# Using plugin tools outside Chat mode

English | [中文](guide.zh.md)

## Change

On Web, Desktop and the `sdk-preset` profile, the built-in `chat` preset now offers only `web_search` and `web_fetch` when available. Previously, enabling plugins such as Computer use or Change requests & worktrees could also expose their tools in Chat. Calls to excluded names now return `UNKNOWN_TOOL`.

## Migration

1. For tasks that need other tools, start a new Session in Standard mode. In `sdk-preset`, select `standard` as the [default preset](../../../../packages/bundle/sdk-preset/README.md#use-this-package).
2. If your profile patch replaces `preset-chat.config.plugins`, it retains your own list. To apply the built-in limit, include the `tool-registry-native` row from the [Chat preset](../../../../packages/bundle/web-app/presets/chat.patch.yml) in that list, replacing any existing root registry row.
3. Check the first request of a new Chat Session. Its tool list contains only the available Web tools.
