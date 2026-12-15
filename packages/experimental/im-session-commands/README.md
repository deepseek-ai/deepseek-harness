---
description: "Handle IM chat slash commands (`/stop`, `/clear`, `/new`, `/status`, `/help`, and passthrough commands such as `/compact`) before routing strategies run."
kind: "package-reference"
---

# @deepseek-ai/dsh-im-session-commands

English | [中文](README.zh.md)

## Summary

Execute slash commands in IM chats without sending the command text to the model. `/stop` cancels running turns for the current chat and its source dispatcher, `/clear` and `/new` reset `resettable` sessions targeting the chat, `/status` reports session identity, model, state, queue, and activity age, `/help` lists commands, and passthrough commands such as `/compact` run via `ctx.commands`. Because threads are child chats, commands naturally scope to the current chat or thread. The plugin prepends to `im/message`, replies directly, and restricts privileged commands to configured admins.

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

Mount `@deepseek-ai/dsh-im-session-commands` alongside `@deepseek-ai/dsh-im`. Because it registers its `im/message` listener with `{ prepend: true }`, commands it handles never reach downstream routing strategies. The shipped [IM profile](../im-bundle/README.md) mounts it with the default configuration below.

```yaml
- id: im-session-commands
  name: '@deepseek-ai/dsh-im-session-commands'
  config:
    allow: all
    admins: []
    passthrough: [compact]
    resettable: [dispatcher]
    locale: zh
    retentionMs: 604800000
```

| Field | Default | Meaning |
|---|---|---|
| `allow` | `'all'` | `'all'` allows any sender to run privileged commands; `'admins'` restricts them to `admins` |
| `admins` | `[]` | Sender ids allowed when `allow: 'admins'`: a platform user id (`ou_xxx`) or `botId\|userId` |
| `passthrough` | `['compact']` | Command names forwarded to `ctx.commands` |
| `resettable` | `['dispatcher']` | Session `owner` names that `/clear` and `/new` are allowed to reset |
| `locale` | `'zh'` | Reply language (`'zh'` or `'en'`) |
| `retentionMs` | 7 days | Minimum age before recorded command receipts expire |

See the generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-im-session-commands) for the complete schema.

### Commands

| Command | Behavior | Default `zh` reply |
|---|---|---|
| `/stop` | Cancel running sessions whose default `chat` is this chat (or thread chat), plus the admitting source's dispatcher session when active | `已停止 {count} 个会话。` |
| `/clear` | Reset sessions whose default `chat` is this chat and whose `owner` is listed in `resettable` | `已重置 {count} 个会话，下一轮对话将使用新的上下文。` |
| `/new` | Alias for `/clear` | `已重置 {count} 个会话，下一轮对话将使用新的上下文。` |
| `/status` | Report the primary session's id, model, run state, queued inbox count, and time since last activity (among sessions whose default `chat` is this chat) | Five `标签：值` lines |
| `/help` | List the built-in commands followed by registered `passthrough` commands | `可用命令：` plus one line per command |
| `<passthrough>` | Execute the named command in `ctx.commands` against the primary session whose default `chat` is this chat | The command's output text, or `已完成。` |

When no matching session is active or present, the plugin replies with `没有正在运行的会话。`, `没有可重置的会话。`, or `当前聊天还没有会话。`. Senders rejected by `allow: 'admins'` receive `你没有权限执行这个命令。`. If a side-effecting command was interrupted before its receipt could settle, a replayed retry replies with `该命令此前已开始执行，但结果未能落盘（结果未知，未重复执行）。`. `/status` and `/help` are always permitted for all senders because they do not modify session state.

### Command matching rules

The plugin handles a message only when `message.addressed` is `true` and `message.command` is present (in group chats, leading `@bot` mentions are stripped before parsing `/name`; only a `/name` token followed by whitespace or end-of-text is parsed as a command, so paths or calls like `/new/project` and `/clear()` remain plain text). If a message does not address the bot, does not start with a slash command, or names a command that is neither built-in nor registered under `passthrough`, the plugin calls `next()` so downstream routing plugins receive the message unchanged.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`SessionCommands` coordinates four services: `ctx.im` (session lookup, `stop`, and `reset`), `ctx.commands` (passthrough command listing and execution), `ctx.agents` (live agent status and inbox queue inspection), and `ctx.storageDomain` (the `im_session_commands` domain). Execution is serialized per `message.key`. Command receipts follow a two-phase `pending` → side effects → `done` lifecycle in `im_session_commands`: before running side-effecting work (`/stop`, `/clear`, `/new`, or a `passthrough` command), `SessionCommands` persists a `pending` receipt with the target session list, then runs the command (passing a message-keyed `operationId` and `expectedGeneration` on resets so re-running an unsettled `/clear` or `/new` neither advances a later generation nor resets twice), and settles the receipt to `done` with the reply text before calling `event.reply` and returning `{ kind: 'handled', by: 'session-commands', sessions }`. If a passthrough `execute()` returns `undefined`, the `pending` receipt is rolled back so retries still pass through. If a retry or restart re-enters `im/message`, a `done` receipt is replayed directly without recomputing, while an interrupted `pending` receipt is settled to `done` with the `interrupted` reply without re-running side effects; both `done` and `pending` receipts expire after `retentionMs`.

Because threads are modeled as separate child chats, `ctx.im.sessions.forChat(chat)` directly returns the sessions whose default `chat` equals `message.chat.key` (whether a top-level chat or a child thread chat). `/clear`, `/new`, `/status`, and passthrough commands target those sessions, with `/clear` and `/new` further filtering to records whose `owner` is listed in `resettable`. `/stop` targets those sessions plus the admitting source's dispatcher session (`im:dispatcher:<source id>`) when active, so `/stop` works from any chat served by a multi-chat dispatcher even when that chat is not the dispatcher's default `chat`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry; registers the prepended `im/message` listener, opens `im_session_commands`, and aborts in-flight passthrough calls on dispose |
| [`src/commands.ts`](src/commands.ts) | Permission checks, target session selection, durable command receipts, built-in command handlers, and passthrough execution |
| [`src/locale.ts`](src/locale.ts) | `zh` and `en` reply templates, `{count}` substitution, and relative time formatting |
| [`src/config.ts`](src/config.ts) | Configuration schema and defaults |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [IM host service](../im/README.md) — `im/message` waterfall, hosted sessions, and outcome persistence.
- [Dispatcher sessions](../im/README.md#dispatcher-sessions) — create the `dispatcher` sessions that `/clear` and `/new` reset.
- [IM bundle](../im-bundle/README.md) — the bundle that mounts this plugin.
- [IM subsystem](../../../docs/subsystems/im.md) — public types and Cordis API catalog.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `ctx.commands` when executing configured `passthrough` commands (by default `/compact`, which delegates to `dsh-compaction` and runs a summarize model request), while built-in commands answer in the chat without calling a model.

#### KV Cache effect

Independent for built-in commands: they start no model request, and a reset only makes the next turn of that session build a fresh prefix. Passthrough commands delegate their KV-cache behaviour to the target command plugin.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The following constraints apply to `@deepseek-ai/dsh-im-session-commands`:

- **Group commands require addressing the bot** — an unaddressed `/stop` in a group chat is ignored by this plugin and passed to downstream listeners.
- **`/stop` cancels all running sessions targeted in the chat** — it stops every running session whose default `chat` is the current chat (or thread chat) as well as the source's active dispatcher session, and does not accept a session id or task number argument to stop one selectively.
- **`/clear` and `/new` are identical** — both reset the session generation immediately without archiving or exporting the prior transcript.
- **Only `resettable` owners are reset** — with the default `resettable: ['dispatcher']`, sessions owned by other plugins are not reset by `/clear` or `/new`. A shared dispatcher session's default `chat` is the first chat it heard, so only that chat can reset it.
- **Resetting a session changes its `sessionId`** — any background tasks started by the previous `sessionId` remain linked to the old id and will not appear in the new session's `task_list`.
- **`/status` requires a session whose default `chat` is the current chat** — if `ctx.im.sessions.forChat(chat)` returns no session, `/status` replies `当前聊天还没有会话。`; for a session whose agent is not currently loaded in memory, `queued` reports `0`.
- **Unregistered `passthrough` names fall through** — if a command name in `passthrough` is not registered in `ctx.commands`, the message is passed to downstream routing strategies as regular text.
- **Built-in replies support `zh` and `en` only** — `locale` selects between the two built-in string tables.
- **`admins` matches user ids only** — administrator checks compare `message.sender.id` and `${bot}|${message.sender.id}`, never display names.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`/status` and `/help` are intentionally unprivileged. Adding a built-in command requires updating `BUILTIN_ORDER`, `describe`, and both locale tables in [`src/locale.ts`](src/locale.ts).

</details>
