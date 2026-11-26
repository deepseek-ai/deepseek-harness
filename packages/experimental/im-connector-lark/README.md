---
description: "Feishu / Lark bots for the IM connector: the lark platform, app creation by QR code, and a readiness check of the application."
kind: "package-reference"
---

# @deepseek-ai/dsh-im-connector-lark

English | [中文](README.zh.md)

## Summary

Run Feishu and Lark bots through [`@deepseek-ai/dsh-im-connector`](../im-connector/README.md). The plugin registers the `lark` platform: each bot runs one [`@deepseek-ai/cordis-plugin-im-adapter-lark`](../../../vendor/im/adapter-lark/README.md) instance with the bot's own application. A human creates the application by scanning a QR code with the Feishu or Lark app, and a readiness check reports what the application still lacks before its bot can receive messages.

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

Mount the plugin after the connector, with `@deepseek-ai/cordis-plugin-http` and `@deepseek-ai/cordis-plugin-im-core`. It has no configuration.

```yaml
- id: im-connector-lark
  name: '@deepseek-ai/dsh-im-connector-lark'
```

### Bot options

A bot of the `lark` platform takes these options; the rest of the adapter configuration keeps its defaults.

| Option | Default | Meaning |
|---|---|---|
| `platform` | `feishu` | `feishu` (open.feishu.cn) or `lark` (open.larksuite.com) |
| `cardStreaming` | `true` | Edit the card message in place while an answer streams; `false` sends the card once the answer is complete |
| `callbacks` | `true` | Accept `card.action.trigger`, so interactive card buttons work |
| `allowAtAll` | unset | Whether the tenant allows `@all`; unset, the adapter treats it as unknown |

The Satori bot id of a bot is `lark:<appId>`.

### Create a bot by scanning

`ctx.imConnector.provision({ platform: 'lark', label, options, access, interaction })` begins the platform's app registration and sends one notice whose `url` is the creation page and whose `code` is its user code. A surface shows the URL as a link and as a QR code. The page offers the bot's label as the application name, creates a new application only, and adds the scopes, events and callbacks of `requestedItems(options)` to the platform's default template. Once the human confirms, the connector stores the bot with the application's credentials, the creator's open id as `owner` (also added to `access.users` with `admitOwner: true`), and the product the application was issued on as its `platform` option. A human who refuses on the page ends the run with a `LarkRegistrationError` of code `denied`; an expired code ends it with `expired`.

A bot whose application already exists is created with `ctx.imConnector.create` from its application id and secret.

### Check readiness

`ctx.imConnector.check(id)` signs in as the application and reads its published version and its callback subscriptions. It answers `ready`, `unknown` with the error when a read fails or the platform refuses it, or `incomplete` with these issues:

| Code | Meaning | `url` |
|---|---|---|
| `credentials` | The platform refuses the application id or secret | — |
| `unpublished` | The application has no published version | The application's console page |
| `review` | No version is published and the latest one awaits the administrator's review | The application's console page |
| `unreadable` | The platform refuses the check's own reads for a missing scope (`99991672`), as it does while the requested scopes await approval | The application's permission page |
| `scopes` | Required tenant scopes are missing; `items` names them | The launcher page that adds them |
| `events` | `im.message.receive_v1` is not subscribed | The launcher page |
| `callbacks` | `card.action.trigger` is not subscribed while `callbacks` is on | The launcher page |

The required scopes are `im:message:send_as_bot`, `im:message.p2p_msg:readonly`, `im:message.group_at_msg:readonly` and `im:resource`. Card streaming edits an ordinary interactive message and needs no CardKit scope.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Registration follows the device flow of the official Feishu SDK and CLI. It begins with `POST https://accounts.feishu.cn/oauth/v1/app/registration` (`action=begin`, `archetype=PersonalAgent`, `auth_method=client_secret`) and polls with `action=poll` at the interval the platform answers, 5 seconds more after `slow_down` and 1 second more after a failed poll, up to one minute, until the code expires. The creation page is the `verification_uri_complete` page of the begin answer on the chosen product's open host, with the official SDK's presets (`from=sdk`, `tp=sdk`, `source=deepseek-harness`, `name`, `createOnly`, `addons`). A poll that reports a tenant of the other product moves polling to that product's accounts host once. The `addons` parameter of the creation and launcher pages is the JSON of the items, gzip-compressed and encoded as unpadded base64url.

The readiness check obtains a tenant access token with the adapter's token reader and reads `application/v6/applications/{id}/app_versions` and `application/v6/applications/{id}`. Every request goes through `ctx.http` and reads the JSON body whatever the HTTP status.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin and the `lark` platform registration |
| [`src/manifest.ts`](src/manifest.ts) | Bot options, required and requested items, `addons` encoding and page URLs |
| [`src/registration.ts`](src/registration.ts) | The app registration device flow and `LarkRegistrationError` |
| [`src/readiness.ts`](src/readiness.ts) | The readiness check |
| [`src/transport.ts`](src/transport.ts) | Platform requests over `ctx.http` |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM connector](../im-connector/README.md) — bot records, provisioning and readiness through `ctx.imConnector`.
- [Lark adapter](../../../vendor/im/adapter-lark/README.md) — what a running bot does on the platform.
- [IM subsystem](../../../docs/subsystems/im.md) — the IM host and its admission rules.

-----

<a id="model-experience"></a>
## Model Experience

None, as the plugin only runs adapters and sets up platform applications, and message content reaches models through the [IM host](../im/README.md#model-experience).

#### KV Cache effect

Independent: the plugin starts no model request and adds no text to one.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The following constraints apply to `@deepseek-ai/dsh-im-connector-lark`:

- **Requested items depend on the platform** — the creation page adds the requested scopes, events and callbacks only where the platform enables extra configuration for the page, and drops names it does not know; the readiness check reports what is still missing.
- **The long connection is not checked** — whether the application delivers events over the long connection is set in its console and is not part of the readiness report.
- **No user authorization** — the bot acts as the application only; user access tokens are not obtained.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
