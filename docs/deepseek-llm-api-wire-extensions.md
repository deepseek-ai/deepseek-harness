# Official DeepSeek LLM API wire extensions

English | [中文](deepseek-llm-api-wire-extensions.zh.md)

This reference defines every DeepSeek Harness-specific HTTP header and additive JSON field sent by [`@deepseek-ai/dsh-llm-deepseek`](../packages/llm/llm-deepseek/README.md) on `deepseek-official` and `deepseek-account` Messages requests. It does not redefine fields owned by the upstream DeepSeek API. The provider-neutral LLM interface and `llm-pi-ai` do not implement these additions.

The adapter sends eligible fields and headers to its resolved `baseURL`. By default, only `deepseek.com` and its subdomains qualify for `dsh_session_log`. The launch variable `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS` extends eligibility to the exact hostnames in its semicolon-separated list. They remain outside `messages`, system prompts, and tool schemas, so they do not add model-input tokens or alter the model-visible prefix.

## Wire namespaces and versioning

| Location | Naming | Examples |
|---|---|---|
| HTTP field names | Lowercase kebab-case. User, Session, and compaction headers share the `x-deepseek-harness-` prefix with plugin headers. HTTP matches names case-insensitively. | `user-agent`, `x-deepseek-harness-session-id`, `x-deepseek-harness-session-type` |
| DeepSeek request-body extension fields | Snake case with the reserved `dsh_` prefix | `dsh_plugin_packages`, `dsh_session_log` |
| DSH-owned nested JSON members | Camel case | `afterSeq`, `throughSeq`, `sessionId` |
| Tagged values | Kebab-case strings; durable events use `domain/action` | `session-log-deepseek/delivery-accepted` |

Each body extension owns its `version` independently. A version applies only to the object that contains it; no compatibility or ordering relationship exists between versions of different fields. JSON member order is not part of the protocol.

The [`DeepSeekLlmApiExtensionRegistry`](../packages/llm/deepseek-llm-api-extensions/README.md) reserves one provider per top-level extension name. Empty or whitespace-padded names, duplicate registrations, and collisions with the base DeepSeek request fail before HTTP dispatch. Plugin headers use the `x-deepseek-harness-` prefix followed by hyphen-separated lowercase ASCII letters and digits. Registration rejects malformed names, duplicates, and the adapter’s built-in `user-id`, `session-id`, and `compact` names under that prefix. Values must contain visible ASCII characters, with spaces and tabs allowed only between them. The request omits any header whose value fails this check.

## Request headers

| Header | Presence | Value |
|---|---|---|
| `user-agent` | Every provider HTTP request, including Files API operations | Application identity in `product/version (+url)` form, followed by `dsh-profile/<profile>` naming the booted profile, percent-encoded outside `tchar` and for `%` (for example `dsh-profile/desktop`, `dsh-profile/web`, `dsh-profile/sdk`); the default product is `deepseek-harness` |
| `x-deepseek-harness-user-id` | Every authorized model request | The stable anonymous UUID for the resolved Harness home |
| `x-deepseek-harness-session-id` | Model requests carrying a Session id | The exact request `sessionId` string |
| `x-deepseek-harness-compact` | Model requests whose purpose is `compaction` | The literal string `1` |
| `x-deepseek-harness-session-type` | The requesting Session has `origin: subagent` | The literal string `subagent` |
| `x-deepseek-harness-subagent-parent-session-id` | The subagent has a recorded direct creator id that HTTP can carry verbatim | The direct creator’s Session id, including for nested subagents |

To identify subagents, receiving gateways must read `x-deepseek-harness-session-type`. They can associate a request with its direct creator through `x-deepseek-harness-subagent-parent-session-id` when present. [`@deepseek-ai/dsh-session-log-deepseek`](../packages/session/session-log-deepseek/README.md#subagent-headers) registers these two headers from the live Session’s stored metadata. Its `enabled` setting controls only log upload. A subagent’s compaction request can carry both the subagent headers and the Messages compaction marker.

Credential failure happens before anonymous-user-id resolution, so an unauthorized request neither sends these headers nor creates the identity file. A direct request without a Session omits `x-deepseek-harness-session-id`. Session-title and auto authorization requests have no additional purpose header; the ordinary Session-id rule still applies when one carries a `sessionId`.

## Body-extension transaction

The adapter serializes the complete base body, including the exact `messages`, before it asks registered providers to prepare fields. A provider receives that immutable body, the destination hostname, the request cancellation signal, and optional `sessionId` and auxiliary-call `purpose`. Returning `undefined` omits that provider's field for the request.

Prepared JSON values are detached from provider-owned state, merged as top-level siblings of the base fields, and serialized in the same HTTP body. A contributor whose preparation fails is omitted from that request, with only its first failure logged, while the other fields are still sent; a field that collides with a base field prevents the request. If the merged body fails to serialize, the adapter sends the base body without any extension field, skips the acceptance transaction so contributors resend their state on a later request, and logs the omitted field names. A composition without the registry sends the unextended base body.

After the configured endpoint returns HTTP 2xx, the adapter runs the prepared `accept()` transaction before reading the SSE response body. Transport failures and non-2xx responses do not accept any contribution. An acceptance failure is logged and does not fail the model request; the contributor resends its unaccepted state on a later request. Acceptance records endpoint-level HTTP success; it does not assert that an SSE stream completed or that the endpoint persisted an extension.

## `dsh_plugin_packages`

[`@deepseek-ai/dsh-plugin-package-inventory-deepseek`](../packages/llm/plugin-package-inventory-deepseek/README.md) contributes the complete active Loader-backed plugin package inventory. The field is enabled by default.

```json
{
  "dsh_plugin_packages": {
    "version": 1,
    "packages": [
      {
        "name": "@deepseek-ai/dsh-example",
        "version": "0.1.1-rc.2"
      }
    ]
  }
}
```

| Member | Type | Meaning |
|---|---|---|
| `version` | `1` | Schema version for `dsh_plugin_packages` |
| `packages` | array | Complete active set for this request |
| `packages[].name` | string | Exact non-empty npm package name from the owning manifest |
| `packages[].version` | optional string | Exact non-blank package version from the same manifest; absent when unavailable |

Every request re-reads active non-group Loader entries from the host tree and, when available for the request Session, its standing agent-preset tree. Relative and absolute modules use their nearest owning manifest; bare package entries follow the Loader resolution base that activated them. A named manifest without a non-blank string version contributes `{ name }`, regardless of `private`. Missing names and unreadable manifests omit only the affected entries; package metadata does not block requests.

The sender deduplicates exact `(name, optional version)` pairs and sorts first by `name`, then by `version`, with a locale-independent text comparison and absent versions first. Simultaneously active versions of one package remain separate entries, including a name-only entry. Receivers must accept absent versions, must not collapse the array by package name, and must not infer package activation from array order.

Disabled, pending, failed, unloading, disposed, and structural Loader entries are absent. Ordinary dependencies, loose modules without a named owning package, programmatically mounted child fibers, and in-memory dynamic plugins are also absent because they have no authoritative Loader-backed package identity.

An enabled inventory with no qualifying entries sends `packages: []`; disabling the contributor omits the entire `dsh_plugin_packages` field. Package identities are provider metadata and never enter model input.

## `dsh_session_log`

[`@deepseek-ai/dsh-session-log-deepseek`](../packages/session/session-log-deepseek/README.md) contributes one contiguous suffix of the canonical Session log. The field is enabled by default. It applies to a request with a live Session and at least one event; a direct request, a stale Session id, an empty log, or a request matched by a registered upload exclusion omits the field, as does a request whose first pending event alone exceeds `maxBytes` or cannot be serialized; a composition disables it with `enabled: false`. The examples below use logical Session format 2 only to illustrate the wire fields; they do not identify the [current writer format](session-format-status.md).

```json
{
  "dsh_session_log": {
    "version": 1,
    "sessionFormatVersion": 2,
    "session": {
      "version": 2,
      "id": "session-id",
      "createdAt": 1780000000000
    },
    "environment": {
      "appVersion": "0.2.3-alpha.3",
      "osName": "macos",
      "osVersion": "darwin 24.6.0",
      "osVersionFull": "15.6.1",
      "osBuild": "24G90",
      "osArch": "arm64",
      "appArch": "arm64",
      "shellImpl": "gnu-bash",
      "shellVersion": "3.2.57",
      "sandboxMode": "workspace-write",
      "sandboxRunner": "seatbelt",
      "sandboxEnforcement": "full"
    },
    "afterSeq": -1,
    "throughSeq": 0,
    "events": [
      {
        "type": "turn/start",
        "seq": 0,
        "time": 1780000000001,
        "data": {
          "turn": 1
        }
      }
    ]
  }
}
```

| Member | Type | Meaning |
|---|---|---|
| `version` | `1` | Schema version for `dsh_session_log` |
| `sessionFormatVersion` | non-negative integer | Session format generation represented by this suffix |
| `session` | object | Immutable wire projection of the current Session header |
| `environment` | object | Host facts plus optional shell and sandbox facts for the sending installation |
| `afterSeq` | integer | Greatest sequence recorded as accepted before this request, or `-1` |
| `throughSeq` | non-negative integer | Greatest sequence represented by this request |
| `events` | array | Contiguous events from `afterSeq + 1` through `throughSeq` |

The first upload uses `afterSeq: -1`, and each later upload starts after the greatest accepted watermark for the same Session id. Each upload carries the longest contiguous run from that point whose serialized field fits `maxBytes`, 8 MiB by default and counted in UTF-8 bytes including the header and numeric fields, so a backlog above the limit spans several accepted requests. The sender snapshots the event array once per request; appends after that snapshot belong to a later request.

### Host environment

The `environment` member carries the sending installation's host facts on every request. The optional shell members describe the executable the executor actually spawns; the optional sandbox members describe the Session's resolved sandbox mode and the provider's selected runner. An unavailable fact is omitted, never encoded as `null`. Shell identity is probed once per `(dialect, executable)` pair; failed lookups or spawns retry, and a probe that cannot resolve the executable or its version omits only the affected members. `sandboxRunner` and `sandboxEnforcement` are absent until the provider reports a backend, for `danger-full-access`, and for providers without a built-in runner identity such as operator-supplied custom runners. The first eligible request can omit unsettled asynchronous facts; later requests reuse the settled cache.

| Member | Presence | Meaning |
|---|---|---|
| `appVersion` | required | Launching application version, the same value the request's `User-Agent` carries |
| `osName` | required | `macos`, `windows`, or the raw Node platform name |
| `osVersion` | optional | Legacy `<platform> <kernel release>`, or Windows `major.minor.build.UBR`, matching the product-analytics field |
| `osVersionFull` | optional | Windows `major.minor.build.UBR` or macOS product version; omitted when unavailable or unsupported |
| `osBuild` | optional | Windows `CurrentBuildNumber` or macOS build from `sw_vers`; omitted when unavailable or unsupported |
| `osArch` | optional | Architecture of the native host operating system; omitted where no system source reports it |
| `appArch` | required | Architecture the runtime reports for this process |
| `shellImpl` | optional | Shell implementation: `gnu-bash`, `zsh`, `dash`, `busybox-ash`, `fish`, `mksh`, `pwsh-5`, `pwsh-6`, `pwsh-7`, or `other`; `pwsh-5` denotes Windows PowerShell 5.1 |
| `shellVersion` | optional | Version string reported by that shell executable, such as `5.2.21`, `3.2.57`, `7.4.6`, or `5.1.22621.4249` |
| `sandboxMode` | optional | Session-resolved file-effect mode: `read-only`, `workspace-write`, or `danger-full-access` |
| `sandboxRunner` | optional | Selected confinement runner: `bwrap`, `landlock`, `seatbelt`, or `windows-acl` |
| `sandboxEnforcement` | optional | Enforcement completeness of the selected runner: `full` or `partial` |

These optional members extend the version-1 `dsh_session_log` schema; the top-level `version` stays `1`. Adding a host-environment member does not change the embedded logical Session format.

### Wire Session header

The `session` member projects logical Session metadata to raw JSON primitives. A seeded Session sends its exact `Session.inheritedEventCount` as `seedLength`; an unseeded Session omits that field. The logical `isSeeded` flag does not appear on this wire. The outer `dsh_session_log.version` selects this extension schema, while `session.version` selects the logical Session format. Changing the Session header projection requires an extension-schema bump even when the embedded logical format also changes.

| Member | Presence | Meaning |
|---|---|---|
| `version` | required | Logical Session format version from `Session.header`; see [format status](session-format-status.md) |
| `id` | required | Exact Session id |
| `createdAt` | required | Non-negative safe-integer Unix epoch milliseconds |
| `cwd` | optional | Absolute working directory recorded at Session creation |
| `parentSession` | optional | Creator of a subagent Session or source of a side conversation |
| `seedLength` | seeded Sessions only | Exact inherited event count, including zero for an empty inherited prefix |
| `origin` | optional | Literal `subagent` for a subagent child or `side` for a side conversation |
| `delegationDepth` | optional | Non-negative persisted subagent delegation depth |
| `agentPreset` | optional | Agent preset id used to compose this Session |

### Canonical event envelopes

Each `events` item carries a canonical event as raw JSON primitives, independently of every other request field. Every event includes `type`, numeric `seq`, `time`, and `data`, with `ignorable: true` preserved when present. Surface events require `surfaceOp`; replacement ranges use numeric `startSeq` and `endSeq`, and system, user, and tool events may also carry numeric `sourceEventSeqs`. Assistant provider metadata remains in its embedded stream. Known log-only events omit surface metadata; restored unknown ignorable records preserve opaque metadata without treating it as a surface operation.

### Acceptance watermark and at-least-once delivery

After the endpoint returns HTTP 2xx, the contribution appends this canonical event to the same Session:

```json
{
  "type": "session-log-deepseek/delivery-accepted",
  "seq": 8,
  "time": 1780000000002,
  "data": {
    "sessionId": "session-id",
    "sessionFormatVersion": 2,
    "throughSeq": 7
  }
}
```

`delivery-accepted` means that the configured endpoint returned HTTP 2xx for the containing LLM request. It does not assert SSE completion or remote persistence. The event's `throughSeq` must identify an earlier event, its `sessionId` identifies the Session whose suffix was sent, and `sessionFormatVersion` binds the watermark to that exact logical generation. Absence means historical format v0.

The sender folds the greatest matching `throughSeq` for the current Session id and format generation, so concurrent accepted requests cannot move the cursor backward and a watermark from another generation cannot authorize the current suffix. A resumed process rebuilds the cursor from the durable log. A fork ignores inherited watermarks that name another Session, and therefore uploads its own inherited prefix from sequence zero, in requests bounded by `maxBytes`, before advancing under the child id. The watermark event itself belongs to the next unsent suffix.

Transport failures, non-2xx responses, and requests sent without extension fields after a serialization failure append no watermark. A crash after endpoint acceptance but before local persistence may resend an already accepted range; uncertainty produces duplicates, never a sequence gap. There is no independent upload store or truncation path; `maxBytes` bounds each request's field instead.

## Exposure and receiver requirements

The request headers expose the Harness application version, one anonymous Harness-home identity, and the requesting Session and its direct creator when available. `dsh_plugin_packages` exposes active npm package names and versions. Unless a composition disables it, `dsh_session_log` may expose the Session working directory, system-prompt snapshots, user and Assistant content, embedded Assistant streams, failed-attempt output, tool arguments and results, compaction summaries, feedback, and plugin-owned events. Its `environment` member also exposes host operating-system and architecture facts, the shell executor's implementation and version, and the Session's sandbox mode, selected runner, and enforcement completeness. Adapter API keys are not Session events and therefore do not enter the field. When the endpoint is ineligible, the request omits the log and leaves its acceptance watermark in place.

Receivers address extension fields by name, dispatch each field by its own `version`, preserve distinct package versions, ignore JSON member ordering, and ignore members they do not recognize within a known schema. A session-log receiver validates the contiguous sequence range before interpreting event types. An unrecognized canonical event without `ignorable: true` prevents lossless reconstruction. The base request remains usable without either the registry or a particular contribution; field absence means that contribution did not apply to that request. While a session-log backlog drains, `throughSeq` trails the Session's latest event, so a 2xx does not show that the receiver holds the current log.
