---
description: "Sign in through the default launch token and retain browser access through authority-bound Cookies."
kind: "package-reference"
---

# @deepseek-ai/dsh-host-authentication-token

English | [中文](README.zh.md)

## Summary

Open the tokenized launch URL to sign a browser Cookie, then continue accessing the application with that Cookie. API clients exchange the same process token through `/connect` for their independent connection credentials. The plugin preserves the default Cookie format and signing-key record while registering through the common ConnectionAuthentication service.

## Table of Contents

- [Use this package](#use-this-package)
- [Browser logouts](#browser-logouts)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this function plugin beside Connection and Credentials. It also injects `connection.authentication`, which the Connection plugin provides. A WebServer adds HTTP exchange routes; the authentication provider also works in compositions without a Web listener. The plugin contributes a signed `dsh web` entry through `webserver/entry-url`; WebApp owns printing and browser opening. The package's runtime entry exports `name`, `inject`, `Config`, and `apply`.

| Field | Default | Meaning |
|---|---|---|
| `cookieMaxAgeDays` | `30` | Absolute browser and API Cookie lifetime in days |
| `browserLogout` | `revoke` | Allow remote Token logout for online and offline devices. Set to `none` to disable it. |
| `logoutRealm` | Listener protocol and port | Credential directory for this listener. Set a stable name to keep the same directory if a reverse proxy moves its listener. |
| `logoutCloseTimeoutMs` | `3000` | Milliseconds to wait for a login’s WebSockets to close after its credential is revoked, before forcing closure. |

Configure `printUrl` and `openBrowser` on the WebApp runtime, not this plugin. Authentication remains available without startup publication.

A root request carrying the launch-token query is handled by the original token exchange: successful `GET /` returns 303 with a Cookie and redirects to `./`; invalid credentials return 401. Requests on other paths continue to their route owner. When WebApp collects entries after readiness, this plugin appends its process token to the supplied base URL while preserving its authority, path, and other query fields. The contributed entry is eligible for automatic opening. Token neither reads WebApp services nor owns printing, readiness, or the native browser opener.

Browsers send one hostname's Cookies to every port, so the Cookies of all signed-in authorities on that hostname travel in one `Cookie` request header. A successful root exchange therefore also expires the other authorities' Cookies its request carries, except the 16 with the latest claimed issue time. It selects only names of the generated form and reads the issue time without verifying the signature, because another Harness home signs with a different secret. `/connect` exchanges expire nothing.

Opening a valid launch URL issues a browser Cookie valid for another `cookieMaxAgeDays`. Token renews the login when the first Cookie with the expected name is valid for this authority and protocol. Otherwise it starts a separate login. Each login gets its own Peer on first authentication, including requests that supply only headers. A request with headers and an abort signal holds its Peer until the signal ends. Overlapping requests and open connections keep the Peer alive and reuse it across Cookie renewal. If Device Hub mounts or reloads, Token registers its active Peers so open tabs can report presence on their existing WebSockets.

Token registers the original login time with Device Hub from the signed Cookie. Renewal preserves this time. Cookies issued without a login time leave it unknown. After a successful token exchange, supporting browsers can report their model, operating system version, and full browser version on later requests. Device Hub reads the Client Hints and User-Agent from each admitted request. Token uses the result to update the same login’s device information.

`/connect` declares anonymous route admission: Connection checks the source, then the handler verifies the launch token, creates an API Peer, and signs its ID in a v2 Cookie. A valid v2 Cookie authenticates pages and API requests through the same Provider. The Peer's principal and RemoteAccess determine permissions; there is no page/API purpose level. Token permits one `/api/remote.mux` Socket per API Peer: duplicate attachment returns 409 without revoking the first connection. Closing that Socket revokes the credential synchronously, then disposes the Peer; later requests using that Cookie are refused. Other upgrade routes, including Inspector CDP, neither claim the Peer nor revoke it on closure.

The signing secret remains the `client-connection/browser-session` grant record in Credentials. Cookie names, signed audiences, expiry validation, and the listener-controlled `Secure` attribute follow the existing protocol. Reloading retains this root application's launch token and still-valid Cookies and creates new Peer scopes on demand. Token activation failure may leave the application running without this verifier; it does not permit unauthenticated access to protected routes. Desktop can mount this Provider alongside its private-credential Provider.

-----

<a id="browser-logouts"></a>
## Browser logouts

For a device logout, Token revokes every browser credential it has associated with the device, persists the decision and closes those credentials' connections across tabs. Token returns `partial` if it revoked the credentials but could not confirm that every connection closed. A new logout request retries those connections. Other devices keep their access. [Sign out a device](../device-hub/README.md#sign-out-a-device)

Token uses a private fingerprint of the signed authority and nonce so renewed Cookies and reconnecting tabs refer to the same credential. When Device Hub identifies the login’s Peer, Token records its device ID and retains the association across disconnects. Cookie admission carries the last known device ID. When Device Hub reloads, Token supplies the same history for each live Peer while the browser confirms its current profile. Active WebSockets stay open. Natural Cookie expiry affects admission of new requests.

Token verifies and renews existing v1 browser Cookies with the original signing key, including Cookies issued without a nonce. Device revocations are stored separately. When the credential is revoked, the Cookie alone cannot open protected routes. If Token cannot confirm revocations, it reports temporary unavailability. The next sign-in or device logout request retries the credential store. If Token finds an invalid record during activation, it reports the record key and fails to load. Restore a compatible record and reload Token. The `/connect` v2 API credential keeps its own Peer lifecycle.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers its verifier through `ctx.connection.authentication`. Token uses the same login fingerprint to find the browser Peer and its connections, store the device binding, and enforce revocation. Token derives the login’s provisional device ID from this fingerprint. For a valid v1 Cookie without a nonce, Token derives one from its verified signature and carries it into the renewed Cookie. Verified v2 API credentials resolve through the plugin’s API Peer map. The WebServer request listener owns root token exchange, while an anonymous exact route owns `/connect`.

On a WebSocket upgrade, Token verifies that the browser Cookie still authenticates the admitted Peer. When revoking the login, Token cancels pending handshakes and waits for that Peer’s upgraded sockets to close. For API Peers, Token recognizes its own `/api/remote.mux` connections by `apiPeers.get(peer.id) === peer`. Socket closure, error or upgrade failure revokes the API credential before asynchronous disposal. Disposing an API Peer closes its socket. When the Web integration unloads, it revokes its API credentials and awaits cleanup of their sockets and Peers. A synchronous `webserver/entry-url` listener contributes the signed URL.

The original launch-token lifetime and Cookie algorithms stay in the internal [BrowserAuth implementation](src/browser-auth.ts). The [plugin entry](src/index.ts) supplies the Connection, ConnectionAuthentication, and WebServer integration, and [internal types](src/types.ts) describe the HTTP operations used by the signer.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Connection](../../client/connection/README.md) — ConnectionAuthentication registration and existing Peer lifecycle.
- [WebServer](../webserver/README.md) — HTTP routes and request events.
- [Credentials](../../credentials/credentials/README.md) — persistent signing-key records.

<a id="model-experience"></a>
## Model Experience

None, as the plugin authenticates HTTP callers and contributes no model input.

#### KV Cache effect

None; authentication does not modify model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The browser category is signed into the Cookie at sign-in. The model, operating system, and browser details come from request headers for display. Fields with and without versions depend on what the browser reports. A copied bearer login Cookie can authenticate its holder until expiry or revocation.
- One browser stays signed in to at most 17 authorities of one hostname: the latest sign-in and the 16 most recently issued others. The root exchange ranks by issue time, not by last use; an authority whose Cookie it expires answers 401 on the next page load until its launch URL is opened again.
- A browser whose `Cookie` header already exceeds the 16,384-byte request-header limit of Node.js receives 431 before the exchange runs, so nothing expires until the user clears that hostname's site data. Sign-ins on Hosts that expire nothing still add Cookies.
- Plain HTTP transports bearer Cookies without encryption. Listener TLS determines the Cookie's `Secure` attribute.
- The token middleware owns only the root token exchange. Other HTML or product paths keep their route owner's handling, including any token query on those paths.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
