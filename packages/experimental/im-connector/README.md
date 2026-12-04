---
description: "Create IM bots at run time: platform plugins register how a bot runs, and the connector stores each bot and its secret, runs its adapter, and provides its admission rule to the IM host."
kind: "package-reference"
---

# @deepseek-ai/dsh-im-connector

English | [中文](README.zh.md)

## Summary

Run any number of IM bots, of one platform or several, without a profile row or an environment variable per bot. A platform plugin registers how a bot of its platform runs. The connector (`ctx.imConnector`) stores each bot with its secret in the credential store, runs every enabled bot as one adapter instance under the platform plugin, and provides the bot's admission rule to [`@deepseek-ai/dsh-im`](../im/README.md). A platform that no bot uses runs nothing.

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

Mount `@deepseek-ai/dsh-im-connector` after `@deepseek-ai/dsh-im`, together with a credential store and the plugins of the platforms to offer. The connector has no configuration.

```yaml
- id: im-connector
  name: '@deepseek-ai/dsh-im-connector'
```

### Register a platform

A platform plugin injects `imConnector` and registers one `ImConnectorPlatform` as an effect, so withdrawing the plugin withdraws the platform and stops its bots. The registration names the Satori adapter one bot runs, the schema of a bot's platform options, the Satori bot id of an application, and the adapter configuration of one bot.

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { ImConnectorPlatform } from '@deepseek-ai/dsh-im-connector'

declare const platform: ImConnectorPlatform<{ domain: 'feishu' | 'lark' }>

export const name = 'im-connector-example'
export const inject = ['imConnector']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.imConnector.registerPlatform(platform))
}
```

Each enabled bot of the platform runs as `ctx.plugin(platform.adapter, platform.adapterConfig(bot, options, secret))` in the registering plugin's context. A platform id is unique among active registrations.

Two hooks are optional. `provision(session)` creates a platform application through a conversation with the human and returns its credentials, the creator's user id and any options it learnt; `session` carries the resolved options, the bot's label, an abort signal and the `notify` / `prompt` callbacks of [authorization flows](../../credentials/authorization/README.md). `check(bot, options, secret, signal)` reports whether the application is set up to run its bot. [`@deepseek-ai/dsh-im-connector-lark`](../im-connector-lark/README.md) and [`@deepseek-ai/dsh-im-connector-qq`](../im-connector-qq/README.md) implement both. A third optional hook, `userAvatar(bot, userId)`, derives the image URL of a platform user as the application sees them without a request; the QQ platform implements it.

### Manage bots

| Method | Behavior |
|---|---|
| `create(input)` | Store a bot of a registered platform with its label, application id, secret, options, optional owner, `enabled` (default `true`) and `access`; start it when enabled |
| `update(id, patch)` | Replace the label, options, `enabled` or `access`; new options restart the adapter |
| `provision(request)` | Run the platform's `provision` hook with the request's `interaction` and `signal`, then store the bot as `create` does, adding the reported owner to `access.users` when `admitOwner` is set and storing nothing when the platform reports no owner to admit; other operations are not held back while the human answers |
| `userAvatar(id, userId)` | The platform's avatar URL of one user for the bot's application, or undefined when the platform is not registered or has no `userAvatar` hook |
| `check(id, signal?)` | The platform's readiness report: `ready`, `incomplete` with issues (`code`, `message`, optional `items` and `url`), or `unknown` with its reason, also when the platform has no `check` hook |
| `setSecret(id, secret)` | Replace the secret and restart the adapter |
| `remove(id)` | Stop the bot and delete its record, admission rule and secret; the platform application is left as it is |
| `list()` / `get(id)` | Read stored bots |
| `state(id)` | `stopped`, `unavailable`, `conflict`, `starting`, `running` with the Satori connection status and the bot user's avatar URL when the platform reported one, or `failed` with its reason |
| `platforms()` | Ids of the active platform registrations |
| `observe(listener)` | Run `listener` after each settled operation, when a bot starts loading, and when the Satori login of a stored bot is added, updated or removed; returns the function that stops it. The listener reads the new state itself |

A bot's `access` is its admission rule: the admitted `chats` and `users` (empty admits any), whether hosted sessions may publish into those chats (`writable`), and an optional `dispatch` session that receives the bot's addressed messages no other listener handled. An empty `users` list with an empty `chats` list admits every sender who reaches the bot, so a caller that creates a bot for one person passes that person's user id. The connector provides the rule as `im-connector:<bot id>` to `ctx.im.sources` while the bot is enabled, whether or not its platform is registered.

Creation refuses an unregistered platform (`unavailable`), an empty label, application id or secret, options the platform's schema refuses (`configuration`), and a second bot of the same Satori id (`conflict`). Every failure is an `ImConnectorError` with that `code`. `provision` also refuses a platform without a `provision` hook (`unavailable`), and ends with the platform's own error, a declined prompt or the abort reason when the run does not finish; withdrawing the platform registration aborts its runs. A notice the surface fails to render is logged and dropped.

<a id="relationship-to-connector-plugins"></a>
### Relationship to connector plugins

The IM connector and the [connector plugins](../../connector/README.md) are separate layers that do not depend on each other. A connector plugin keeps one user's account with a third-party service, such as a CLI sign-in or an MCP OAuth grant, so that agents use the service as that user, and shows the account on the Plugins page through [`ctx.connectorAccounts`](../../client/ui-connector-account/README.md). The IM connector creates bots: each bot is its own platform application, with its own secret, admission rule and dispatcher session, and the [Bots page](../client-ui-im-connector/README.md) manages them. A platform registers with `ctx.imConnector` whether or not a connector plugin exists for it. The QQ platform has none, and the Feishu / Lark platform runs whether or not the [Feishu plugin](../../connector/feishu/README.md) is installed. Neither layer reads the other's credentials, so the Feishu plugin's `lark-cli` sign-in and a Feishu bot's application stay independent. Both layers show a platform's page only over HTTPS, or HTTP on a loopback host, and only in the browser that started the operation.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Bot records live in the `im_connector` storage domain, keyed by a local id `bot-<hex>` that is independent of the platform application. A bot's secret is the credential record `im-connector/<bot id>`, stored as `{ kind: 'grant', payload: { secret } }`. Creation writes the secret before the record and deletes it again when the record write fails.

Every mutation and every adapter start and stop runs in one queue, in call order. A bot runs while it is enabled and its platform is registered; each run remembers the registration and the revision of the bot's options and secret it started with, and a change of either restarts it. A bot whose Satori id another plugin already mounts reports `conflict` and does not start. On start the connector reloads every bot and provides the rules of the enabled ones before any platform registers, so a message a bot admitted before a restart finds its rule within the IM host's `sourceWaitMs`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `ImConnector` service: platform registrations, bot operations, adapter runs, admission rules and secrets |
| [`src/types.ts`](src/types.ts) | Bot records, access, states and the platform registration |
| [`src/state.ts`](src/state.ts) | The `im_connector` storage domain |
| [`src/error.ts`](src/error.ts) | `ImConnectorError` and its codes |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM host service](../im/README.md) — admission rules, `ctx.im.sources.provide`, and dispatchers.
- [IM subsystem](../../../docs/subsystems/im.md) — public types and Cordis API catalog.
- [Credentials](../../credentials/credentials/README.md) — the record store bot secrets live in.
- [IM bot page](../client-ui-im-connector/README.md) — manage bots from the IM bundle's plugin page.
- [Connector plugins](../../connector/README.md) — third-party accounts agents use, a layer separate from IM bots.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [IM host](../im/README.md#model-experience): a bot's `access.dispatch` composes the dispatcher session its messages reach, and its guidance text renders in that session's prompt.

#### KV Cache effect

The connector adds no text of its own; the IM host and the dispatcher session it configures own request content and prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The following constraints apply to `@deepseek-ai/dsh-im-connector`:

- **Single-process ownership** — two processes sharing one `$DSH_HOME` both run every enabled bot, and the platform splits events between their connections.
- **Conflicts are checked at start** — a static adapter row that mounts the same Satori id after a connector bot started is not detected.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
