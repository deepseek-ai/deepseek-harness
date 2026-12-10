---
description: "QR login, private login links, and owner-approved browser pairing."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-remote-connection

English | [中文](README.zh.md)

## Summary

Settings shows shared sign-in guidance, then access-address and QR login cards. A signed-in owner can generate a one-use QR code or copy a tokenized URL to sign another browser into the same Host. QR redemption issues a Remote browser cookie; credential links use independent Token login. Without a credential link, copying uses the clean address. Credential warnings follow QR generation or successful copying of credentials. The login link displays its token and fades at the right edge. Clipboard outcomes use a shell toast that survives closing settings.

## Table of Contents

- [Use this package](#use-this-package)
- [Authentication and failures](#authentication-and-failures)
- [Pairing requests](#pairing-requests)
- [Add settings options](#add-settings-options)
- [Replace the settings panel](#replace-the-settings-panel)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Use this package

The Web bundle mounts this plugin. Its Host half requires `connection`, `connection.authentication`, `credentials`, `webServer`, and `webApp`; its Client half contributes the panel to browser settings through `settings.section`. The Desktop window omits this section. Removing the plugin removes its page, endpoints, outstanding invitation, and Remote Peers. Already-issued Remote cookies require this provider to be active; valid cookies can be used again after the plugin reloads with the same credential record. The settings panel supports all eight shipped UI languages; the anonymous login page supports English and Chinese. Both cards enclose their titles. The section heading and introductory text match the Models settings typography and spacing. QR actions share the title row on wide cards and stack at full width below the title on narrow cards. The panel uses standard small buttons. The URL field matches the copy button’s 28px height and centers the address text vertically. On narrow cards, the copy button spans the card’s content width below the URL field. The copy button keeps its label while disabled. The expiry banner sits below the QR header and spans the card's content width. The countdown is centered below the QR code, with an additional 16px bottom margin before the credential warning. Regenerating a visible code replaces only the QR image with a spinner; the countdown, warning, and link controls stay in place. Cancelling closes the preview and restores **Create QR code** without a success message.

QR login uses the advertised application URL, which supports HTTP and HTTPS, must name a non-loopback address reachable by the phone, and must pass Connection's trusted-host checks. Configure the listener, optional certificate or reverse proxy, `publicUrl`, and trusted hosts through the existing [Web application](../../bundle/web-app/README.md) configuration. This plugin never changes the listening interface or discovers a network address. A reverse proxy must preserve the external Host, remove its configured path prefix, and protect its upstream connection. A plain HTTP listener issuing a cookie for an HTTP public URL omits `Secure`; HTTPS listeners and HTTPS public URLs behind a TLS-terminating proxy retain `Secure`. An HTTPS proxy must enforce HTTPS for its public origin. The settings panel allows HTTP login and reminds the user that HTTP transmits login credentials without encryption.

The panel shows unmet address prerequisites in a shared notice above the cards. For a trusted loopback address such as `127.0.0.1`, the access-address card shows the Token login link when the provider supplies one. The owner can copy it to sign in with another browser on the same computer. QR login stays hidden because other devices cannot reach this address. Wildcard and untrusted addresses show only the clean URL. Pairing approvals remain available. Deployment-read failures remain retryable in the address card while QR login is unavailable. Reconnecting checks the address prerequisites again.

`cookieMaxAgeDays` defaults to 30 and fixes each Remote cookie's absolute lifetime. `ticketLifetimeMs` defaults to 120000. `pollIntervalMs` defaults to 1000 and controls the settings panel's status checks while its code is displayed. Only one invitation is outstanding per plugin instance: generating another replaces the previous one, and cancelling an old invitation does not cancel its replacement.

Device management shows the current device first when identified, followed by other devices in order of most recent sign-in. Rows show the device name, connection state, and available last sign-in time, without a separate device-type or version line. An empty directory hides the section. Sign-out and reload buttons keep the same compact appearance on desktop and touch screens, with an expanded touch target. A browser awaiting approval shows **Pairing**. Approve or deny it under **Pairing requests**. After sign-in, the row shows **Waiting for connection** until the browser connects, then **Online**. To sign out another device, online or offline, choose **Sign out** on its row and confirm the device name. A toast reports the result. When sign-out completes and the device has no other login, its row disappears until it signs in again. If that row still has keyboard focus when it disappears, focus moves to the Device management heading. Devices that disconnect or have only some credentials revoked remain listed.

## Authentication and failures

The QR uses the advertised application root with `?login=qr` and an independently generated 256-bit credential in the URL fragment, never the process launch token. The root login page removes the fragment and exchanges it with a same-origin POST to `?login=qr`. GET and HEAD do not redeem it. Remote applies WebServer’s anonymous source checks before reading the exchange, checks the advertised authority, consumes the credential once, and signs its own owner browser cookie. On success the browser opens the application automatically at the clean URL. Redeemed, expired, cancelled, replaced, and pre-restart invitations cannot be exchanged again.

Only an authenticated owner can create, inspect, or cancel invitations. The Host retains a digest of the credential, not its reusable plaintext. The public page has no authenticated application injections and sends no credential to third parties. Failed QR exchanges keep the ordinary login page and its configured Token form available, with a localized banner explaining the failure. An interrupted exchange may already have issued the cookie; the banner offers a clean application link to check an unconfirmed result and never retries the one-use credential automatically.

The owner-only `loginUrl()` method reads the Token entry that the same WebServer publishes through `webserver/entry-url`. Its URL carries the Host process launch token in `?token=…` and remains reusable until the Host restarts. The settings panel reads the link for each visit and holds it in memory. Until the Host confirms access, the link field shows only the current page’s origin and the copy button is disabled. Signing out this browser from another device closes its connection, clears the link and disables copying even while the panel stays open. If a settings request fails during the same settings visit and on the same connection, the plugin withdraws the link and checks the session against the application root. A confirmed session can copy the clean advertised address when a Token link is unavailable. Leaving the panel discards the credential. A successful copy of the current credential displays a warning for this visit. A clipboard write started before the panel closed can still report its outcome in a toast. A refused write can be retried. Copying the address and creating a QR invitation are independent actions. Link reads and clipboard outcomes stay out of logs and persistent storage.

Remote stores its signing key in `client-remote-connection/browser-session`. A fresh QR or approved pairing login gets a distinct signed v2 Cookie, even if another fresh login starts at the same instant. An exchange with a valid, unrevoked Remote Cookie for the same authority gives that login a new expiry and preserves its identity in a v3 Cookie. The previous Cookie remains valid until its own expiry or logout. Existing v1 Cookies follow the same renewal and expiry rules. All three versions bind the listener protocol, normalized Host, and absolute expiry. Preserve the signing record across restarts. A damaged signing record prevents activation.

Remote owns the Peers for its signed QR and pairing credentials. The first authenticated request for each distinct login gets an owner Peer, including when only request headers are available. Requests and WebSocket connections for the same login share the live Peer, including after Cookie renewal in another tab. An index read releases its reference when it finishes rendering the page. When [Device Hub](../../host/device-hub/README.md) is active, Remote registers pending pairings and authenticated Peers. Remote records the device ID supplied by the Hub’s active recognition policy for each identified Peer. On reconnection or Hub reload, Remote registers the Peer with its provisional identity and the device last identified for that login. The new Hub waits for fresh recognition before treating the Peer as that device. Existing WebSockets stay connected during reload. A browser can hold both a Token Cookie and a Remote Cookie. Each issuer tracks the device identified for its own Peer. A credential that has never been associated with that device can remain valid after device logout.

The Remote sign-in page asks browsers for their device model, operating system version, and browser version. Device Hub reads the Client Hints and User-Agent from request headers. Remote registers the available details with the Hub and can fill in missing values when the browser sends them on a later authenticated request. The login time comes from the first Cookie issued for that login and stays the same across renewals.

With the default `browserLogout: revoke`, another signed-in device can revoke the target’s QR and pairing logins even after its last tab closes. A request to a protected route with only the revoked Cookie returns HTTP 401. Set `browserLogout` to `none` to disable remote logout for these logins. Set a stable `logoutRealm` on Remote to retain the listener’s credential bindings across port changes.

Remote records the revocation of the device’s QR and pairing credentials before closing their Peers and WebSockets. Its `revoked` result confirms both steps. A `partial` result means the credentials have been revoked and connection cleanup could not be confirmed. A new logout request retries cleanup for connections still open. Remote withholds admission while its revocation records are unavailable. An invalid revocation record at startup prevents activation and reports its credential key. Restore a compatible record and reload Remote to resume admission.

Remote uses one root login document for ordinary sign-in and QR exchange. A trusted but unauthenticated visit to the ordinary root receives HTTP 401; HEAD retains 401 without a body. The `login=qr` mode returns the same ordinary login document with HTTP 200 even when the browser already has a login cookie; it shows a centered HARNESS wordmark, spinner, and localized **Signing in…** status during QR exchange, then restores the sign-in controls if the exchange fails. The document exposes no Token value or private application injections; the Token form appears whenever Token publishes an entry. The Token field accepts either a token or a full login link, and its placeholder uses the current page’s protocol, address, port, and application path with `xxx` as the example token and the theme’s caption color. Existing query parameters and fragments are omitted. Initial HTML uses a generic address template until the page initializes. Its hint directs users to copy a link from Settings → Remote connection on a signed-in device and paste it into this page. The page uses the application’s default font stack and grayscale text rendering. The Token field uses the theme’s blue focus border, with validation errors taking priority. Outside QR mode it renders the application with the admitted Peer. Source rejection remains 403; authentication failure without another successful provider remains 503.

## Pairing requests

The anonymous root page places Token entry and device pairing in separate cards below a shared heading. Its introduction asks users to choose one of the available sign-in methods. Both cards place a heading and description before their controls and use matching typography and spacing. Token errors appear below the field while the sign-in guidance stays visible. QR exchange feedback appears above both cards; a failed exchange leaves both sign-in methods available. Its deferred public `pairing/client.js` script defines `dsh-device-pairing`; the element owns the request controls, styles, and translations without loading authenticated Client modules. The Host generates this script from self-contained browser functions and public data shipped in its ordinary entry; plugin reload replaces the script with the current implementation. Removing the element aborts its work and discards its private ticket; browser back/forward-cache suspension preserves the ticket and resumes status checks.

The anonymous pairing card places the code, Request again, Cancel request, and waiting status in order, with the countdown beside the status. Request and status-check failures appear in full-width error banners; denial and expiry use warning banners. These banners have no icons; their border, spacing, and radius match the banners in Remote connection settings. The countdown stays outside these banners. Network and server failures show automatic reconnection status. HTTP 429 responses show an automatic retry notice; exhausted rate-limit retries ask the user to wait before requesting again. Exhausted recovery shows an error banner with Request again and no separate status-query action. The request action retains its primary foreground color while disabled. Confirmed cancellation restores Request to pair without a cancellation notice.

Settings shows pairing requests in a separate card after the access address and QR login cards, even when the advertised QR address is unavailable. The full-access warning banner appears only while the card displays requests. If a list read fails, the card hides the requests and warning and shows an error with **Retry**. A successful retry displays the latest list. A browser signed in through pairing has owner access and can approve requests from other devices. Pairing, QR, and link login keep independent state: creating or cancelling a pairing request does not replace a QR invitation or the reusable login link.

The public POST routes `pairing/request`, `pairing/status`, and `pairing/cancel` declare anonymous authentication; WebServer applies the Host, Origin, and Fetch Metadata checks before invoking their handlers. URLs resolve relative to the application directory for reverse-proxy mounts. The browser generates an ID and random secret before sending the first creation request. All three routes accept exactly these two JSON fields. Repeated creation with the same ID, secret, and origin returns the retained ticket without extending its expiry or changing its decision, including after cancellation. The Host generates a separate display code and retains the original connection IP. Only the applicant holds the secret; the display code cannot query, cancel, or collect the request. Settings uses `remoteConnection/pairingRequests` and `remoteConnection/decidePairing`; both require an active owner invocation, including when an API peer has method grants.

Approval rows display `sourceIp`, captured from the creating connection and normalized for IPv4/IPv6; missing addresses display Unknown. Forwarded headers are ignored. Behind a proxy this is the proxy's IP. `authority` remains the application's origin binding, never the displayed source; an IP does not identify a device or authorize access.

The first approval or denial wins. Cancellation can withdraw an uncollected approval. Approval lets the applicant collect a Remote cookie through the same private issuer used for QR redemption, independently of Token authentication. Retrying a lost response before request expiry returns the same cookie without extending its lifetime. Denial, cancellation, expiry, and plugin shutdown cannot create a login.

When an owner decision returns `approved`, `denied`, or `unavailable`, the card removes the request from the visible list before displaying the outcome notice. Earlier in-flight reads cannot restore the row, and the card immediately requests fresh data, including after a list read failure. An unknown decision outcome leaves the request in the list until a later read confirms its state. Changes from other devices and request expiry appear through the regular polling interval.

The applicant can cancel while creating a request or waiting for approval. If the creation response is unknown, the browser first repeats creation with its retained credentials to recover the same ticket, then confirms cancellation. An unknown cancellation retains those credentials; it cannot start another request.

The waiting page shows the remaining time. Creation, status reads, cancellation, and authorization checks have a complete-response timeout. Network failures, unreadable responses, HTTP 429, and server failures retry automatically with exponential delays starting at `pollIntervalMs`, capped by `retryMaxDelayMs`, for at most `maxRetries` additional attempts. A successful status read resets this budget. Other HTTP refusals stop immediately. Exhaustion stops automatic work and shows an error banner. **Request again** confirms that the previous request ended before creating new credentials and a new pairing code; an unconfirmed cancellation never creates a replacement. In-flight work is aborted and its late result cannot overwrite a replacement. After denial, cancellation, or confirmed expiry, the same action creates a fresh request.

At local or Host-reported expiry, the page aborts pending pairing work and checks browser authentication with a no-store `HEAD` request to the clean application URL. `200` opens the application; after `401`, the browser also confirms cancellation of the old request, whose Host expiry can be later than the local deadline. Only then can it finish expiry or create a replacement. Failed checks use the same bounded recovery. Exhaustion retains the credentials and reports an unknown sign-in outcome; **Request again** repeats this check before it can create another request. Only a confirmed signed-out browser can start again; cancelling a fetch does not undo a cookie already received.

Configure request limits under this plugin's `pairing` field:

| Field | Default | Meaning |
|---|---:|---|
| `pairing.requestTtlMs` | 300000 | Request lifetime, including approved delivery retries; must exceed the polling interval |
| `pairing.maxRequests` | 32 | Maximum retained pending and terminal requests |
| `pairing.requestIntervalMs` | 1000 | Minimum interval between creations across applicants |
| `pairing.pollIntervalMs` | 2000 | Minimum applicant polling interval, initial retry delay, and cadence for periodic Settings refreshes |
| `pairing.requestTimeoutMs` | 10000 | Timeout per HTTP attempt, including response-body reading |
| `pairing.maxRetries` | 3 | Additional attempts after transient failures |
| `pairing.retryMaxDelayMs` | 10000 | Maximum exponential retry delay; must be at least the polling interval |

Requests are process-local and remain in the bounded pool until expiry, including after a decision. Restarting or unloading the plugin clears them without revoking issued cookies. A full pool or creation rate limit asks the applicant to retry later; a failed poll retains the private ticket for recovery.

## Add settings options

Register in the root-scoped list `settings.remoteConnection.extensions` to add options after the main panel, including its default access-address, QR login, and pairing cards. Each plugin uses a unique `id`; entries render in ascending `order`, then registration order. Extensions appear alongside either the default panel or a replacement. `RemoteConnectionExtensionProps` provides the same shared state hooks, actions, and `close()` as [panel replacements](#replace-the-settings-panel). Each extension owns its rendering and localized copy.

```ts client
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { FunctionComponent } from 'react'
import type { RemoteConnectionExtensionProps } from '@deepseek-ai/dsh-client-remote-connection/client'

declare const ConnectionOptions: FunctionComponent<RemoteConnectionExtensionProps>

export const inject = ['slots']

export function apply(ctx: Context): void {
  ctx.slots.inject('settings.remoteConnection.extensions', () => ctx.slots.register({
    name: 'settings.remoteConnection.extensions',
    id: 'example.connection-options',
    order: 100,
  }, ConnectionOptions))
}
```

## Replace the settings panel

The root-scoped, single `settings.remoteConnection.content` slot replaces the main panel, including the default access-address, QR login, and pairing cards, while retaining its one settings navigation entry and additive extensions. Every occupant receives `RemoteConnectionContentProps` from this package's `/client` type exports: `useRemoteConnection(selector)`, `create()`, `cancel()`, `reload()`, `useLoginLink(selector)`, `copyLink()`, `reloadLink()`, `dismissCopyNotice(sequence)`, and the settings shell's `close()`. Both slot prop types include `useApproval(selector)`, `decide(id, decision)`, and `dismiss()`; render approval controls only while `available` is true. The plugin owns invitation, link, and pairing approval state across replacements, so switching views preserves the current invitation, countdown, and copy feedback. Actions report their outcomes through the state hooks. A replacement owns its rendering and localized copy; it may register its own `locale` namespace.

Register a replacement component from your Client plugin with a lower priority than the default panel's `0`:

```ts client
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { FunctionComponent } from 'react'
import type { RemoteConnectionContentProps } from '@deepseek-ai/dsh-client-remote-connection/client'

declare const CustomPanel: FunctionComponent<RemoteConnectionContentProps>

export const inject = ['slots']

export function apply(ctx: Context): void {
  ctx.slots.inject('settings.remoteConnection.content', () => ctx.slots.register({
    name: 'settings.remoteConnection.content',
    priority: -1,
  }, CustomPanel))
}
```

`slots.inject` supports loading either contribution before the Remote connection plugin and re-registers it when the slot owner returns. Unloading an extension removes only that contribution, preserving the main panel, other extensions, and shared state. Unloading a replacement restores the default panel and its current state; unloading the Remote connection plugin removes both slots, stops polling, discards the link credential and copy notice immediately, and waits for outstanding reads, clipboard writes, and queued refreshes to settle. Only display `ticket.url` as a QR while `phase === 'pending'`: an uncertain operation may retain the ticket for recovery without permitting its display. Never persist or log either credential URL. Replacing this panel does not replace the anonymous login page or any Host login method.

## Further Exploration

- [Web server subsystem](../../../docs/subsystems/web-server.md) — browser services and settings contributions.
- [Connection](../connection/README.md) — request-source policy, provider registration, and Peer ownership.

## Model Experience

None, as this package provides browser authentication and contributes no model input.

#### KV Cache effect

None; this package neither assembles nor sends model requests.

## Known Limitations and Deferred Work

- Before redemption, anyone with the QR can redeem it first. Expiry and single use limit exposure; they do not prevent credential forwarding or phishing. A previewer that executes JavaScript may consume the code.
- Login belongs to the browser that completes the exchange. A scanner's embedded browser and an installed PWA may use different cookie stores. Clearing cookies, changing the Host authority, or cookie expiry requires signing in again.
- A signed-in browser has owner access. Cookie expiry stops new admissions. An established WebSocket can continue until the connection closes, the login is explicitly signed out, or Remote unloads.
- The Host must remain running and reachable after the original browser closes. This plugin supplies neither tunnelling nor remote wake-up.

### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
