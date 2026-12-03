When DSH restarts while agents are working, this plugin continues the interrupted conversations for you. After a normal restart it resumes them automatically; when the previous DSH process stopped soon after it started, as in a crash loop, it asks you first.

![The Session recovery card asks which interrupted conversations to continue, then shows their progress](images/preview.svg)

## How to use

Turn the plugin on in Plugins → More (experimental); if you installed the out-of-tree `@turtle1999/session-auto-resume` plugin, turn it off first. From then on, every conversation with a running turn is tracked. Conversations that were already running before you turned it on are not resumed.

After a restart, each interrupted conversation receives this message, and the agent continues:

```text
The Harness was restarted while you were working in this session. The user wants you to continue the previous work. Review the conversation, check the outcome of any interrupted tool calls before repeating them, and continue from where you stopped. Subagents that were running were interrupted too and will not reply on their own; continue them or delegate again if you still need their results.
```

Unfinished tool calls get an error result first, so the agent knows they did not complete. If you start a turn in the conversation before the plugin does, it sends nothing.

When the plugin needs your decision, a **Session recovery** card appears at the top right of the window. Every interrupted conversation starts selected. Uncheck the ones you do not want, then click **Continue selected**, or click **Don't continue**. With many conversations, the card offers only **Continue all** and **Don't continue**. The card then shows progress and each conversation's status, and keeps the result until you click **Close**, even across page reloads and restarts.

Conversations whose last turn completed, failed, or was cancelled by you are not resumed. Subagent conversations are not resumed either; their parent agent decides whether to delegate again.

## Settings

Override the row in your profile's `cordis.patch.yml`; omitted keys keep their defaults:

```yaml
- id: session-auto-resume
  config:
    policy: resume
    unsettledPolicy: ask
    settleMs: 60000
    concurrency: 2
    selectionLimit: 10
```

| Key | Default | Meaning |
|---|---|---|
| `policy` | `resume` | After a normal restart: `resume`, `ask`, or `off` |
| `unsettledPolicy` | `ask` | When the previous process stopped within `settleMs` of starting: `resume`, `ask`, or `off` |
| `settleMs` | `60000` | Milliseconds a process must run before a stop counts as a normal restart |
| `concurrency` | `2` | Most conversations restored at the same time |
| `selectionLimit` | `10` | Most conversations the card lists one by one |

To stop a restart loop by hand, set both policies to `off`, or turn the plugin off.

## Limitations

- With `policy: resume`, stopping DSH does not stop the work: the next start continues it. Use `policy: ask` to confirm every restart.
- Each resumed conversation starts a new agent turn, which costs model calls.
- A turn that started a moment before a crash may not be resumed. A failed restoration is not retried.
- Run only one DSH process per DSH home directory.
