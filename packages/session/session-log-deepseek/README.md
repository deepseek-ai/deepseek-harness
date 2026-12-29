---
description: "Incremental canonical session-log upload for deployments enabling official DeepSeek request metadata."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-log-deepseek

English | [中文](README.zh.md)

## Summary

Incremental canonical session-log upload for official DeepSeek LLM API requests. This function plugin injects `ctx.sessions` and `ctx.deepseekLlmApiExtensions`, then owns the `dsh_session_log` request field, the subagent request headers, and the durable `session-log-deepseek/delivery-accepted` event from which it derives the acceptance watermark. Set `enabled: false` when the official API must not receive a Session-log suffix; removing the plugin also stops the subagent headers.

## Table of Contents

- [Configuration](#configuration)
- [Request field](#request-field)
- [Upload exclusions](#upload-exclusions)
- [Acceptance and retry](#acceptance-and-retry)
- [Subagent headers](#subagent-headers)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="configuration"></a>
## Configuration

| Key | Default | Meaning |
|---|---:|---|
| `enabled` | `true` | Send `dsh_session_log` to eligible model endpoints. Changes apply to the next request; `false` stops Session-log upload. |
| `maxBytes` | 8 MiB | Largest serialized `dsh_session_log` field, in UTF-8 bytes, that one request carries. |

Shipped profiles mount the plugin, so the default configuration registers the request field and appends the acceptance watermark; `enabled: false` stops the contribution. The Web switch can override bundle defaults through the active profile; home patches and command-line overlays retain precedence and reject conflicting form writes.

The Web **Settings → General → Data management → Upload session log when using the official model API** switch persists `enabled` through the Host configuration. In-flight requests keep their prepared payload. Re-enabling resumes the unaccepted suffix, including events recorded while disabled. OpenTelemetry feedback uploads have a separate setting.

By default, only `deepseek.com` and its subdomains qualify. To allow additional model hosts, set `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS` in the launching process environment, for example `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS='gateway.example;models.example' dsh web`. Each semicolon-separated entry matches one exact hostname on any port. Use bare DNS names, IPv4 addresses, or bracketed IPv6 addresses. The plugin ignores surrounding whitespace and empty entries, normalizes names as URL hostnames, and rejects an invalid list at startup. A non-empty list produces one startup warning naming the allowed hosts. The upload switch and request exclusions still apply. Unset the variable and restart DSH to restore the default.

<a id="request-field"></a>
## Request field

For a request with a live `sessionId` and an [eligible model endpoint](#configuration), the plugin folds the greatest accepted watermark for that exact Session format generation, snapshots `Session.events`, and sends the longest contiguous run after the watermark that fits `maxBytes`. A process-local fold scans each event once and consumes later appends incrementally; restart and HMR rebuild it from the durable log. The version-1 field contains `sessionFormatVersion`, a raw session header (`seedLength` is present only for a seeded Session), numeric `afterSeq` and `throughSeq`, and every complete canonical event translated to raw-number envelope fields. Forked sessions ignore inherited parent watermarks because both the recorded Session id and format generation must match the request source. Surface events require `surfaceOp`, with numeric `startSeq` and `endSeq` for replacements; only system, user, and tool events may carry `sourceEventSeqs`. Assistant provider metadata stays in the embedded stream, and log-only events carry neither metadata field.

Every field also carries an `environment` block with host facts (`appVersion`, `osName`, `appArch`; plus `osVersion`, `osVersionFull`, `osBuild`, and `osArch` when the host reports them) and, when available, the executed shell's implementation and version (`shellImpl`, `shellVersion`) plus the Session's resolved sandbox facts (`sandboxMode`, `sandboxRunner`, `sandboxEnforcement`). The shared OTel service supplies these optional execution facts; the first eligible request may omit facts whose background probes have not settled. Optional members are omitted when unavailable; their sources, limits, and example values are defined by the [wire-extension reference](../../../docs/deepseek-llm-api-wire-extensions.md).

`maxBytes` bounds the complete serialized field in UTF-8 bytes, including the header and numeric envelope fields. A backlog above the limit drains across consecutive accepted requests, each continuing after the previous `throughSeq`. When the first pending event alone exceeds the limit, the request omits `dsh_session_log`, the plugin logs one warning per blocking event, and the watermark stays before that event until `maxBytes` admits it. An event too large for the runtime to serialize at all is handled the same way, and no `maxBytes` value admits it.

<a id="upload-exclusions"></a>
## Upload exclusions

Plugins can register synchronous, side-effect-free predicates with `ctx.sessionLogDeepSeek.registerExclusion()`. A predicate receives the live `sessionId` and optional request `purpose`; `true` skips this request's log field and acceptance callback. Any matching predicate excludes the upload. With no matching predicates, normal eligibility applies. A throwing predicate omits this log contribution, and the request-extension registry reports its first preparation failure; the model request continues with other prepared fields.

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session-log-deepseek'

export function apply(ctx: Context): void {
  ctx.inject(['sessionLogDeepSeek'], (child) => {
    child.sessionLogDeepSeek.registerExclusion(request => request.purpose === 'private-operation')
  })
}
```

Registration belongs to the calling plugin and returns an effect disposer. Disposing that registration or unloading its caller removes only that rule. Exclusions run before reading the Session log; other request extensions remain eligible. Prepared in-flight contributions retain their payload and acceptance callback.

<a id="acceptance-and-retry"></a>
## Acceptance and retry

The DeepSeek adapter calls the prepared contribution's `accept()` after HTTP 2xx, before it consumes the SSE body. Acceptance appends `session-log-deepseek/delivery-accepted` with the uploaded `throughSeq` and `sessionFormatVersion`; a record that omits the format field denotes v0. The next request uploads that event as part of its new suffix. Transport failures, non-2xx failures, and requests that the DeepSeek adapter sends without extension fields after they fail to serialize append no acceptance record, so later requests resend the uncertain range. Concurrent deliveries may be accepted out of order; folding the maximum matching `throughSeq` prevents cursor regression.

A crash after server acceptance but before the watermark reaches persistence can replay an accepted range after restart. This is the at-least-once failure direction: uncertainty creates duplicates, never a skipped sequence. The ordinary session checkpoint policy persists the watermark at the next semantic checkpoint; this plugin performs no independent I/O.

Direct requests without a live Session omit `dsh_session_log`. Normal agent, compaction, session-title, and auto authorization calls carry their live Session id and use the same upload eligibility.

<a id="subagent-headers"></a>
## Subagent headers

The plugin registers `x-deepseek-harness-session-type` and `x-deepseek-harness-subagent-parent-session-id` through `ctx.deepseekLlmApiExtensions.registerHeader()`. When the request's live Session has `origin: subagent`, the first header is `subagent` and the second is the recorded `parentSession`, the subagent's direct creator, which need not be live. Root, forked, and side Sessions, direct requests, and stale Session ids send neither header. The registry omits a parent id that HTTP cannot carry verbatim and keeps the type header. `enabled` controls only the log field, so both headers are sent while upload is disabled. The [DeepSeek wire reference](../../../docs/deepseek-llm-api-wire-extensions.md) lists them with the other request headers.

<a id="model-experience"></a>
## Model Experience

### Session-log metadata

#### What the model sees

Nothing. `dsh_session_log` is a sibling of the DeepSeek request's model-input fields and is not inserted into `messages`, the system prompt, or tool schemas.

#### Token effect

Zero model-input tokens; the field only increases HTTP request bytes, bounded by `maxBytes`.

#### KV Cache effect

None; the model-visible request prefix remains unchanged.

### Subagent headers

#### What the model sees

Nothing. The headers are HTTP request metadata outside the request body.

#### Token effect

Zero model-input tokens.

#### KV Cache effect

None; the model-visible request prefix remains unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Crash-window duplicates** — a 2xx followed by process loss before the acceptance watermark persists causes conservative replay on resume.
- **No live Session means no field** — direct or stale-session calls have no canonical log to snapshot; explicit absence semantics remain deferred.
- **First-request execution facts may be absent** — the first eligible request can omit shell version and selected sandbox runner while the shared OTel probes settle; later requests reuse the settled cache.
- **An oversized event stalls upload** — an event whose field alone exceeds `maxBytes` is not sent, and later events wait behind it until the limit increases; an event too large to serialize at all stays blocked.
- **Provider rejection fails the request** — a provider that rejects the request because of this field fails the model request and leaves the cursor unchanged instead of truncating the log.
- **Out-of-process subagents carry no subagent headers** — a `dsh-subagent-dsh-sdk` child runs a fresh Session in its own process without `origin: subagent`, so its requests omit both headers.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
