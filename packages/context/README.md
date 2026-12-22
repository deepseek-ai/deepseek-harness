---
description: "The context group map: request-context plugins that add durable, model-visible context without defining tools, for users and maintainers navigating the group."
kind: "package-group"
---

# context/ — Request-context plugins

English | [中文](README.zh.md)

## Summary

The context group provides plugins that add model-visible context to each request without defining tools. Workspace instruction files become guidance, `@file` mentions offer path completion, other sessions can be referenced as bounded snapshots, and the model can see its working directory, the current time, and the agent's tmux location. The `dsh-base` bundle mounts `agent-instructions` and `working-directory-context`. The Standard, PTC, and Creator presets and the default SDK profile render `progress-updates` to prompt brief progress reports. Workspace instructions and session references enter session history as user-role messages, so they persist, replay, and compact like other conversation content.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`agent-instructions/`](agent-instructions/README.md) | Loads `AGENTS.md`/`CLAUDE.md` workspace instructions into context and refreshes them after file edits | — |
| [`progress-updates/`](progress-updates/README.md) | Adds a system prompt section asking the agent to report progress | — |
| [`session-reference/`](session-reference/README.md) | References other sessions: mention one and its bounded read-only snapshot becomes context | `ctx.sessionReferenceResolver` |
| [`file-reference/`](file-reference/README.md) | `@file` mention discovery and the shared mention grammar for host-backed UIs | `ctx.fileReferences` |
| [`file-reference-local/`](file-reference-local/README.md) | Local-workspace completion provider for `@file` mentions | — |
| [`time-context/`](time-context/README.md) | Current time, browser zone, and elapsed time per step | — |
| [`latest-reminder/`](latest-reminder/README.md) | Date, weekday, platform, and language per turn, in the DeepSeek chat application's reminder format | — |
| [`tmux-context/`](tmux-context/README.md) | The agent's tmux session, window, and pane location | — |
| [`harness-dev-context/`](harness-dev-context/README.md) | The harness checkout and Web GUI URL as runtime context, keeping the system prompt stable across processes | — |
| [`working-directory-context/`](working-directory-context/README.md) | Validate the Session's directory and provide it as runtime context by default | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [Session-reference subsystem](../../docs/subsystems/session-reference.md) — canonical mention URIs, snapshot semantics, and the stable error taxonomy.
- [Working-directory subsystem](../../docs/subsystems/working-directory.md) — directory selection, recovery, and the directory context.
- [Workspace-context decision record](../../.agents/notes/archived/feature/2026-06-24-workspace-context.md) — why instruction context is per-agent/per-session and durably logged.
- [Generated configuration catalog](../../docs/config-catalog.md) — every config field the group's packages accept.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
