---
kind: upgrade-guide
description: "The IM host drops its `defaultDispatch` setting; each admission rule names its own dispatcher session."
---

# The IM host no longer has a shared default dispatcher

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-experimental-im` no longer accepts `defaultDispatch`. Before, it delivered every addressed message that no listener handled and whose admission rule had no `dispatch` to one session shared by every chat (`key: 'im:dispatcher'`). Now only a rule's own `dispatch` (`key: 'im:dispatcher:<source id>'`) receives such messages; the messages of a rule without one are stored and settled as `ignored`. The `im:dispatcher` prompt section always uses its fixed name and order 81, so `defaultDispatch.prompt.name` and `order` have no replacement. The TypeScript exports `ImDispatcherConfig`, `DISPATCHER_KEY` and `ImDispatchers.fallback` are removed. Operators whose `im` row sets `defaultDispatch` are affected: the host ignores that key, so the messages it answered reach no agent.

## Migration

1. In the profile patch, move the fields of `defaultDispatch` (`agentPreset`, `provider`, `model`, `cwd`, `output`, `delivery`, `restrict`) into `dispatch` of each `sources` entry whose messages it answered, with `prompt.text` as `dispatch.prompt`; then delete `defaultDispatch`. For a bot of the IM connector, set the same fields as `access.dispatch` of the bot instead.
2. A session record with key `im:dispatcher` stays in the `im_sessions` domain but receives no new message; reset it from its home chat with `/clear` if its history is no longer needed.
3. Confirm by sending an addressed message in an admitted chat and checking that it reaches the session `im:dispatcher:<source id>`.
