# IM automation

English | [中文](im.zh.md)

IM stores every message accepted by an admission rule and dispatches it on the `im/message` waterfall. Mounted plugins may handle a message first: [`session-commands`](../../packages/experimental/im-session-commands/README.md) answers slash commands before any other listener. An addressed message that no plugin handles goes to the dispatcher session of its admission rule (`dispatch`), and is ignored when the rule has none. Plugins provide every admission rule at run time through `ctx.im.sources.provide`; [`im-connector`](../../packages/experimental/im-connector/README.md) uses it for the bots it creates at run time. The host manages session records, message storage, outbound publication with durable receipts, and per-turn activity for output renderers. See the [service README](../../packages/experimental/im/README.md) for host configuration and the [profile README](../../packages/experimental/im-bundle/README.md) for deployment.

## References and results

The public [contracts](../../packages/experimental/im/src/api.ts) define platform identities across intake, history reads, session deliveries, and outbound publications. The [session host](../../packages/experimental/im/src/sessions.ts) manages hosted sessions and durable delivery intents, the [message store](../../packages/experimental/im/src/store.ts) assigns per-chat sequence numbers for history lookups, and the [sender](../../packages/experimental/im/src/send.ts) re-verifies active source admission and records publication receipts.

| Type | Meaning |
|---|---|
| `ImSourceId` | Id of an admission rule provided through `ImSources`; stored on the chat and message as `source` |
| `ImChatKey` | Global chat identity, `${bot}\|${chat.id}` |
| `ImMessageKey` | Global message identity, `${bot}\|${message.id}` |
| `ImChat` | An admitted chat: its key, the bot that serves it, the adapter's `ChatRef`, optional `parent` and `rootMessage` keys for child thread chats, and the rule that admitted it |
| `ImMessage` | A stored message: key, per-chat `seq` assigned at store time, chat, sender with `self` flag, content, plain text, quote, mentions, `addressed`, optional parsed `command`, timestamp, `via` (`platform` or `self`), optional `aliases` (platform-local alternate message ids for alias lookup), and adapter referrer |
| `ImCommand` | A slash command parsed from a message after stripping leading self-mentions: command name and raw input |
| `ImOutcome` | Waterfall result: `handled` by a named plugin (with optional target session ids), or `ignored` (with optional reason) |
| `ImMessageEvent` | Waterfall argument: the stored message, its source configuration, the bot, plus chat-bound `reply`, `send`, and idempotent `deliver` helpers |
| `ImButtonEvent` | A button click in an admitted chat: button id, data, chat, user, bot, the stored message carrying the button, the session that published it, and the raw interaction |
| `ImReactionEvent` | A reaction added to or removed from a stored message in an admitted chat: action, platform emoji identity, chat, user, bot, the stored message, the session that published it when known, timestamp, and optional platform event id |
| `ImResolveChatRequest` | Input of `ctx.im.resolveChat` and the `im/resolve-chat` waterfall: the session record, access kind (`read`, `write`, or `output`), caller purpose, optional requested chat id, and optional turn trigger message |
| `ImComposition` | Agent configuration for a hosted session: agent preset, working directory, provider, model, and optional tool restriction |
| `ImSessionSpec` | Session request from an owner plugin: stable key, owner name, composition, optional default `chat`, output renderer, optional parent session, `ephemeral` flag, and owner metadata |
| `ImSessionRecord` | Stored session record: its spec plus the derived session id, generation counter, and timestamps |
| `ImDelivery` | Durable delivery intent: idempotency id, delivery mode, content or stored messages to format, trigger message, optional media download flag, and optional header |
| `ImDeliveryMode` | Delivery mode: `steer` joins a running turn or starts one, `followup` queues a turn, `inject` adds context without waking an idle agent |
| `ImSessions` | Hosted session manager: `ensure`, `get`, `list`, `forChat`, `deliver`, `deliveredTo`, `reset`, `setChat`, `agent`, `of`, `stop`, and `trigger` |
| `ImResetOptions` | Session reset options: durable receipt `operationId` and optimistic `expectedGeneration` guard |
| `ImSendOptions` | Outbound publication options: receipt `operationId`, quoted message key stored in the target chat or the parent chat's root message for a thread chat (`ImError('access')` otherwise), explicit adapter `referrer`, optional `fitLimit`, and `session` for attribution only |
| `ImSendResult` | Publication outcome (`confirmed`, `failed`, `uncertain`, or `partial`), with the platform handle, render report, stored own message, dropped flag, and error message |
| `ImSendMarkdownContext` | Pre-parse waterfall context for `im/send-markdown`: target chat, original and mutable raw Markdown text, and send options |
| `ImPublishContext` | Unified element-tree waterfall context for `im/publish` covering single sends and every stream frame (`update` and `close`), with standard `<markdown>`-free Satori content, directives, and optional stream metadata |
| `ImMarkdownApi` | Unified Markdown parser on `ctx.im.markdown`: `parse` (with `append` settled-prefix and streaming unclosed-fence detection) and defensive `expand` |
| `ImHistory` | Per-chat history queries by `seq`: `after`, `before`, `get`, and `latest` |
| `ImFormatOptions` | Message formatting options: `xml` or `line` style, media attachment flag, optional header, and abort signal |
| `ImApi` | Service interface on `ctx.im`: `sources`, `sessions`, `history`, `outputs`, `markdown`, `resolveChat`, `threadChat`, `send`, `sendMarkdown`, `stream`, `readMessage`, `members`, `format`, `bot`, `chat`, and `status` |
| `ImSources` | Admission rules on `ctx.im.sources`: `provide` adds a rule until its disposer runs, `check` validates one without adding it, and `get` and `list` read the provided rules |
| `ImStatus` | Diagnostic snapshot: mounted bots, provided sources, hosted sessions, pending deliveries, pending messages, and recent outcomes |
| `ImSegment` | One segment of a turn: accumulated assistant text, accumulated reasoning, or a tool call with bounded argument and result previews and status |
| `ImActivity` | Turn activity snapshot of a hosted session: session record, turn number, status, segments, trigger message, error message, and timestamps |
| `ImActivityChange` | Activity event kind: `start`, `delta`, `tool`, or `end` |
| `ImOutputRenderer` | Turn output renderer registered under an id, with `begin(activity, io)` called at turn start |
| `ImOutputIO` | Per-turn publication interface passed to a renderer: the target chat resolved through `im/resolve-chat`, and session-attributed `stream` and `send` |
| `ImTurnOutput` | Per-turn renderer handle: `update` during the turn and `end` when the turn settles |

A `confirmed` result has a durable platform receipt. `failed` means the platform rejected the request before publishing anything. `partial` means only some parts of a multi-part message were published. A transport error, timeout, or cancellation after dispatch, or a stored operation with no recorded outcome, returns `uncertain`; callers must inspect the chat before sending the same content again. Replaying an `operationId` returns the recorded receipt without resending, while reusing an `operationId` with different content throws a `conflict` error. The service never resends an uncertain operation automatically.

## Publication resources

Published content names its media by URL, and prepare resolves every source through `ctx.http`: `data:`/`base64:` decode inline, `satori:` routes to the core's own internal handler, and `file:` or `http(s)` become a read of this host or a request from it. That service applies neither a scheme nor an address policy, so a publication may reference anything this process can reach. `im_send_file` publishes the file at the path the session names as an absolute `file:` URL — `cwd` only anchors a relative path and `~` expands — and inlines the bytes only when the working directory lives in another execution world (an SSH workspace), bounded by `send.maxMediaBytes`.

Received media follows a narrower rule, because the chat member writes the message and the session only reads it: `ImMediaStore` refuses a source before any I/O unless `media.source` accepts it. A `file:` element, and an `http(s)` element whose host is or resolves to a loopback, private, link-local or multicast address, reach the model as a skipped item instead of a download; inline `data:`/`base64:` sources always pass, and a `satori:` resource passes only under the route of the bot that received the message, because the adapter downloads it with that application's credentials. The fetch that follows asks the transport for no redirect (a 3xx is skipped, not followed), a host the resolver cannot answer for within `media.timeoutMs` is refused, and the whole download, body included, ends at that deadline. The address rule classifies what one lookup returns and does not pin the connection to it: the fetch resolves the name again, so a name whose answer changes in between (DNS rebinding) is outside what the rule covers.

Reads are governed by the deployment rather than by IM: the filesystem sandbox fences the five mutations and permits every read in every mode, and the shell profiles bind the whole filesystem read-only. A hosted session's own tools therefore reach the same files, so the publication path adds no authority the agent did not already have — what it adds is a way to put those bytes into a chat.

## Session attribution and durable state

`MessageSourceMap.im` records `kind: 'im'` and `form: 'relay'`, so readers can tell external chat input apart from owner input (`kind: 'user'`). It grants no authority. Each hosted delivery has a stable id from which the session host derives the inserted message id.

IM packages persist state in five storage domains alongside the Session logs:
- `im_messages` ([`state.ts`](../../packages/experimental/im/src/state.ts)): deduplicated platform event digests, stored messages with their dispatch state and outcome, and per-chat metadata and sequence counters.
- `im_sessions` ([`sessions.ts`](../../packages/experimental/im/src/sessions.ts)): hosted session records (owner, composition, default `chat`, output renderer, generation), pending delivery intents, and idempotent reset receipts.
- `im_receipts` ([`send.ts`](../../packages/experimental/im/src/send.ts)): outbound publication receipts keyed by `operationId`.
- `im_session_commands` ([`commands.ts`](../../packages/experimental/im-session-commands/src/commands.ts)): handled slash-command reply and target-session receipts keyed by message key.
- `im_telegram` ([`im-telegram-store`](../../packages/experimental/im-telegram-store/README.md)): per-account Telegram MTProto update cursors, peer cache, and long-callback records behind the `telegram-store` service (authorization keys live in `ctx.credentials` under scope `im-telegram-store`).

Before marking a delivery intent admitted, the session host checks the target session's log for an existing inbox insertion with the derived message id, preventing duplicate insertions across restarts. Event deduplication records, reset receipts, and command receipts expire after their configured `retentionMs`.

## Cordis API

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxim--imservice"></a>

### `ctx.im` — `ImService`

Single-process IM host; module wiring only — behaviour lives in the per-concern modules.

```ts cordis-catalog
/**
 * Admission rule by id, among the rules plugins provide.
 * @param id - the id of the source.
 * @returns the source, or undefined when no source carries that id.
 */
source(id: string): ImSourceConfig | undefined

/**
 * Publish content into one admitted chat, recording a durable receipt when `operationId` is provided.
 * @param chat - the target chat key.
 * @param content - the message content, expanded to zero `<markdown>` nodes before `im/publish`.
 * @param options - quote, operation id, `fitLimit` and delivery overrides.
 * @returns the published handle and the render report of every part.
 */
send(chat: ImChatKey, content: Fragment, options?: ImSendOptions): Promise<ImSendResult>

/**
 * Publish GFM markdown into one admitted chat through the `im/send-markdown` pre-parse waterfall, markdown parsing,
 * and the `im/publish` element-tree waterfall.
 * @param chat - the target chat key.
 * @param text - the GFM markdown text.
 * @param options - quote, operation id, `fitLimit` and delivery overrides.
 * @returns the durable outcome, published handle, render report, and stored own message.
 */
sendMarkdown(chat: ImChatKey, text: string, options?: ImSendOptions): Promise<ImSendResult>

/**
 * Open a streaming publication into one admitted chat.
 * @param chat - the target chat key.
 * @param options - quote, `fitLimit` and the stream strategy options.
 * @returns the message stream the caller drives with updates.
 */
stream(chat: ImChatKey, options?: ImSendOptions & StreamOptions): Promise<ImMessageStream>

/**
 * Format stored messages as model-facing user-message content.
 * @param messages - the messages to format, in chat order.
 * @param options - style, media admission and header options.
 * @returns the text (and admitted images) the model receives.
 */
format(messages: readonly ImMessage[], options?: ImFormatOptions): Promise<UserMessage['content']>

/**
 * The mounted bot that serves one chat.
 * @param chat - the chat key, whose bot segment names the bot.
 * @returns the bot serving that chat.
 */
bot(chat: ImChatKey): Bot

/**
 * The retained record of one admitted chat.
 * @param key - the chat key.
 * @returns the chat record, or undefined when the chat was never admitted.
 */
chat(key: ImChatKey): ImChat | undefined

/**
 * Derive and persist a child thread chat anchored on `rootMessage` inside `parent`, when the owning bot supports
 * threads for `parent`.
 * @param parent - admitted non-thread parent chat key.
 * @param rootMessage - full `ImMessageKey` or bare platform message id anchoring the thread.
 * @returns the persisted child thread `ImChat`, or `undefined` when threads are unsupported for `parent`.
 */
async threadChat(parent: ImChatKey, rootMessage: ImMessageKey | string): Promise<ImChat | undefined>

/**
 * Resolve and authorize the target chat for a session's tool call or turn output via the `im/resolve-chat`
 * waterfall, followed by active source admission and write-permission enforcement.
 * @param request - session, access kind/purpose, optional requested chat id, and optional trigger message.
 * @returns the authorized `ImChat`.
 */
async resolveChat(request: ImResolveChatRequest): Promise<ImChat>

/**
 * One message of one chat: the stored message when this deployment received it, and a platform read otherwise, so a
 * reference to a message that never reached this deployment still resolves. A platform read is admitted and stored
 * like any other message, which gives it a sequence number and keeps later reads of it local.
 * @param chat - chat to read in; its bot serves the platform request.
 * @param id - platform message id.
 * @param signal - optional cancellation signal from the caller.
 * @returns the message as the store holds it, with a merged forward's entries filled in when the platform has them.
 */
async readMessage(chat: ImChatKey, id: string, signal?: AbortSignal): Promise<ImMessage>

/**
 * One page of the people a chat lists as its members: the id a mention addresses and the name to show.
 * @param chat - chat whose members are listed; its bot answers the platform request.
 * @param cursor - `page_token` of the previous page.
 * @param limit - page-size hint; the platform bounds it.
 * @param signal - optional cancellation signal from the caller.
 * @returns the page the adapter read.
 */
async members(chat: ImChatKey, cursor?: string, limit?: number, signal?: AbortSignal): Promise<MembersPage>

/**
 * A snapshot of the deployment: bots, sources, sessions, pending work and recent messages.
 * @returns the current status.
 */
status(): ImStatus
```

Types: [UserMessage](session.md)

Source: [`packages/experimental/im/src/index.ts`](../../packages/experimental/im/src/index.ts)

<a id="ctximconnector--imconnector"></a>

### `ctx.imConnector` — `ImConnector`

Run-time IM bots.

```ts cordis-catalog
/**
 * Register one platform until the returned function withdraws it. Its enabled bots start in the caller's context;
 * withdrawing the registration stops them.
 * @param platform - the platform; its id is unique among active registrations.
 * @returns the function that withdraws the registration and resolves once its bots stopped.
 * @throws ImConnectorError `conflict` when a registration with the same id is active.
 */
registerPlatform<O>(platform: ImConnectorPlatform<O>): () => Promise<void>

/**
 * Follow changes of the platforms, the stored bots and their run states.
 * @param listener - runs after each change; it reads the new state itself and must not throw.
 * @returns the function that stops following.
 */
observe(listener: () => void): () => void

/**
 * Ids of the active platform registrations.
 * @returns the platform ids, in registration order.
 */
platforms(): string[]

/**
 * Every stored bot.
 * @returns the bots, in creation order.
 */
list(): ImBot[]

/**
 * One stored bot.
 * @param id - the bot id.
 * @returns the bot, or undefined when none carries that id.
 */
get(id: ImBotId): ImBot | undefined

/**
 * Run state of one bot.
 * @param id - the bot id.
 * @returns its state; a running bot reports the current Satori status of its adapter and its own user's avatar.
 *   A starting bot whose adapter waited for services runs once its adapter has created its Satori bot, and reports
 *   a later failure of that adapter as `failed` without notifying observers.
 * @throws ImConnectorError `not-found` for an unknown bot.
 */
state(id: ImBotId): ImBotState

/**
 * Create and store one bot, and start it when it is enabled and its platform is registered.
 * @param input - the bot's fields and secret.
 * @returns the stored bot.
 * @throws ImConnectorError `unavailable` when the platform is not registered, `configuration` for an empty label,
 *   application id or secret, options the platform refuses or access the IM host refuses as an admission rule,
 *   `conflict` when a bot of the same Satori id exists. Nothing is stored when it throws.
 */
create(input: ImBotInput): Promise<ImBot>

/**
 * Create a platform application through the platform's provisioning conversation with the human, then store and
 * start a bot for it as {@link ImConnector.create} does. Other operations are not held back while the human answers.
 * @param request - the bot's fields, the surface that talks to the human, and the cancellation signal.
 * @returns the stored bot.
 * @throws ImConnectorError `unavailable` when the platform is not registered, is withdrawn during the run or
 *   provisions no applications, `configuration` for an empty label, options the platform refuses or an owner to
 *   admit that the platform did not report, and every
 *   error of {@link ImConnector.create}; the platform's own failure, a declined prompt or the aborted signal's
 *   reason otherwise.
 */
async provision(request: ImProvisionRequest): Promise<ImBot>

/**
 * Avatar of one platform user as a bot's application sees them.
 * @param id - the bot id.
 * @param userId - the user's platform id.
 * @returns the platform's image URL, or undefined when the platform is not registered or offers none.
 * @throws ImConnectorError `not-found` for an unknown bot.
 */
userAvatar(id: ImBotId, userId: string): string | undefined

/**
 * Inspect whether one bot's platform application is set up to run it.
 * @param id - the bot id.
 * @param signal - aborts the inspection.
 * @returns the platform's report, or `unknown` when the platform does not inspect applications.
 * @throws ImConnectorError `not-found` for an unknown bot, `unavailable` when its platform is not registered,
 *   `configuration` when its options are refused or its secret is missing.
 */
async check(id: ImBotId, signal?: AbortSignal): Promise<ImBotReadiness>

/**
 * Replace fields of one stored bot. New options restart its adapter; a new label or access does not.
 * @param id - the bot id.
 * @param patch - the fields to replace.
 * @returns the stored bot.
 * @throws ImConnectorError `not-found` for an unknown bot, `configuration` for an empty label, options its
 *   registered platform refuses or access the IM host refuses; nothing is stored when it throws.
 */
update(id: ImBotId, patch: ImBotPatch): Promise<ImBot>

/**
 * Replace the secret of one bot and restart its adapter.
 * @param id - the bot id.
 * @param secret - the new application secret.
 * @throws ImConnectorError `not-found` for an unknown bot, `configuration` for an empty secret.
 */
setSecret(id: ImBotId, secret: string): Promise<void>

/**
 * Stop and delete one bot, its admission rule and its secret. The platform application is left as it is.
 * @param id - the bot id.
 * @throws ImConnectorError `not-found` for an unknown bot.
 */
remove(id: ImBotId): Promise<void>
```

Source: [`packages/experimental/im-connector/src/index.ts`](../../packages/experimental/im-connector/src/index.ts)

<a id="ctximconnectorcontroller--imconnectorcontroller"></a>

### `ctx.imConnectorController` — `ImConnectorController`

Serves the IM bots page from `ctx.imConnector`.

```ts cordis-catalog
/**
 * Follow the registered platforms and every stored bot with its run state.
 * @param signal - the page's observation lifetime; withdrawing the Remote also ends the stream.
 * @returns the current snapshot, then a new one after each change, coalescing changes that arrive before the next read.
 */
@Remote({ mode: 'stream' }) async* watch(signal: AbortSignal): AsyncIterable<ImConnectorSnapshot>

/**
 * Store a bot from credentials the user already has, and start it when it is enabled.
 * @param request - the bot's fields and secret.
 * @param signal - request cancellation before the bot is stored.
 * @returns the stored bot.
 * @throws `imConnector/configuration` for an empty field, a relative dispatcher directory or refused options,
 *   `imConnector/conflict` for a second bot of the same application, `imConnector/unavailable` for an unregistered
 *   platform.
 */
@Remote async create(request: ImBotCreateRequest, signal: AbortSignal): Promise<ImBotView>

/**
 * Replace fields of one bot. New options restart its adapter; a new label, `enabled` or access does not restart it.
 * @param id - the bot id.
 * @param patch - the fields to replace.
 * @param signal - request cancellation before the update starts.
 * @returns the stored bot.
 * @throws `imConnector/not-found` for an unknown bot, `imConnector/configuration` for an empty label, a relative
 *   dispatcher directory or refused options.
 */
@Remote async update(id: ImBotId, patch: ImBotUpdateRequest, signal: AbortSignal): Promise<ImBotView>

/**
 * Replace the secret of one bot and restart its adapter.
 * @param id - the bot id.
 * @param secret - the new application secret.
 * @param signal - request cancellation before the secret is written.
 * @throws `imConnector/not-found` for an unknown bot, `imConnector/configuration` for an empty secret.
 */
@Remote async setSecret(id: ImBotId, secret: string, signal: AbortSignal): Promise<void>

/**
 * Stop and delete one bot with its admission rule and secret; the platform application is left as it is.
 * @param id - the bot id.
 * @param signal - request cancellation before the removal starts.
 * @throws `imConnector/not-found` for an unknown bot.
 */
@Remote async removeBot(id: ImBotId, signal: AbortSignal): Promise<void>

/**
 * Ask the platform whether one bot's application is set up to run it.
 * @param id - the bot id.
 * @param signal - aborts the inspection.
 * @returns `ready`, `incomplete` with the platform's issues, or `unknown` with the reason.
 * @throws `imConnector/not-found` for an unknown bot, `imConnector/unavailable` for an unregistered platform,
 *   `imConnector/configuration` for refused options or a missing secret.
 */
@Remote async check(id: ImBotId, signal: AbortSignal): Promise<ImBotReadinessView>

/**
 * Create a platform application through the platform's QR code or link, then store and start a bot for it.
 * Yields each notice the platform sends, where a later notice replaces an earlier one, then the stored bot.
 * A question the platform asks is refused, which ends the run with `imConnector/provision-failed` (reason `prompt`).
 * @param request - the bot's fields and whether the scanning user is admitted.
 * @param signal - ends the run; cancelling or leaving the stream aborts it before the bot is stored.
 * @returns notices, then one `created` frame.
 * @throws `imConnector/unavailable` for an unregistered platform or one that cannot create applications,
 *   `imConnector/configuration` for an empty label, a relative dispatcher directory or refused options,
 *   `imConnector/conflict` for an application that already has a bot, `imConnector/provision-failed` when the
 *   platform ends the run without an application.
 */
@Remote({ mode: 'stream' }) async* provision(request: ImProvisionStart, signal: AbortSignal): AsyncIterable<ImProvisionFrame>
```

Source: [`packages/experimental/client-ui-im-connector/src/index.ts`](../../packages/experimental/client-ui-im-connector/src/index.ts)

<a id="im-events"></a>

### `im/*` events

<a id="imactivity--emit"></a>

#### `im/activity` — emit

A hosted session's turn activity changed; output renderers subscribe to redraw their message.

```ts cordis-catalog
/**
 * A hosted session's turn activity changed; output renderers subscribe to redraw their message.
 * @param activity - the whole activity of the turn, with every segment so far.
 * @param change - which part changed: start, a segment delta, a tool update, or the end.
 * @mode emit
 */
'im/activity'(activity: ImActivity, change: ImActivityChange): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imbutton--emit"></a>

#### `im/button` — emit

A button of a published message was clicked, with the chat, sender and producing session.

```ts cordis-catalog
/**
 * A button of a published message was clicked, with the chat, sender and producing session.
 * @param event - the click, its message and the raw platform interaction.
 * @mode emit
 */
'im/button'(event: ImButtonEvent): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imcheck--emit"></a>

#### `im/check` — emit

A checkbox of a published message was toggled, with the chat, sender, new state and producing session.

```ts cordis-catalog
/**
 * A checkbox of a published message was toggled, with the chat, sender, new state and producing session.
 * @param event - the toggle, its message and the raw platform interaction.
 * @mode emit
 */
'im/check'(event: ImCheckEvent): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="immessage--waterfall"></a>

#### `im/message` — waterfall

An admitted inbound message; listeners call `next()` to pass it on and the default outcome ignores it.

```ts cordis-catalog
/**
 * An admitted inbound message; listeners call `next()` to pass it on and the default outcome ignores it.
 * @param event - the admitted message with its chat, source and renderer state.
 * @param next - the rest of the waterfall; call it to let the next listener decide the outcome.
 * @mode waterfall
 */
'im/message'(event: ImMessageEvent, next: () => Promise<ImOutcome>): Promise<ImOutcome>
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="impublish--waterfall"></a>

#### `im/publish` — waterfall

Unified outbound element-tree around-waterfall for `ctx.im.send`, `ctx.im.sendMarkdown`, and `ctx.im.stream` (`update` and `close`): listeners see a normalized `<message>` with zero `<markdown>` nodes, may mutate `context.content` or `context.directives`, may intercept/drop without calling `next()`, or inspect the real publication result after `await next()`.

```ts cordis-catalog
/**
 * Unified outbound element-tree around-waterfall for `ctx.im.send`, `ctx.im.sendMarkdown`, and `ctx.im.stream`
 * (`update` and `close`): listeners see a normalized `<message>` with zero `<markdown>` nodes, may mutate
 * `context.content` or `context.directives`, may intercept/drop without calling `next()`, or inspect the real
 * publication result after `await next()`.
 * @param context - target chat, chat metadata, options, normalized content, directives, finality, and stream handle.
 * @param next - publishes (or queues, for intermediate stream frames) the content to the platform.
 * @mode waterfall
 */
'im/publish'( context: ImPublishContext, next: () => Promise<ImPublishResult>, ): Promise<ImPublishResult>
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imreaction--emit"></a>

#### `im/reaction` — emit

A reaction was added to or removed from a stored message in an admitted chat.

```ts cordis-catalog
/**
 * A reaction was added to or removed from a stored message in an admitted chat.
 * @param event - the reaction, its target message, actor, and producing session when known.
 * @mode emit
 */
'im/reaction'(event: ImReactionEvent): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imresolve-chat--waterfall"></a>

#### `im/resolve-chat` — waterfall

Resolve the target chat of a session's tool call or output turn: listeners may relax, tighten, deny (throwing `ImError('access')`), or redirect the target chat, or call `next()` to fall back to the default boundary.

```ts cordis-catalog
/**
 * Resolve the target chat of a session's tool call or output turn: listeners may relax, tighten, deny (throwing
 * `ImError('access')`), or redirect the target chat, or call `next()` to fall back to the default boundary.
 * @param request - the session, access kind, purpose, optional requested chat and turn trigger.
 * @param next - the rest of the waterfall.
 * @mode waterfall
 */
'im/resolve-chat'(request: ImResolveChatRequest, next: () => Promise<ImChat>): Promise<ImChat>
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imselect--emit"></a>

#### `im/select` — emit

A `<select>` of a published message was used, with the chat, sender, picked values and producing session.

```ts cordis-catalog
/**
 * A `<select>` of a published message was used, with the chat, sender, picked values and producing session.
 * @param event - the pick, its message and the raw platform interaction.
 * @mode emit
 */
'im/select'(event: ImSelectEvent): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imsend-markdown--waterfall"></a>

#### `im/send-markdown` — waterfall

Pre-parse markdown publication around-waterfall (`ctx.im.sendMarkdown`): listeners may inspect or rewrite `context.text` before markdown parsing, intercept/drop by returning an `ImSendResult` without calling `next()`, or observe the settled `ImSendResult` after `await next()`. Not run for replayed `operationId`s.

```ts cordis-catalog
/**
 * Pre-parse markdown publication around-waterfall (`ctx.im.sendMarkdown`): listeners may inspect or rewrite
 * `context.text` before markdown parsing, intercept/drop by returning an `ImSendResult` without calling `next()`,
 * or observe the settled `ImSendResult` after `await next()`. Not run for replayed `operationId`s.
 * @param context - target chat, chat metadata, original and mutable markdown text, and caller options.
 * @param next - parses `context.text` and dispatches the resulting element tree through `im/publish`.
 * @mode waterfall
 */
'im/send-markdown'( context: ImSendMarkdownContext, next: () => Promise<ImSendResult>, ): Promise<ImSendResult>
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imsessioncreated--emit"></a>

#### `im/session/created` — emit

A hosted session record was created, including the new record a reset creates.

```ts cordis-catalog
/**
 * A hosted session record was created, including the new record a reset creates.
 * @param record - the created record with its session id and generation.
 * @mode emit
 */
'im/session/created'(record: ImSessionRecord): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imsessionreset--emit"></a>

#### `im/session/reset` — emit

A hosted session was reset: its generation advanced and a fresh session id was issued.

```ts cordis-catalog
/**
 * A hosted session was reset: its generation advanced and a fresh session id was issued.
 * @param record - the record that was just replaced; the new record arrives through `im/session/created`.
 * @param reason - why the reset happened, as the caller reported it.
 * @mode emit
 */
'im/session/reset'(record: ImSessionRecord, reason: string): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)

<a id="imstored--emit"></a>

#### `im/stored` — emit

A message was stored: an admitted inbound message or an own outbound publication.

```ts cordis-catalog
/**
 * A message was stored: an admitted inbound message or an own outbound publication.
 * @param message - the stored record with its per-chat sequence number.
 * @mode emit
 */
'im/stored'(message: ImMessage): void
```

Source: [`packages/experimental/im/src/api.ts`](../../packages/experimental/im/src/api.ts)
<!-- END GENERATED cordis-surface -->
