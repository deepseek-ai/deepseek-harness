---
kind: upgrade-guide
description: "Chat node renderers receive usePresentation from the node slot, and the exported PresentationInjected type is removed."
---

# Chat node renderers receive `usePresentation` from the slot

English | [中文](guide.zh.md)

## Change

Every `conversation.chat.node` renderer now receives the work-details policy hook `usePresentation` from the node slot itself. The following types exported from `@deepseek-ai/dsh-client-ui-chat/client` change:

- `PresentationInjected` is removed. A registration no longer needs its own `hooks: { presentation }` injection to read the policy.
- `ChatNodeHookContext` gains the required member `usePresentation`, and `ChatNodeInjected.hooks` gains the hook factory `presentation`.
- `ChatPresentationPolicy` gains the required member `programCallsOpen`, which is `true` only in Verbose work details.
- `UseDisclosure` accepts an optional `defaultExpanded` argument; existing calls without it keep the closed default.

This affects extensions that reference `PresentationInjected`, and code that builds a `ChatNodeHookContext` or `ChatPresentationPolicy` value itself, such as test stubs that call the node slot's hook factories.

## Migration

1. Remove references to `PresentationInjected`. A `conversation.chat.node` renderer reads `usePresentation` from its props; drop any `hooks: { presentation }` member from its registration's `inject`.
2. Add `usePresentation` to every `ChatNodeHookContext` value the extension builds, and `programCallsOpen` to every `ChatPresentationPolicy` literal.
3. Run the extension's typecheck and confirm it compiles without a missing-export or missing-member error.
