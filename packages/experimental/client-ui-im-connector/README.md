---
description: "Manage IM bots on the Bots page in the sidebar: add Feishu/Lark or QQ bots by QR code or credentials in a dialog, edit who they admit and which agent answers, and check their setup."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-im-connector

English | [中文](README.zh.md)

## Summary

Add, edit, check and remove the run-time bots of the [IM connector](../im-connector/README.md) on the Bots page, opened from its sidebar entry. A bot is created in the Add bot dialog by scanning a QR code on the platform or from an application ID and secret the user already has. The page edits who may talk to each bot and which agent preset, model and working directory answer its messages. Secrets go to the Host's credential store and never come back to the browser.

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

Mount the plugin after [`@deepseek-ai/dsh-im-connector`](../im-connector/README.md) and the IM host. Its browser half registers the Bots entry in `sidebar.panellist` and its page under the same key (`im-bots`) of the `main` slot, one outcome notice in `shell.overlay`, and, under the key `@deepseek-ai/dsh-im-bundle` of `plugins.bundle.config`, a summary on that bundle's detail page with the bot count and a button that opens the Bots page through `ctx.layout.selectPanel`.

```yaml
- id: im-connector-ui
  name: '@deepseek-ai/dsh-client-ui-im-connector'
```

The plugin has no configuration.

### The page

The page lists each bot with its name, platform, run state, who may talk to it and which agent answers; a failed bot also shows its reason. Its switch turns the bot on or off, and the name or Edit opens the Edit dialog. The overflow menu holds Edit, Check setup, Replace secret and Remove. Check setup asks the platform whether the application is ready and lists the missing steps with a link to fix each one; the Feishu / Lark and QQ issue codes have localized titles. Edit changes the name, who may talk to it and the answering agent; the row's switch alone turns the bot on or off. Who may talk to it is Only me (its owner, with the avatar the platform derives for them) when the bot has an owner, Everyone, or, for a bot whose stored lists match neither, Keep the current list with its user and chat counts; the page shows no platform IDs. Every save lets agents publish into the admitted chats, since the bot's agent answers through that right. Replace secret writes a new secret and restarts the bot. Remove asks for confirmation, then deletes the bot and its secret and keeps the platform application. Saves, replacements, removals and failed switches are reported as app-wide notices; a failed save keeps its dialog open.

Add bot opens a dialog with these steps:

1. Choose one of the registered platforms.
2. Name the bot, choose the Feishu or Lark product for Feishu / Lark, choose the agent that answers, and choose how to connect: Scan QR code (recommended), where by default only the person who scans may talk to the bot, or Use existing credentials.
3. Scan shows the platform's page as a QR code with its user code, Open link and Copy link, and replaces the code when the platform sends a new page. The instruction text is the page's own per platform; the platform's English notice text is not shown. An expired code offers a new QR code and another failure offers Retry; Back or closing the dialog aborts the run without a notice. Credentials take the application ID and the secret; such a bot has no owner, so everyone who can reach it may talk to it.
4. Done shows the created bot and runs Check setup.

A bot answers through its own dispatcher session, made of a session mode (agent preset), a model and an absolute working directory. The agent is optional: with every field left empty the bot is saved without one and answers no message until the user sets it in Edit; a partly filled agent is refused. The preset and model lists come from the Host's preset roster and model catalog; a list the Host cannot report becomes typed text. The working directory is typed or taken from a known Workspace.

### Remote `imConnector`

| Method | Behavior |
|---|---|
| `watch()` | Stream: the registered platforms and every bot with its run state (with the bot's avatar while it runs), its owner's avatar when the platform derives one and its scalar options, at once and again after each change the connector reports; changes that arrive before the next read are coalesced, and withdrawing the Remote ends the stream |
| `create(request)` | Store a bot from an application ID and secret |
| `update(id, patch)` | Replace the label, options, `enabled` or access; a new dispatcher keeps the guidance text, output renderer, delivery mode and tool restrictions of the current one, and access without `dispatch` removes it |
| `setSecret(id, secret)` / `removeBot(id)` | Replace the secret / delete the bot |
| `check(id)` | The platform's readiness report; an issue's fix link is kept only over HTTPS or HTTP on a loopback host |
| `provision(request)` | Stream: the platform's notices (`message`, `url`, `code`), then `created` with the stored bot; cancelling the stream aborts the run, and a notice whose page is not served over HTTPS, or HTTP on a loopback host, ends it with reason `page` |

Failures are `imConnector/configuration`, `imConnector/conflict`, `imConnector/not-found` and `imConnector/unavailable` for the connector's error codes, and `imConnector/provision-failed` with the platform's `reason` (e.g. `expired`, `denied`, or `page` for a refused page) for a run that ends without an application. The Host also refuses empty admitted IDs and an incomplete dispatcher or one with a relative directory before anything is stored. No method names a resource, so only the owner, or a non-owner Peer with a `global` grant, may call them.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host controller `ImConnectorController` (service key `imConnectorController`) injects `imConnector` and projects connector bots into browser-safe values: secrets are omitted, options keep only string, number and boolean values, and a dispatcher keeps only the four fields the page edits. `provision` bridges the connector's `notify` callback into the stream's items and refuses `prompt` with reason `prompt`; its `finally` aborts the run and waits for it, so an abandoned stream never leaves a run waiting.

The browser mounts the generated contribution, then one `ImBotsModel` that owns the bot list: while the page or the bundle summary watches, it follows `watch` through one `ctx.remote.$stream`, which reconnects after a lost connection, and closes the stream when the last of them stops watching. A mutation changes the list only through that stream. While the connection is lost, or after the stream ended for good, the page keeps the last list with a Retry that opens a new stream. The page receives plain callbacks over that model; the ones that save, replace, remove or switch report their outcome into one notice store that the `shell.overlay` entry renders, so a notice outlives the dialog that started it. The dispatcher choices come from `agentPresets.list()` and `models.catalog()`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host controller and its Remote methods |
| [`src/types.ts`](src/types.ts) | Browser-safe values and the `imConnector/*` failure codes |
| [`src/links.ts`](src/links.ts) | Which platform pages may reach the browser |
| [`src/client/model.ts`](src/client/model.ts) | Shared page state, the `watch` stream and Remote actions |
| [`src/client/mount.ts`](src/client/mount.ts) | Registrations of the sidebar entry, the page, the notice and the bundle summary |
| [`src/client/actions.ts`](src/client/actions.ts) | The page's callbacks and their notices |
| [`src/client/BotsPage.tsx`](src/client/BotsPage.tsx) | Bot list, row menu and the dialogs it opens |
| [`src/client/AddBotDialog.tsx`](src/client/AddBotDialog.tsx) | Add bot steps, scan and credentials flows |
| [`src/client/BotDialogs.tsx`](src/client/BotDialogs.tsx) | Edit, Check setup, Replace secret and Remove dialogs |
| [`src/client/DispatchFields.tsx`](src/client/DispatchFields.tsx) | The answering agent's fields |
| [`src/client/BotsToast.tsx`](src/client/BotsToast.tsx) | Outcome notices |
| [`src/client/BundleSummary.tsx`](src/client/BundleSummary.tsx) | Summary on the IM bundle's detail page |
| [`src/client/QrCode.tsx`](src/client/QrCode.tsx) | QR code rendering with [`uqr`](https://github.com/unjs/uqr) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM connector](../im-connector/README.md) — bot records, secrets, admission rules and provisioning.
- [Feishu / Lark platform](../im-connector-lark/README.md) and [QQ platform](../im-connector-qq/README.md) — options, scan flows and readiness issue codes.
- [IM subsystem](../../../docs/subsystems/im.md) — dispatchers and admission.
- [Connector account surfaces](../../client/ui-connector-account/README.md) — the Plugins page registry of connector accounts, which IM bots do not use; the [IM connector](../im-connector/README.md#relationship-to-connector-plugins) explains why.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [IM host](../im/README.md#model-experience): the dispatcher composition the page saves selects the agent preset, model and working directory of the session that answers a bot's messages.

#### KV Cache effect

The page adds no model input. Changing a bot's dispatcher changes the composition of its dispatcher session; the IM host owns that session's prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A platform question during provisioning is refused and ends the run; neither the Feishu / Lark nor the QQ platform asks one.
- The working directory is typed or taken from a known Workspace; the dialog does not open the Host's directory picker, which fills only the Workspace flows.
- Only the Feishu / Lark product is chosen on the page, at creation; other platform options keep their defaults.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
