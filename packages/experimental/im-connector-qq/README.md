---
description: "QQ official bots for the IM connector: the qq platform, bot binding by QR code, and a check of the bot's credentials."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-im-connector-qq

English | [中文](README.zh.md)

## Summary

Run QQ official bots through [`@deepseek-ai/dsh-experimental-im-connector`](../im-connector/README.md). The plugin registers the `qq` platform: each bot runs one [`@deepseek-ai/cordis-plugin-im-adapter-qq`](../../../vendor/plugin-im-adapter-qq/src/index.ts) instance with the bot's own application. A human binds a bot by scanning a QR code with mobile QQ, and a readiness check reports whether the platform accepts the bot's credentials.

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
- id: im-connector-qq
  name: '@deepseek-ai/dsh-experimental-im-connector-qq'
```

### Bot options

A bot of the `qq` platform takes these options; the rest of the adapter configuration keeps its defaults.

| Option | Default | Meaning |
|---|---|---|
| `sandbox` | `false` | Talk to the sandbox REST host |
| `markdown` | `false` | Send markdown messages; the application needs the markdown permission |
| `keyboard` | `false` | Send custom keyboards with markdown messages; the application needs the keyboard permission |
| `stream` | `false` | Stream C2C replies; desktop QQNT clients cannot display streamed messages |

The Satori bot id of a bot is `qq:<appId>`.

### Bind a bot by scanning

`ctx.imConnector.provision({ platform: 'qq', label, options, access, interaction })` creates a bind task and sends one notice whose `url` is the bind page. A surface shows the URL as a QR code for mobile QQ and as a link. When the task expires before the human finishes, the run creates a new task and sends a notice with the new page, until the request's signal aborts. Once the human binds a bot, the connector stores it with the bot's credentials and the scanning user's open id as `owner`; with `admitOwner: true` the owner is also added to `access.users`. The page names the integration with the source `dsh-qqbot`.

A bot whose credentials the human already has is created with `ctx.imConnector.create` from its AppID and AppSecret.

`ctx.imConnector.userAvatar(id, openId)` answers `https://thirdqq.qlogo.cn/qqapp/<AppID>/<openid>/100`, the platform's 100-pixel avatar of a user by the bot's AppID and the user's openid for it, such as the bot's `owner`.

### Check readiness

`ctx.imConnector.check(id)` asks the token endpoint for an access token with the bot's credentials. It answers `ready` when a token is issued, `incomplete` with a `credentials` issue when the platform refuses the AppID or AppSecret, and `unknown` with the error when the request fails or the answer is unreadable.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Binding generates a random 32-byte key for each task and sends it with `POST https://q.qq.com/lite/create_bind_task`. It polls `POST https://q.qq.com/lite/poll_bind_result` every 2 seconds, retrying a failed, refused or unreadable poll at the same interval. Status 1 is pending, 2 is bound and 3 is expired. A bound answer carries the AppID, the scanning user's open id and the AppSecret encrypted with AES-256-GCM under the task's key: base64 of the 12-byte IV, the ciphertext and the 16-byte tag. Every request goes through `ctx.http` and reads the JSON body whatever the HTTP status.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin and the `qq` platform registration |
| [`src/options.ts`](src/options.ts) | Bot options |
| [`src/binding.ts`](src/binding.ts) | The bind flow, the bind page and secret decryption |
| [`src/readiness.ts`](src/readiness.ts) | The credential check |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM connector](../im-connector/README.md) — bot records, provisioning and readiness through `ctx.imConnector`.
- [QQ adapter](../../../vendor/plugin-im-adapter-qq/src/index.ts) — what a running bot does on the platform.
- [IM subsystem](../../../docs/subsystems/im.md) — the IM host and its admission rules.

-----

<a id="model-experience"></a>
## Model Experience

None, as the plugin only runs adapters and binds platform bots, and message content reaches models through the [IM host](../im/README.md#model-experience).

#### KV Cache effect

Independent: the plugin starts no model request and adds no text to one.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The following constraints apply to `@deepseek-ai/dsh-experimental-im-connector-qq`:

- **The bind endpoints are not publicly documented** — the flow follows the platform's own scan-binding client, and a change on the platform side needs a change here.
- **Gateway intents are not checked** — the platform offers no read of an application's granted intents; a bot whose application lacks group or C2C message intents is reported `ready` and fails when its gateway connects.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
