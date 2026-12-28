# Agent Note: DeepSeek account credential source - the account service registers its sign-in for the model API and authorizes Harness API requests itself

Status: implemented

English | [中文](2026-12-25-deepseek-credential-sources.zh.md)

## Problem

A Host plugin obtained the account credential in three ways. A consumer of the model API asked `ctx.deepseekAuth.authorize()` for request headers and sent the request itself. A request to the Harness or Platform origin was sent by the account service on the caller's behalf, so the account service held one method for each feature: three for notifications and one for the chat-history export, together with their paths, business codes, and data validation. The embedded Platform page read the raw token. The sequence of reading the grant, sending the request, checking that the sign-in had not changed, and removing a rejected grant was written five times in that service. The authentication service, which every DeepSeek consumer depends on, named one provider in its code: it read `ctx.deepseekAccount`. The two speech providers watched the account service mount to refresh their readiness.

## Decision

The account service registers its sign-in with the authentication service as a credential source. `ctx.deepseekAuth.registerSource(source)` takes the `kind` of credential the source provides and `resolve(endpoint)`, which releases the credential for one endpoint. One source registers per kind, and a second throws `DUPLICATE_SOURCE`. The API-key source stays inside the service, because a key needs the reference, owner, and header names of a connection, which the registered source does not have. `deepseek-auth/sources-changed` fires after each registration and disposal, and the speech providers refresh on it. `@deepseek-ai/dsh-deepseek-auth` does not depend on the account package. `@deepseek-ai/dsh-deepseek-account` depends on it as an optional peer and registers the account source once the service is mounted; sign-in, profile, and balance work without it. This reverses the dependency that [DeepSeek request authentication](2026-11-10-deepseek-request-authentication.md) records between the two packages; that note's billing order, connections, and route rules stand.

The authentication service serves the model API, where a request can carry the API key or the sign-in and the billing order chooses. A request to the Harness API does not pass through it: only the sign-in authenticates that API, so no kind is chosen and no billing applies. The account service authorizes such a request. Host-only `ctx.deepseekAccount.authorize(domain, path, client)` returns the endpoint, the request headers, a `reject()`, and a `revoked` signal, or `undefined` while signed out. `AccountBizApiDomain` is a closed type in the account package whose one member is `harness`; the service maps a member to its configured origin, `harnessOrigin`, and a caller passes the member as a string literal, which the type checks. The account service sends no such request and reads no answer: the method, body, deadline, and response handling belong to the package that calls the API.

The two releases differ in what they check and when they are withdrawn. For the model API the source applies the inference-origin rule of the earlier note and sends the Host's client identity; its `revoked` signal aborts only at sign-out, so a second sign-in does not end model requests in flight. For a Harness request `authorize()` requires a grant the configured Platform issued, fails for a path that leaves the domain's origin, and sends the deployment headers, the client identity derived from `client`, and the token; its `revoked` signal aborts when the stored grant is removed or replaced, because these requests serve UI that must not show another account's answer.

The account service keeps sign-in, sign-out, the stored grant, profile, balance, the Platform session of the embedded page, the device identity, and the running-task reports. It sends its own requests to the Platform origin without an authorization step: no token exists at sign-in, the token is already removed at sign-out, and profile and balance read the grant in the same service. The embedded Platform page remains the one consumer that receives the raw token, since the page sends its own requests.

Notifications and the chat-history export live in their own packages, which send their own requests. Each package calls `authorize('harness', path, client)`, sends the request with the released endpoint and headers under the `revoked` signal, and parses the response with Host-only `ctx.deepseekAccount.parseApiResponse()`. That method reads the envelope `{ code, data: { biz_code, biz_data } }`, which the Platform account APIs and these two Harness features answer with, bounds the body at 64 KiB, and returns either a rejected sign-in, for HTTP 401 or code 40003, or the business code and data. It is a convenience for the APIs that use this envelope: `authorize()` does not depend on it, and the caller of an API with another response format reads the response itself. The caller calls `reject()` after a rejection and interprets its own business codes. The chat-history export requests are in `@deepseek-ai/dsh-deepseek-chat-import`. The notification requests are in `@deepseek-ai/dsh-deepseek-account-notifications`, a Host package that serves the Remote namespace `accountNotifications` to the browser.

## Alternatives considered

**Keeping the notification and export requests in the account service.** The package that owns sign-in then carries the public methods, paths, and business codes of two other features, and each of those features depends on the whole account service for its requests.

**The authentication service reading the account service by name.** The service that the model routes, the web providers, and the speech providers share then imports the account package, and a consumer that shows readiness watches the account service's key. Registration keeps that name out of the service and gives readiness one event.

**Authorizing Harness requests through the authentication service.** A destination form `{ deployment: 'harness', path }` and a request field `client` would let both packages call `ctx.deepseekAuth.authorize()` as a model API consumer does. The authentication service would then pass each request to the account source and return its answer without choosing anything, since the Harness API accepts no API key and has no billing order. Its request and source types would carry a deployment name and a UI identity that only the account source reads. The account service holds the origin, the headers, and the grant, so the caller asks it directly.

**An account method, or an exported function, that sends the request and returns the business data.** One call would have covered the request, the envelope, the rejection, and the `revoked` signal. It would own the method, body, deadline, and cancellation of requests that belong to other packages, and it would fix one response format for every domain. `authorize()` releases the authorization only; the envelope parser is a separate method that a caller uses when its API answers with that envelope.

**A package entry that exports the envelope parser.** The two packages would import a function of the account package at run time, which the dependency policy admits only as a listed exception, while both already hold the account service that authorized the request. A capability that several plugins call is a method of the injected service, and the two packages import only types.

**The envelope parser in the authentication package, or in a package of its own.** The authentication service releases headers and knows no response format. A separate package would hold one function for two origins whose protocol the account package already owns for sign-in, profile, and balance.

**An exported constant for the domain name.** A value shared between packages needs a runtime import of the account package, for a name that `AccountBizApiDomain` already checks at each call: another string does not compile.

**The domain as an origin argument or a configured name.** A caller that passes an origin could direct the token to any host. A name looked up in settings would let a deployment add a destination for the token that no code reads. The closed type lists the domains in code, and each maps to one validated origin setting.

**One `revoked` rule for both releases.** Aborting on replacement everywhere ends a turn's model request with a sign-in failure when the user signs in again while signed in; that request finishes with the token it started with. The rule applies to Harness authorizations, whose requests feed UI.

**Adding `platform` to the domains.** Sign-in, profile, and balance are the only requests to that origin, and the account service sends them itself, so no caller would ask for that domain.

**Moving profile and balance out with notifications.** Profile answers who is signed in: the code exchange returns it, and the embedded page and the remote configuration read its cached identity. Balance has one consumer, the settings page, which shows it beside the profile.

**Registering the API key through `registerSource`.** The key is read under a connection's reference and rendered in headers the request names, which `resolve(endpoint)` does not carry. Widening the source interface for a provider that lives in the same file adds parameters only the built-in source would read.

**Serving notifications from the Host entry of the browser package.** That entry only declares the polling interval the browser reads. Requests that carry the account credential stay in a Host-only package of the account group.

## Consequences

The chat importer and the notification service ask the account service for an authorization, send their requests, and parse the responses themselves; each has one function that sends, checks `revoked`, and calls `reject()`. Neither depends on the authentication service, and each imports only types from the account package. The account service holds no path, business code, or data validation of either feature, and the authentication service holds no Harness origin, deployment name, or UI identity.

Host plugins lose `DeepSeekAccount.resolveRequestCredential()`, `openChatHistoryExport()`, and the three notification methods, and the browser calls `accountNotifications` instead of `account` for notifications; the [upgrade guide](../../../../docs/upgrade-guide/v0.4.1-alpha.1/deepseek-credential-sources/guide.md) lists the replacements. Which code can obtain the credential is unchanged: every Host plugin can call either `authorize()`, neither is a Remote method, and the browser and the model cannot.

The account source registers when the authentication service reaches the account service's scope, which is after the account service's constructor returns. A consumer that shows availability refreshes on `deepseek-auth/sources-changed`; a consumer that authorizes per request reads the source at that time. `ctx.deepseekAccount.authorize()` does not depend on the registration.

The deadline of a Harness request belongs to the package that sends it: `requestTimeoutMs` of the notification service and `exportRequestTimeoutMs` of the chat importer. The account service's `requestTimeoutMs` bounds only its own requests. The chat importer fetches a loopback HTTP download link only when the Harness API itself is loopback HTTP, which the account service accepts only under `allowLoopbackHttp`.

A composition that shows account notifications mounts the notification service beside the browser package; the `web-app` bundle carries both rows. The notification service requires the account service. Without the Host row the browser package waits for the namespace and shows no card.
