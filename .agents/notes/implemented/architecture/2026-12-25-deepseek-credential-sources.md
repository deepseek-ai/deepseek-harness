# Agent Note: DeepSeek account credential source - the account service registers its sign-in with request authentication and keeps only sign-in

Status: implemented

English | [中文](2026-12-25-deepseek-credential-sources.zh.md)

## Problem

A Host plugin obtained the account credential in three ways. A consumer of the model API asked `ctx.deepseekAuth.authorize()` for request headers and sent the request itself. A request to the Harness or Platform origin was sent by the account service on the caller's behalf, so the account service held one method for each feature: three for notifications and one for the chat-history export, together with their paths, business codes, and data validation. The embedded Platform page read the raw token. The sequence of reading the grant, sending the request, checking that the sign-in had not changed, and removing a rejected grant was written five times in that service. The authentication service, which every DeepSeek consumer depends on, named one provider in its code: it read `ctx.deepseekAccount`. The two speech providers watched the account service mount to refresh their readiness.

## Decision

The account service registers its sign-in with the authentication service as a credential source. `ctx.deepseekAuth.registerSource(source)` takes the `kind` of credential the source provides, the `deployments` it serves by name with their origins, and `resolve(release)`, which releases the credential for one endpoint. One source registers per kind, and a second throws `DUPLICATE_SOURCE`. The API-key source stays inside the service, because a key needs the reference, owner, and header names of a connection, which the registered source does not have. `deepseek-auth/sources-changed` fires after each registration and disposal, and the speech providers refresh on it. `@deepseek-ai/dsh-deepseek-auth` does not depend on the account package. `@deepseek-ai/dsh-deepseek-account` depends on it as an optional peer and registers the account source once the service is mounted; sign-in, profile, and balance work without it. This reverses the dependency that [DeepSeek request authentication](2026-11-10-deepseek-request-authentication.md) records between the two packages; that note's billing order, connections, and route rules stand.

A destination can name a deployment. `{ deployment: 'harness', path }` binds the request to the origin the registered source declared for that name, and a kind without a source serving it is no candidate. `DeepSeekAuthDeployment` lives in the authentication package, which both the account package and the consumers import; the origin and the decision to release belong to the source. A request can carry `client`, the identity of the UI it is made for, which the service passes to the source. The source receives the deployment name with the endpoint, so it does not infer the kind of request from an origin.

The account source serves two destinations and refuses every other one. For the model API it applies the inference-origin rule of the earlier note and sends the Host's client identity. For the `harness` deployment it requires a grant the configured Platform issued and sends the deployment headers, the client identity derived from `client`, and the token. A Harness credential's `revoked` signal aborts when the stored grant is removed or replaced, because its requests serve UI that must not show another account's answer. A model API credential's signal aborts only at sign-out, so a second sign-in does not end model requests in flight.

The account service keeps sign-in, sign-out, the stored grant, profile, balance, the Platform session of the embedded page, the device identity, and the running-task reports. Its own requests to the Platform origin do not pass through the authentication service: no token exists at sign-in, the token is already removed at sign-out, and for profile and balance the service is itself the source. The Platform origin is not a named deployment, because no package outside the account package sends a request there. The embedded Platform page remains the one consumer that receives the raw token, since the page sends its own requests.

Notifications and the chat-history export live in their own packages, which send their own requests. Each package asks `authorize()` with `accepts: ['account']` and the deployment name, sends the request with the released endpoint and headers under the `revoked` signal, and parses the response with `parseAccountApiResponse`, which the account package exports from its `api-response` entry. That function reads the envelope shared by the Harness and Platform APIs, `{ code, data: { biz_code, biz_data } }`, bounds the body at 64 KiB, and returns either a rejected sign-in, for HTTP 401 or code 40003, or the business code and data. The consumer calls `reject()` after a rejection and interprets its own business codes. The chat-history export requests are in `@deepseek-ai/dsh-deepseek-chat-import`. The notification requests are in `@deepseek-ai/dsh-deepseek-account-notifications`, a Host package that serves the Remote namespace `accountNotifications` to the browser.

## Alternatives considered

**Keeping the notification and export requests in the account service.** The package that owns sign-in then carries the public methods, paths, and business codes of two other features, and each of those features depends on the whole account service for its requests.

**The authentication service reading the account service by name.** The service that the model routes, the web providers, and the speech providers share then imports the account package, and a consumer that shows readiness watches the account service's key. Registration keeps that name out of the service and gives readiness one event.

**An exported function that sends the request and reads the answer.** One call would have covered the request, the envelope, the rejection, and the `revoked` signal, and the consumers would not repeat those lines. The function would own the method, body, deadline, and cancellation of requests that belong to other packages, and its name would describe a parser while it performed a request. The export only parses; each consumer has one private function that sends.

**The envelope parser in the authentication package, or in a package of its own.** The authentication service releases headers and knows no response format. A separate package would hold one function for two origins whose protocol the account package already owns for sign-in, profile, and balance.

**One `revoked` rule for every destination.** Aborting on replacement everywhere ends a turn's model request with a sign-in failure when the user signs in again while signed in; that request finishes with the token it started with. The rule applies to the Harness deployment, whose requests feed UI.

**Choosing the Harness credential by the endpoint's origin.** A development double can serve the model API and the Harness API on one origin, where the origin does not tell which headers and which `revoked` rule apply. The source is told the deployment name, and an absolute destination under the Harness origin is checked by the model API rule.

**Adding `platform` to the deployment names.** Sign-in, profile, and balance are the only requests to that origin, and the account service sends them itself, so no consumer would ask for that name.

**Moving profile and balance out with notifications.** Profile answers who is signed in: the code exchange returns it, and the embedded page and the remote configuration read its cached identity. Balance has one consumer, the settings page, which shows it beside the profile.

**Registering the API key through `registerSource`.** The key is read under a connection's reference and rendered in headers the request names, which `resolve(release)` does not carry. Widening the source interface for a provider that lives in the same file adds parameters only the built-in source would read.

**Serving notifications from the Host entry of the browser package.** That entry only declares the polling interval the browser reads. Requests that carry the account credential stay in a Host-only package of the account group.

## Consequences

The chat importer and the notification service authorize by deployment name, send their requests, and parse the responses themselves; each has one function that sends, checks `revoked`, and calls `reject()`. The account service holds no path, business code, or data validation of either feature.

Host plugins lose `DeepSeekAccount.resolveRequestCredential()`, `openChatHistoryExport()`, and the three notification methods, and the browser calls `accountNotifications` instead of `account` for notifications; the [upgrade guide](../../../../docs/upgrade-guide/v0.4.0-alpha.2/deepseek-credential-sources/guide.md) lists the replacements. Which code can obtain the credential is unchanged: every Host plugin can call `authorize()`, and the browser and the model cannot.

The account source registers when the authentication service reaches the account service's scope, which is after the account service's constructor returns. A consumer that shows availability refreshes on `deepseek-auth/sources-changed`; a consumer that authorizes per request reads the source at that time.

The deadline of a Harness request belongs to the package that sends it: `requestTimeoutMs` of the notification service and `exportRequestTimeoutMs` of the chat importer. The account service's `requestTimeoutMs` bounds only its own requests. The chat importer fetches a loopback HTTP download link only when the Harness API itself is loopback HTTP, which the account service accepts only under `allowLoopbackHttp`.

A composition that shows account notifications mounts the notification service beside the browser package; the `web-app` bundle carries both rows. Without the Host row the browser package waits for the namespace and shows no card.
