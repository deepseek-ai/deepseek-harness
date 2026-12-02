---
description: "Keep the Telegram IM adapter's session across restarts: authorization keys as credential records, update cursors and caches in the `im_telegram` storage domain."
kind: "package-reference"
---

# @deepseek-ai/dsh-im-telegram-store

English | [中文](README.zh.md)

## Summary

Provide the `telegram-store` service that the Telegram IM adapter (`@deepseek-ai/cordis-plugin-im-adapter-telegram`) requires, over dsh's own durable storage. An account's authorization keys are a secret whose loss means logging in again, so they live in the credential store as one grant record per account. Its update cursors, peer cache and long-callback table are rebuilt by Telegram when lost, so they live in the `im_telegram` storage domain under `$DSH_HOME/storages`. A restart therefore reuses the session instead of logging in again, which Telegram answers with a flood wait when it happens often.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin before the Telegram adapter, in a profile that provides `credentials` and `storageDomain`. The [IM bundle](../im-bundle/README.md) mounts neither row and the [IM connector](../im-connector/README.md) has no Telegram platform, so the IM host admits a Telegram bot's messages only when another plugin provides an admission rule for that bot through `ctx.im.sources.provide`.

```yaml
- id: im-telegram-store
  name: '@deepseek-ai/dsh-im-telegram-store'
- id: im-telegram
  name: '@deepseek-ai/cordis-plugin-im-adapter-telegram'
  config:
    account:
      type: bot
      token: !!js process.env.DSH_TELEGRAM_BOT_TOKEN
```

| What | Where | Lost means |
|---|---|---|
| Authorization key per data center, the account's data center and identity | Credential record `im-telegram-store/bot-<id>` (or `user-<id>`) | Logging in again |
| Update cursors (`pts`, `qts`, `seq`, `date`, per-channel `pts`) | `im_telegram` table `cursors` | Updates sent while the process was down are skipped |
| Peer cache (access hashes) | `im_telegram` table `peers` | Peers are resolved again as they appear |
| Long button callbacks (`~<hash>` → id and payload) | `im_telegram` table `callbacks` | Clicks on older long-id buttons cannot be routed |

Deleting the credential record logs the account in again on the next start; the cursors of the old authorization are discarded with it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The adapter's `TelegramStorage` keeps mtcute's session in memory and calls the store: `writeGrant` before mtcute uses a new authorization key, `writeState` for the tables when mtcute saves its session and before a message with a long callback key is published. This plugin implements `readGrant` / `writeGrant` with `ctx.credentials.readRecord` and `modifyRecord` (`deleteRecord` for a removed grant) and validates a grant read back; a record of another kind or shape is ignored, so the account logs in again. `readState` / `writeState` read and put one record per account in the domain tables; the domain sets an unreadable record aside (`invalidRecords: 'backup-and-skip'`) because every table is rebuildable.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, the `im_telegram` domain, grant validation and the credential key of an account |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM host](../im/README.md) — the admission rules that decide which Telegram messages reach a session.
- [Vendored packages](../../../vendor/README.md) — the Telegram adapter (V69) and its storage contract.
- [IM subsystem](../../../docs/subsystems/im.md) — the IM host, storage domains and adapters.

-----

<a id="model-experience"></a>
## Model Experience

None, as the plugin stores session state of a chat platform account and adds nothing to any model request.

#### KV Cache effect

Independent: nothing it stores reaches a request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The following constraints apply to `@deepseek-ai/dsh-im-telegram-store`:

- **One process per account** — two processes sharing one `$DSH_HOME` and one Telegram account would advance the same cursors and authorization concurrently.
- **Temporary keys are not stored** — perfect-forward-secrecy keys and server salts are renegotiated after a restart.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The grant format (`v: 1`) is owned by the adapter's `TelegramGrant`; a new version needs a reader here that accepts the old one or a deliberate re-login.

</details>
