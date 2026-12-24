---
kind: upgrade-guide
description: "Custom Web compositions need the input trigger service alongside the candidate menu."
---

# Input trigger service and menu

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-client-ui-input-trigger` displays the candidate menu but no longer provides `inputTriggers`. The standard Web bundle includes both the service and the menu.

## Migration

1. In a custom composition that mounts the menu directly, add `@deepseek-ai/dsh-client-input-trigger` alongside it.
2. Move value imports of `InputTriggerService` and `InputTriggerController` to `@deepseek-ai/dsh-client-input-trigger/client`.
3. With commands enabled, type `/` in the composer and check that suggestions appear.
