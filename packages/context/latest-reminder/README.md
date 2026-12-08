---
description: "Per-turn user metadata in the DeepSeek chat application's reminder format, for users and maintainers composing a chat-style preset."
kind: "package-reference"
---

# @deepseek-ai/dsh-latest-reminder

English | [中文](README.zh.md)

## Summary

`dsh-latest-reminder` tells the model the date, weekday, platform, and language of the person it is talking to, in the one-line format the DeepSeek chat application calls the latest reminder. Each step that admits a person's message appends one durable, source-attributed line behind it. The shipped Web composition carries no Host row for it; the `chat` preset declares it.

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

Mount this plugin in a preset whose model should know today's date without a tool call and should read it in the form the DeepSeek chat application uses. Each line is one additional user-role message in the durable history. A preset that also needs the time of day, the browser zone policy, or elapsed time mounts [`dsh-time-context`](../time-context/README.md) instead.

### What the model gets

Each line is a `<system-reminder>` block, which marks it as injected context rather than user input. The line has five comma-separated segments: the calendar date as `YYYY-MM-DD`, the weekday written in the reminder language, an empty location, the platform `Web`, and the language written in itself.

### Configuration

The minimal mount needs no configuration.

```yaml
- name: '@deepseek-ai/dsh-latest-reminder'
  config:
    language: zh
```

| Field | Default | Meaning |
|---|---|---|
| `language` | Host process language, or `en` when it has no entry | Language of the weekday and language segments: `zh`, `en`, `ja`, `es`, `fr`, `de`, `ru`, or `pt` |
| `timeZone` | process zone | Zone of the date when the person's message reports no browser zone |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-latest-reminder) is the exhaustive source for every accepted field and its JSDoc.

### Choosing the date and language

The date is the calendar date in the `clientTimeZone` that the latest entering message from a person carries: the Web Host records the validated browser zone there. A message without one uses the configured `timeZone`; omitting it resolves the Node process zone once at plugin load, and an explicit value is validated at load: a zone the platform does not accept fails the load with a `HarnessError` whose `code` is `LATEST_REMINDER_INVALID_CONFIG`. The language is fixed at plugin load: the configured value, otherwise the language subtag of the Node process locale, otherwise English. The Host does not receive the interface language of the browser.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design of the plugin; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

The plugin prepends an `agent/pre-step` listener that delegates first and appends one sourced `UserMessage` when the downstream decision enters the step with a message whose source kind is `user`. Each line uses the snapshot source `{ kind: 'latest-reminder', form: 'snapshot', sections: [{ name: 'latest-reminder', text }] }`, where `text` is the line without its `<system-reminder>` frame. The plugin keeps no state between steps.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: configuration, pre-step listener, message composition |
| [`src/reminder.ts`](src/reminder.ts) | Language vocabulary, locale-to-language selection, line rendering |

### Main flow

At load the plugin resolves the language and fallback zone and renders one line to validate the zone. For each entering step it selects the latest message from a person, reads that message's browser zone or the fallback, samples the wall clock, and renders the line. A rejected step, a cancelled step, a tool-result step, and a step whose messages all come from other sources receive no line. A line records an entered step, not a completed or transmitted request; a later preparation failure can leave it in history.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough.

- [Context group map](../README.md) — sibling request-context packages.
- [`dsh-time-context`](../time-context/README.md) — clock context with the time of day, browser zone policy, and elapsed time.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-latest-reminder) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### Per-turn user metadata

#### What the model sees

Each injected message wraps one line in a `<system-reminder>` block. `<date>` is `YYYY-MM-DD`; `<weekday>` and `<language>` are written in the reminder language, as in `2026-11-25,星期三,,Web,中文`.

##### Reminder line

```markdown
<system-reminder>
<date>,<weekday>,,Web,<language>
</system-reminder>
```

#### Token effect

One short line per turn that a person starts or steers. Lines accumulate until compaction shadows them.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV Cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this reminder is a poor fit. They are current package constraints.

- **Carrier differs from the chat application** — the DeepSeek API accepts this line as a `latest_reminder` message ahead of the user message; this plugin sends it as a `<system-reminder>` user message behind it, so every model route receives the same text.
- **No location** — the location segment is always empty.
- **Language is a Host fact** — the language follows the Host process or the row configuration, not the interface language of each browser. A Host started without a locale environment reports English.
- **Eight languages** — a process language outside `zh`, `en`, `ja`, `es`, `fr`, `de`, `ru`, and `pt` uses English.
- **Date only** — the line carries no time of day.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
