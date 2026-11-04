---
description: "Manage IM bots from the IM bundle's plugin page: create Feishu/Lark or QQ bots by QR code or credentials, edit who they admit and which agent answers, and check their setup."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-client-ui-im-connector

English | [中文](README.zh.md)

## Summary

Add, edit, check and remove the run-time bots of the [IM connector](../im-connector/README.md) from the IM bundle's page in Plugins. A bot is created by scanning a QR code on the platform or from an application ID and secret the user already has. The page edits who may talk to each bot, whether agents may publish into its chats, and which agent preset, model and working directory answer its messages. Secrets go to the Host's credential store and never come back to the browser.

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

Mount the plugin after [`@deepseek-ai/dsh-experimental-im-connector`](../im-connector/README.md) and the IM host. Its browser half registers the page under the key `@deepseek-ai/dsh-experimental-im-bundle` of the `plugins.bundle.config` slot, so the page appears on that bundle's detail page.

```yaml
- id: im-connector-ui
  name: '@deepseek-ai/dsh-experimental-client-ui-im-connector'
```

The only configuration field is `refreshIntervalMs` (default 5000, at least 1000): how often an open page reads the bots and their run states again. The generated [configuration catalog](../../../docs/config-catalog.md) owns its schema.

### The page

Each bot shows its name, platform, run state, application ID, how many users and chats it admits, and where its messages go. Its switch enables or disables it. Check setup asks the platform whether the application is ready and lists the missing steps with a link to fix each one; the Feishu / Lark and QQ issue codes have localized titles. Edit changes the name, the allowed user and chat IDs (one per line, empty admits anyone), publishing, and the dispatcher. Replace secret writes a new secret and restarts the bot. Remove asks for confirmation, then deletes the bot and its secret and keeps the platform application.

Add bot offers the registered platforms, a name and, for Feishu / Lark, the product (Feishu or Lark). Scan QR code starts the platform's creation flow: the page shows the platform's page as a QR code, a link and the user code, and replaces it when the platform sends a new one. By default only the person who scans may talk to the bot. When a Feishu / Lark code expires the page offers a new QR code; Cancel aborts the flow. Enter credentials takes the application ID and secret instead.

A bot answers through its own dispatcher session when the form sets an agent preset, a provider, a model and an absolute working directory. The preset and model lists come from the Host's preset roster and model catalog; a list the Host cannot report becomes a text field. Without a dispatcher, the page states whether the IM host's default dispatcher receives the bot's messages or whether they are ignored.

### Remote `imConnector`

| Method | Behavior |
|---|---|
| `snapshot()` | Registered platforms, every bot with its run state and scalar options, whether a default dispatcher exists, and `refreshIntervalMs` |
| `create(request)` | Store a bot from an application ID and secret |
| `update(id, patch)` | Replace the label, options, `enabled` or access; a new dispatcher keeps the guidance text, output renderer, delivery mode and tool restrictions of the current one, and access without `dispatch` removes it |
| `setSecret(id, secret)` / `removeBot(id)` | Replace the secret / delete the bot |
| `check(id)` | The platform's readiness report |
| `provision(request)` | Stream: the platform's notices (`message`, `url`, `code`), then `created` with the stored bot; cancelling the stream aborts the run |

Failures are `imConnector/configuration`, `imConnector/conflict`, `imConnector/not-found` and `imConnector/unavailable` for the connector's error codes, and `imConnector/provision-failed` with the platform's `reason` (e.g. `expired`, `denied`) for a run that ends without an application. The Host also refuses empty admitted IDs and an incomplete dispatcher or one with a relative directory before anything is stored. No method names a resource, so only the owner, or a non-owner Peer with a `global` grant, may call them.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host controller `ImConnectorController` (service key `imConnectorController`) injects `imConnector` and `im` and projects connector bots into browser-safe values: secrets are omitted, options keep only string, number and boolean values, and a dispatcher keeps only the four fields the page edits. `provision` bridges the connector's `notify` callback into the stream's items and refuses `prompt` with reason `prompt`; its `finally` aborts the run and waits for it, so an abandoned stream never leaves a run waiting.

The browser mounts the generated contribution, then one `ImBotsModel` that owns the page state: it reads the snapshot when a page starts watching, after each successful mutation, on `connection/reset`, and every `refreshIntervalMs` while a page is open; refreshes requested during a read coalesce into one more read.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host controller and its Remote methods |
| [`src/types.ts`](src/types.ts) | Browser-safe values and the `imConnector/*` failure codes |
| [`src/client/model.ts`](src/client/model.ts) | Shared page state, refreshes and Remote actions |
| [`src/client/BotsPage.tsx`](src/client/BotsPage.tsx) | Bot list and Add bot entry |
| [`src/client/BotCard.tsx`](src/client/BotCard.tsx) | One bot's state, check, edit, secret and removal |
| [`src/client/AddBot.tsx`](src/client/AddBot.tsx) | Scan and credentials flows |
| [`src/client/AccessFields.tsx`](src/client/AccessFields.tsx) | Admitted IDs, publishing and dispatcher fields |
| [`src/client/QrCode.tsx`](src/client/QrCode.tsx) | QR code rendering with [`uqr`](https://github.com/unjs/uqr) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM connector](../im-connector/README.md) — bot records, secrets, admission rules and provisioning.
- [Feishu / Lark platform](../im-connector-lark/README.md) and [QQ platform](../im-connector-qq/README.md) — options, scan flows and readiness issue codes.
- [IM subsystem](../../../docs/subsystems/im.md) — dispatchers and admission.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [IM host](../im/README.md#model-experience): the dispatcher composition the page saves selects the agent preset, model and working directory of the session that answers a bot's messages.

#### KV Cache effect

The page adds no model input. Changing a bot's dispatcher changes the composition of its dispatcher session; the IM host owns that session's prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A platform question during provisioning is refused and ends the run; neither the Feishu / Lark nor the QQ platform asks one.
- The working directory is typed text; the page offers no directory picker.
- Run states reach the page by polling every `refreshIntervalMs`; the connector emits no change events.
- Only the Feishu / Lark product is chosen on the page, at creation; other platform options keep their defaults.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
