# Agent Note: Chat preset

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-25-chat-preset.zh.md)

## Problem

The shipped Web presets all prepare the model for work in a workspace: even `minimal` gives it a shell. A person who wants a plain conversation, with the system prompt and context the DeepSeek chat application sends, had to author a preset. The chat application tells the model the date, weekday, location, platform, and language with every message through its latest reminder; no shipped plugin produced that text, so a preset without `time-context` left the model unable to state the date without a web request.

## Decision

- The `@deepseek-ai/dsh-web-app` bundle ships a fifth preset, `chat`, in [`presets/chat.patch.yml`](../../../../packages/bundle/web-app/presets/chat.patch.yml): `persona` with the chat application's one-sentence system prompt as the complete prompt and optional runtime context off, `latest-reminder`, `tool-web`, and the `compaction-basic` and `command-compact` pair that `minimal` uses.
- [`dsh-latest-reminder`](../../../../packages/context/latest-reminder/README.md) is a new preset row. It appends the chat application's line, `<date>,<weekday>,<location>,<platform>,<language>`, behind each message from a person, through the `agent/pre-step` listener and `<system-reminder>` frame that `time-context` uses. The location is empty and the platform is `Web`.
- The reminder language is a Host fact: the row configuration, otherwise the Node process language, otherwise English. Weekday and language names are the chat application's own for the eight interface languages.
- The preset is second in the roster and stays listed when Coding Tools is off. The new-task default stays `standard`.

## Alternatives considered

**Send the line as the API's `latest_reminder` message.** The DeepSeek Messages and Chat Completions APIs accept a `latest_reminder` role ahead of the user message, which is the form the chat application uses. Only the `dsh-llm-deepseek` serializer can emit a role, and other model routes have no such role, while a `<system-reminder>` message gives every route the same text. The row keeps the bare line in its source `sections`, so an adapter can adopt the native role later without a format change.

**Reuse `time-context`.** It needs no new package and lets the model state the date, but its three lines carry a timestamp, a browser-zone policy, and an elapsed duration instead of the chat application's five segments.

**Use the DeepSeek server tools.** `deepseek_web_search` and `deepseek_read_url` run search, page opening, and in-page lookup on the server exactly as the chat application does. The adapter rejects their response blocks today, and Session content and the conversation view have no representation for them, so the preset keeps the Host-run `web_search` and `web_fetch`.

**Take the language from the browser.** The Host receives the browser time zone with each message and not the interface language; carrying it would change the Session Controller and the composer for this one consumer.

**Suppress the working-directory context.** The Host's working-directory context plugin registers it as required, so `chat` requests still carry it. Removing it needs either a switch on the prompt registry or moving that registration into presets, which breaks user-authored presets; the preset has no tool that reads the directory, so one extra context message costs less than either change.

## Consequences

A `chat` request carries one system sentence, two tool schemas, the person's message, the required working-directory snapshot on first use and after compaction, and one reminder line per turn. Tools that optional bundles or MCP servers register on the Host reach `chat` as they reach every preset. The model sees `web_search` and `web_fetch` names, parameters, and result framing that differ from the chat application's, and history keeps tool traffic until compaction. A Host started without a locale environment writes the reminder in English. Product analytics reports the preset under its own `chat` category. `latest-reminder` is a new user-message source; the [acknowledgement](../../../../docs/persistence-changes/2026-11-25-latest-reminder-source.md) records it as a same-version attribution change.

## Testing

`latest-reminder` unit tests cover the line for every language and weekday, the browser-zone and fallback dates, the steps that receive no line, load-time validation, and disposal; a headless Loader test covers the recorded source. The `chat-preset` Web snapshot pins the system prompt, the two tool schemas, the recorded context messages, and the conversation view. The preset roster tests cover the menu and Settings with Coding Tools on and off.
