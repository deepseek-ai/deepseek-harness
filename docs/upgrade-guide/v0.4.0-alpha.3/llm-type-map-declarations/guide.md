---
kind: upgrade-guide
description: "Plugins declare message source kinds and other LLM map entries on @deepseek-ai/dsh-llm/types instead of the package root."
---

# Declare LLM map entries on `@deepseek-ai/dsh-llm/types`

English | [中文](guide.zh.md)

## Change

DSH packages now merge their `MessageSourceMap` entries into `@deepseek-ai/dsh-llm/types`. They previously used `declare module '@deepseek-ai/dsh-llm'`, which also loaded the Host-only `ctx.llm` and `ctx.attachments` declarations into browser code.

TypeScript plugins that still merge into the package root are affected. When one compilation contains declarations for both module names, TypeScript can drop one group without reporting the merge. A dropped kind then fails with an error such as `Type '"my-plugin"' is not assignable to type 'MessageSource'`; whether this happens depends on file loading order.

This changes type checking only. Message contents, Session logs, and the package's runtime exports are the same, so compiled plugins keep running without a rebuild.

## Migration

1. In every `.ts` and `.tsx` file of the plugin, tests included, find `declare module '@deepseek-ai/dsh-llm'`. The interfaces that can appear inside it are `MessageSourceMap`, `ContentBlockMap`, `FinishReasonMap`, and `ModelModalityMap`.
2. Append `/types` to the module name and leave the interface body unchanged:

   ```ts
   import type {} from '@deepseek-ai/dsh-llm/types'

   declare module '@deepseek-ai/dsh-llm/types' {
     interface MessageSourceMap {
       'my-plugin': { kind: 'my-plugin' }
     }
   }
   ```

3. Update every declaration in the same change; do not keep both module names. Imports of functions such as `createUserMessage` from `@deepseek-ai/dsh-llm` need no change in Host code.
4. Type-check the plugin against the new DSH packages. Confirm that `createUserMessage` accepts `source: { kind: 'my-plugin' }` and rejects an undeclared kind.
