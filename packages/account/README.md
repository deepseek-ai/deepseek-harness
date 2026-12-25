---
description: "Package map for the DeepSeek account family: browser sign-in, the stored account grant, the request authentication that chooses between the account sign-in and the API key for every DeepSeek API request, account notifications, and the import of DeepSeek website chats."
kind: "package-group"
---

# account/ — DeepSeek account

English | [中文](README.zh.md)

## Summary

The `account/` group signs the user in to DeepSeek through the system browser and keeps the account grant in the local credential store that [`credentials/`](../credentials/README.md) owns. Host consumers never read the token: the account service registers the sign-in as a credential source with `ctx.deepseekAuth`, which hands each DeepSeek consumer the request headers of one destination, an invalidation, and a signal that aborts when the sign-in is withdrawn. The same service releases the API key. Account notifications and the chat import authorize through it and send their Harness API requests. Clients receive account state through the `account` Remote namespace without credentials.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Two packages provide the account feature and DeepSeek request authentication, a third serves account notifications, and a fourth imports the chats a user exported from the DeepSeek website; their READMEs cover day-to-day use, and the subsystem reference owns the exhaustive contracts.

| Package | Role | ctx key |
|---|---|---|
| [`deepseek-account/`](deepseek-account/README.md) | Browser sign-in, the stored grant, Platform profile and balance, the account credential source for the model API and the Harness API, and the parser of their response envelope | `ctx.deepseekAccount` |
| [`deepseek-account-notifications/`](deepseek-account-notifications/README.md) | Notification list, content, and interaction reports of the signed-in account, served to the browser | `ctx.deepseekAccountNotifications` |
| [`deepseek-auth/`](deepseek-auth/README.md) | Request authentication for every DeepSeek API consumer: registers credential sources, orders the API key and the account sign-in by billing, binds each to its deployment, and releases request headers | `ctx.deepseekAuth` |
| [`deepseek-chat-import/`](deepseek-chat-import/README.md) | Import of DeepSeek website chats from General settings, from the signed-in account or an uploaded export, stored as Sessions in a chosen Workspace | `ctx.deepseekChatImport` |

-----

<a id="related-documentation"></a>
## Related documentation

Start with the subsystem reference for the account contracts, then the credential store the grant lives in.

- [Account subsystem reference](../../docs/subsystems/account.md) — sign-in state, request credentials, the Platform session projection, and the generated Cordis surface.
- [Credentials subsystem reference](../../docs/subsystems/credentials.md) — the credential records the grant is stored in.
- [Capability seams](../../docs/capability-seams.md) — the Service Definition / Service Provider / Consumer split this family follows.
- [Generated configuration catalog](../../docs/config-catalog.md#deepseek-aidsh-deepseek-account) — every accepted field of the account service.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
