---
kind: upgrade-guide
description: "The IM host drops its `sources` and `defaultDispatch` settings; plugins provide every admission rule, each with its own dispatcher session."
---

# The IM host no longer configures admission rules or a shared default dispatcher

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-im` no longer reads `sources` or `defaultDispatch` from its configuration; the schema ignores both keys.

- **`sources`.** Admission rules come only from plugins through `ctx.im.sources.provide`; the IM connector provides one per bot. A chat no provided rule matches is neither stored nor emitted.
- **`defaultDispatch`.** Before, it received every addressed message that no listener handled and whose rule had no `dispatch`, in one session shared by every chat (`key: 'im:dispatcher'`). Now only a rule's own `dispatch` (`key: 'im:dispatcher:<source id>'`) receives such messages; the messages of a rule without one are stored and settled as `ignored`. The `im:dispatcher` prompt section always uses that name and order 81.
- **TypeScript.** `ImConfig.sources`, `ImConfig.defaultDispatch`, `ImDispatcherConfig`, `DISPATCHER_KEY` and `ImDispatchers.fallback` are removed.

Operators whose `im` row sets either key are affected: the chats those rules admitted are no longer admitted, and the messages `defaultDispatch` answered reach no agent.

## Migration

1. For each `sources` entry that names a Feishu/Lark or QQ bot, create that bot through the IM connector (the Bots page, or `ctx.imConnector.create`) with `access` taken from the entry (`chats`, `users`, `writable`) and `access.dispatch` taken from the entry's `dispatch`, or from `defaultDispatch` with `prompt.text` as `prompt`.
2. For a rule the connector cannot express, mount a plugin that calls `ctx.effect(() => ctx.im.sources.provide(rule))` with the same fields, `dispatch` included.
3. Delete `sources` and `defaultDispatch` from the `im` row of the profile patch.
4. A session record with key `im:dispatcher` stays in the `im_sessions` domain but receives no new message.
5. Confirm with `ctx.im.status().sources` listing the provided rules, and an addressed message in an admitted chat reaching the session `im:dispatcher:<source id>`.
