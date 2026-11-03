---
kind: upgrade-guide
description: "The IM bundle drops its environment-variable Feishu and QQ adapter rows; bots are created at run time through the IM connector."
---

# The IM bundle creates bots at run time instead of reading `DSH_FEISHU_*` and `DSH_QQ_*`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-experimental-im-bundle` no longer inserts the `im-feishu` row (Feishu/Lark adapter configured from `DSH_FEISHU_APP_ID` and `DSH_FEISHU_APP_SECRET`) or the disabled `im-qq` row (`DSH_QQ_APP_ID`, `DSH_QQ_APP_SECRET`). It inserts `im-connector`, `im-connector-lark` and `im-connector-qq` instead: each bot is created at run time with its own credentials, admission rule and dispatcher session, and its secret lives in the credential store. Operators whose profile patch configures `im-feishu` or `im-qq`, or whose `im` sources name the bot of those rows, are affected: the environment variables are no longer read and patches targeting those row ids no longer match a row.

## Migration

1. Create the bot through the IM connector: `ctx.imConnector.create({ platform: 'lark', label, appId, secret, options: { platform: 'feishu' }, access })` with the values of `DSH_FEISHU_APP_ID` and `DSH_FEISHU_APP_SECRET`, or `platform: 'qq'` with the QQ AppID and AppSecret. Set `access` from the old `sources` entry (`chats`, `users`, `writable`) and `access.dispatch` from the old `defaultDispatch` (`agentPreset`, `provider`, `model`, `cwd`, `restrict`).
2. Remove the `im-feishu` and `im-qq` rows and the corresponding `sources` entries from the profile patch, and unset the four environment variables.
3. Alternatively, keep the old composition by adding the adapter row to the profile patch yourself: `- id: im-feishu` with `name: '@deepseek-ai/cordis-plugin-im-adapter-lark'` and its previous `config`.
4. Confirm with `ctx.imConnector.state(id)` reporting `running`, and a message from an admitted chat reaching the bot's dispatcher session.
