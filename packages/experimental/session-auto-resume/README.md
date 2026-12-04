---
description: "Resume the Sessions a Host restart interrupted: continue them after a normal restart, ask first after a crash loop, and report progress in a Web recovery card."
kind: "package-bundle"
---

# @deepseek-ai/dsh-session-auto-resume

English | [中文](README.zh.md)

## Summary

Continue the conversations a Host restart or crash interrupted. After you enable this optional bundle, the Host marks every ordinary Session whose Turn is running. At the next start it restores each interrupted Session and sends it a logged continuation message; when the previous Host process stopped soon after it started, as a crash loop does, it lists the Sessions in a Web recovery card and waits for your decision.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

In the GUI, open the Plugins page, click "More" to open "Experimental plugins", and switch on "Session auto-resume". The installation ships the bundle switched off; the [plugin manager page](../../client/ui-plugin-manager/README.md#use-this-package) owns how More bundles are listed and enabled. Sessions gain markers only while the bundle is on, so a Session already running when you switch it on is not resumed. Switching it off removes the card and stops marking; stored markers and reports stay for the next time it is on. If you installed the out-of-tree `@turtle1999/session-auto-resume` plugin, switch it off first: both register the `sessionAutoResume` service and open the same `session_auto_resume` storage domain.

The bundle inserts one Host row, which an explicit composition can also mount:

```yaml
- id: session-auto-resume
  name: '@deepseek-ai/dsh-session-auto-resume'
```

The Host half injects `agents`, `sessions`, `storageDomain`, `sessionController`, `sessionProjections`, and `typert`. The browser half injects `remote`, `remoteAccess`, `slots`, `locale`, and `uiWorkspace`, and registers the card in the frame-wide `shell.overlay` list slot only while the Peer may call `sessionAutoResume/watch`; only the owner may, unless a Remote access policy grants it.

### Configuration

A profile patch replaces the row's whole `config`; omitted fields take their defaults.

| Field | Default | Meaning |
|---|---|---|
| `policy` | `resume` | What to do with interrupted Sessions when the previous Host process settled: `resume`, `ask`, or `off`. |
| `unsettledPolicy` | `ask` | The same choice when the previous Host process stopped before settling. |
| `settleMs` | `60000` | Milliseconds after startup and after the latest restoration start after which a process counts as settled. |
| `concurrency` | `2` | Most Sessions restored at the same time; resumed Sessions then run their Turns in parallel. |
| `selectionLimit` | `10` | Most undecided Sessions the card lists one by one; with more, it offers only "Continue all" and "Don't continue". |

`resume` restores the Session and sends the continuation message. `ask` lists it in the card until the user continues or dismisses it. `off` forgets it at startup. To stop a restart loop by hand, set both policies to `off` or switch the bundle off.

### Which Sessions resume

At startup the service applies the policy to every marked Session without reading its log, and lists it under the title its marker recorded. Subagent Sessions are never marked, because their parent decides whether to delegate again. When a Session is restored, the service continues it only if its latest Turn never ended, ended `interrupted`, or was cancelled by Agent disposal; a Session whose latest Turn completed, failed, was blocked, or was cancelled by the user is forgotten without a message and leaves the card. A Session that is still running in this process, as after a reload of this plugin, keeps its marker and is skipped. A Session listed under `ask` and left undecided is asked again at the next start, even after a settled run, unless the selected policy is `off`. A Session in which someone else starts a Turn first leaves the card and receives no message.

### Recovery card

The card sits at the top right of the window, below the header. It asks which undecided Sessions to continue: every Session starts selected, "Select all" appears with two or more Sessions and shows a mixed state while some are unchecked, "Continue selected" forgets the unchecked ones, and "Don't continue" forgets all of them. It then shows a progress bar while Sessions are continuing and each Session's status; a failed restoration shows its reason, localized for the Session-controller codes `session/agent-busy` and `session/writer-held`, and a continued Session whose message persistence did not acknowledge notes that the message may not have been saved. After a decision, focus moves to the progress heading or the card; when the decision leaves nothing to show, the card closes. Every restart's result stays until the user closes it: the Host stores the continued and failed Sessions of each run, so a page reload or another Host restart keeps the report, and an earlier report appears as its own "Restart at …" section with its own "Close". Clicking a Session opens it. Long lists scroll inside the card, and in a short window only the lists shrink; below 480 px the card spans the window width.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Modules

| File | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | `SessionAutoResume`, its `Config`, the `session/event` observer, the startup scan, the restoration queue, and `@Remote watch()` / `decide()` |
| [`src/domain.ts`](src/domain.ts) | The `session_auto_resume` storage domain, the host-only `sessionAutoResumeTurn` Session projection, `wasInterrupted()`, and the continuation text |
| [`src/types.ts`](src/types.ts) | Wire types of the `sessionAutoResume` namespace |
| [`src/client/`](src/client/index.ts) | View stream with backoff, the recovery card, and locale dictionaries |
| [`cordis.patch.yml`](cordis.patch.yml) | The optional bundle row |

### Markers and the settle flag

The `session_auto_resume` storage domain holds a `running` table with one marker per ordinary Session whose latest Turn opened; a `turn/end` for any reason other than Agent disposal deletes it. A marker carries the Session's `title` when the Turn opened and follows later `session/title` events, and `awaitingDecision: true` keeps an undecided `ask` Session. Its global `settled` flag is written `false` at startup and whenever a restoration starts, which is after the Session is loaded and confirmed interrupted and before the continuation message is sent; a restoration whose `false` write fails is reported as failed and keeps its marker. The flag is written `true` once `settleMs` passes without another restoration. All writes happen while the Host runs and stop when the service stops, because Host teardown disposes plugins concurrently and storage can close first. For the same reason a graceful stop often leaves the log without its `turn/end`, so the log cannot tell a graceful stop from a crash; the settle flag does that job. The `runs` table keeps each Host run's settled items until the user closes that run's report.

### Restoration

Restoration runs outside any initiator through `sessionController.resolveAgent()`, so the Session keeps its preset and agent-loop resume closes the interrupted Turn and gives each unfinished tool call an error result. The service then reads the loaded Session's `sessionAutoResumeTurn` projection, a host-only state of fixed size that holds the kind of the latest Turn boundary and the latest title; when the latest Turn was not interrupted, it forgets the marker and sends nothing. Otherwise it calls `followup()` with the continuation message and waits for `sessions.flush()`. When persistence does not acknowledge the flush or the flush throws, the message is already queued and its Turn runs, so the item still counts as continued, carries `errorCode: SESSION_AUTO_RESUME_UNFLUSHED`, and keeps its marker for the Turn's own events to settle. A stopping service, a Turn someone else started, or a running Agent skips the message. A Session that no longer exists (`session/not-found`) is forgotten without a report item. Any other failure is logged, shown with its code, and forgets the marker, except `session/writer-held`, whose marker stays for the process that holds the writer. At most `concurrency` restorations run at once. A startup write failure fails the plugin start, and the service's teardown closes the domain.

### Remote namespace

`watch` streams whole `{ previousRun, selectionLimit, items, earlierRuns }` frames, coalescing bursts; each item has `sessionId`, optional `title`, `status` (`awaiting-decision`, `queued`, `resuming`, `resumed`, `failed`), and on failure `error` and optional `errorCode`. The stream ends when the service stops; the browser then hides the card and reopens the stream after a backoff that starts at one second and doubles up to 30 seconds. `decide({ resume, dismiss, acknowledge? })` queues undecided Sessions, forgets dismissed undecided ones, removes dismissed settled items from this run's report, and deletes acknowledged earlier reports; ids in other states are ignored. The card takes the effect from the next frame and re-enables its controls when the call fails.

</details>

-----

<a id="model-experience"></a>
## Model Experience

### Continuation request

#### What the model sees

Each Session the service resumes receives one `user/message` with source `{ kind: 'session-auto-resume' }` after agent-loop resume has closed the interrupted Turn and answered its unfinished tool calls with error results. The Web Chat shows it as a generic Turn-trigger row titled "Execution requested".

##### Continuation message

```markdown
The Harness was restarted while you were working in this session. The user wants you to continue the previous work. Review the conversation, check the outcome of any interrupted tool calls before repeating them, and continue from where you stopped. Subagents that were running were interrupted too and will not reply on their own; continue them or delegate again if you still need their results.
```

#### Token effect

The message adds about 80 input tokens to the resumed Session and starts one new Turn, whose requests send the whole retained history like any other Turn.

#### KV Cache effect

The message is appended after the existing history, so the prefix stays reusable; the system prompt and tools of the resumed Agent may differ from the interrupted process when its configuration changed, which invalidates reuse from that point.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Stopping does not end the work** — under `policy: resume`, stopping the Host does not end interrupted work: the next start continues it. Use `policy: ask` to confirm every restart.
- **Disposal while running** — a Turn cancelled because its Agent was disposed while the Host kept running, for example by a configuration reload, resumes at the next service start: a Host start or a reload of this plugin.
- **Late crash counts as settled** — a process that runs past `settleMs` after its start and its latest restoration, and then crashes, counts as settled.
- **One Host per home** — processes sharing a DSH home share the markers and the settle flag. Restoring a Session another process is running fails with `session/writer-held`, and the marker stays.
- **Stale markers reach the card** — a marker that was not deleted when its Turn completed, for example because the Host stopped first, is listed under `ask` like an interrupted Session; it is forgotten when the user continues or dismisses it, and under `resume` at restoration, in both cases without sending anything. A marker of a Session that no longer exists is forgotten at restoration.
- **Unmarked last moments** — a Turn that starts moments before a crash may have no durable marker yet and is not resumed. A failed restoration is not retried.
- **English diagnostics** — a failure without one of the localized codes shows the Host's English message after "Could not continue:".

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`tests/service.host.spec.ts` covers markers, the settle flag, classification, decisions, reports, restoration failures, and startup failure against real Session, Session projection, Agent, and storage services with scripted restoration; `tests/composition.host.spec.ts` composes the shipped `cordis.patch.yml` through the profile patch path and the Loader over real storage, Session persistence and projections, the production Session controller, and the production agent loop across two Host runs, including a stored log that a crash left without its `turn/end`; `tests/*.client.spec.*` cover the card and the browser mount. The keyless Web snapshot `snapshots/web/session-auto-resume/` (driver `apps/web/tests/session-auto-resume.e2e.ts`) seeds a Turn that Agent disposal ended and its titled marker, switches the bundle on live, and replays the continuation Turn; its model reply is authored (`recording: authored`), because the scenario checks the continuation request rather than the reply. The continuation text is model-visible: change it only together with the Model Experience section and the composition test.

</details>
