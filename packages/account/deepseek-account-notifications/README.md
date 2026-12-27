---
description: "Notifications of the signed-in DeepSeek account for the browser: one Host service reads the list and the content of a notification from the Harness API and reports how the user handled each one."
kind: "package-reference"
---

# @deepseek-ai/dsh-deepseek-account-notifications

English | [中文](README.zh.md)

## Summary

`dsh-deepseek-account-notifications` serves the notifications of the signed-in DeepSeek account to the browser under the Remote namespace `accountNotifications`. It reads the unconsumed list and the localized content of one notification and reports displays, action clicks, and dismissals. Each request goes to the Harness API with the authorization that [`ctx.deepseekAccount`](../deepseek-account/README.md) releases. The browser package [`dsh-client-ui-account-notifications`](../../client/ui-account-notifications/README.md) polls it and renders the cards.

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

### When to use it

Mount it in a composition whose browser shows account notifications. The `web-app` bundle carries its row beside the browser package. It requires `ctx.deepseekAccount` and waits until that service is mounted. While no account is signed in, every operation answers its signed-out outcome and sends no request.

### Configuration

| Key | Default | Meaning |
|---|---|---|
| `requestTimeoutMs` | `30000` | Deadline of each notification request, in milliseconds; 1 to 120,000 |

The Harness API origin and the request headers belong to the account service, whose `authorize()` serves the `harness` domain; see the [account package](../deepseek-account/README.md).

### Remote operations

Each operation takes the identity of the requesting UI, `AccountClientMetadata`, which the account service turns into client headers; the language selects the server-authored copy.

| Operation | Request | Answer |
|---|---|---|
| `getNotifications(client)` | `GET /api/v0/users/notifications/list` | The unconsumed notifications in server order and the delay before the next query, or `null` |
| `getNotificationContent(id, client)` | `GET /api/v0/users/notifications/content?id=…` | The localized content of one notification, consumed or not, or `null` |
| `reportNotificationEvent(id, event, client)` | `POST /api/v0/users/notifications/events` | `true` once the server accepts the event, or `false` |

`null` and `false` are the signed-out outcome: no account is signed in, the server refused the sign-in, or the sign-in was removed or replaced before the answer was read. An answer that arrives after another account signed in is discarded, so a card never shows the previous account's notification. The notification types are in the [`types`](src/types.ts) entry, which the browser imports.

### What can go wrong

- A request that gets no response, passes its deadline, or answers an unsuccessful status throws `AccountNotificationError` with code `ACCOUNT_NOTIFICATION_REQUEST_FAILED`; the underlying failure is its `cause`.
- A business code other than zero, a list that is no list, content with unsupported fields, and content of another notification throw `ACCOUNT_NOTIFICATION_INVALID_ANSWER`. The message names the refused fields and never their values.
- One list entry with unsupported fields is skipped with a Host warning; the other entries are returned.
- HTTP 401 and code 40003 invalidate the sign-in through the authorization's `reject()` and answer the signed-out outcome.
- Credential store failures propagate from `ctx.deepseekAccount.authorize()`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design philosophy

- **The account service authorizes, this service sends.** The service asks `ctx.deepseekAccount.authorize()` for the `harness` domain. It reads no credential and builds no header: the endpoint and the headers come from the authorization.
- **It sends its own requests.** Beside the authorization, the account service supplies only the parser of the response envelope, [`parseApiResponse()`](../deepseek-account/README.md). Paths, business codes, and the notification fields are defined here.
- **A sign-in change ends a request.** Each request runs under the authorization's `revoked` signal, which the account service aborts when the stored grant is removed or replaced.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The service: the three Remote operations, the request, and its signed-out outcomes |
| [`src/notifications.ts`](src/notifications.ts) | Validation of the list, the content, and the event acknowledgement |
| [`src/error.ts`](src/error.ts) | `AccountNotificationError` and its codes |
| [`src/types.ts`](src/types.ts) | Client-safe notification types |

### Lifecycle

The service keeps no state between requests. Unloading the plugin aborts the requests in flight, and each answers its signed-out outcome.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Account package map](../README.md) — the account service and this service.
- [DeepSeek account subsystem](../../../docs/subsystems/account.md) — the notification types and the generated Remote reference.
- [DeepSeek account credential source](../../../.agents/notes/implemented/architecture/2026-12-25-deepseek-credential-sources.md) — why notification requests live outside the account service.

-----

<a id="model-experience"></a>
## Model Experience

None, as notification requests add nothing to a model request and write no Session event.

#### KV Cache effect

No invalidation; no notification enters a request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when this package is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **No retry** — a failed read is retried by the browser's next poll, and a failed event report is not sent again.
- **Business codes are not interpreted** — every non-zero business code is one failure; the browser shows no per-code message.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
