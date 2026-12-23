---
kind: upgrade-guide
description: "The subagent package no longer exports parentAgentOptionsForDelegation."
---

# Replace `parentAgentOptionsForDelegation`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-subagent` no longer exports `parentAgentOptionsForDelegation`. Plugins that read the parent’s model or prepare local child options can use the existing Agent and subagent APIs.

## Migration

1. Remove the `parentAgentOptionsForDelegation` import. Read the current provider, model and optional reasoning effort from `parent.model.current()`. It returns `undefined` when the parent has no complete selection. Read the output limit from `parent.options.maxTokens`.
2. To prepare a local child, use `resolveChildAgentOptions(parent, requested, childDepth)` from the same package. Pass the depth returned by `resolveChildDepth(parent, maxDepth)`.
3. Type-check the plugin. Switch the parent’s model before its next request and verify that a new child with no overrides inherits that model and the parent’s output limit.
