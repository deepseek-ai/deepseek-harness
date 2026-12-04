---
description: "The model-facing bash tool for users and maintainers choosing, configuring, or debugging one-shot command execution, background jobs, and sandbox escalation."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-bash

English | [中文](README.zh.md)

## Summary

`dsh-tool-bash` runs Bash commands and returns stdout, stderr, and exit markers. Each call uses a fresh shell; cwd, variables, and functions do not persist. With a job registry composed, every command is a job from its start: `run_in_background` returns the id at once, a foreground command that outlives its timeout returns the same id, and `job_output`/`job_kill` collect and stop it. Commands receive the managed `DSH_*` environment; sandbox denials can be retried once with wider `sandbox_permissions`, a `justification`, and user approval. Nonzero exits are results for the agent to interpret. Mount an executor such as `dsh-bash-local` or `dsh-bash-sandbox` with `dsh-shell-env`.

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

New commands start in the Session's current working directory. Relative `workdir` values resolve from that directory; per-call overrides and background jobs do not change it.

Load this plugin in any composition where the agent should run bash commands: it registers the `bash` tool once an executor provider and the `dsh-shell-env` registry are mounted, and stays pending until the `tools`, `shell`, `systemPrompt`, and `shellEnv` services exist.

### Minimal configuration

The common path is an executor provider, the environment registry, and this tool; add the job runtime when the agent may run commands in the background.

```yaml
- name: '@deepseek-ai/dsh-bash-local'
- name: '@deepseek-ai/dsh-shell-env'
- name: '@deepseek-ai/dsh-tool-bash'

# Optional: background jobs
- name: '@deepseek-ai/dsh-jobs-local'
- name: '@deepseek-ai/dsh-tool-jobs'
```

The config fields govern the background surface.

| Field | Default | Meaning |
|---|---|---|
| `enableRunInBackground` | `true` | Expose `run_in_background` while a job registry is composed; when `false`, forced background calls are rejected |
| `promoteOnTimeout` | `true` | Keep a foreground command that reaches its timeout running as its background job instead of killing it |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-bash) is the exhaustive source for every accepted field and its JSDoc; the generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-bash) carries the full argument schema.

### Running a command

The tool executes `bash -c <command>` and returns the combined output. Commands run in a fresh shell every call, so state never persists — pass `workdir` instead of `cd`. A non-zero exit is reported as `[exit code: N]` for the agent to interpret, not surfaced as a tool error. A `description` in active voice (5–10 words) labels the call in the UI; the schema lists it before `command` and asks the model to emit it first, without enforcing JSON member order. `timeoutMs` overrides the executor's default and cap. Output beyond the executor's stream caps is truncated to its tail, with the full output saved to a spill file whose path is reported. The description tells the agent to verify the resolved absolute target path before any delete or move and to guard variables in such paths with `${VAR:?}`.

<a id="running-long-commands-in-the-background"></a>
### Running long commands in the background

Passing `run_in_background: true` admits a job and returns its id immediately; confinement preparation may still be pending, and no background execution timeout applies. Output is empty until the process is available. Job cancellation aborts preparation and stops any process that arrives afterward; startup failure settles the admitted job as failed. The agent reads its output with `job_output` (non-blocking unless `wait: true`), lists jobs with `job_list`, and stops it with `job_kill`; a finished job notifies the owning agent in-session. Background support needs the generic job runtime (`dsh-jobs-local`) and its control tools (`dsh-tool-jobs`) mounted. The background job hands the run's non-consuming `observed` readers to the job registry as pull sources; the registry pumps them into the job's output ring at its own cadence (`pumpPollMs` on `dsh-jobs-local`), so the Web client streams live output and the model's `job_output` reads consume the same bytes through a separate cursor. A reader that throws is logged once and its stream stops; the job runs on to its own settlement. The ring is a best-effort live preview: stdout and stderr are copied per poll round, so writes the two streams made inside one poll window appear stdout first rather than in write order.

### Foreground commands as jobs

With a job registry composed, a foreground command is registered with `ctx.jobs` at its start and the call waits on that job: the command is listed, streams through `job.list` and `job.follow`, and can be stopped from the Web task list for as long as it runs. A command that finishes within the timeout returns the ordinary foreground result and its job record leaves the registry with it, so the model never sees an id. A command that outlives the timeout keeps running as the job it already was, and the call returns `[still running after <timeoutMs>ms; moved to background job <id>]`, seeded with one consuming read of the output so far — `job_output` continues exactly after it. A kill from outside the call (the human stopping the job) settles the foreground result with `[stopped: <reason>]` ahead of the signal marker, so the model reads the reason instead of a command failure; cancelling the call itself kills the job. Registration is best-effort: `promoteOnTimeout: false`, a missing job registry, or a registry that refuses the job at its start (the owner's job limit, no controller) run the command under the executor's deadline kill instead, and the `timeoutMs` parameter description advertises the hand-over only when it holds.

### Sandboxed execution and escalation

When the mounted executor confines commands (for example `dsh-bash-sandbox`), a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]` — a policy denial, not a command failure. The model may then retry the exact same command once in the same turn with `sandbox_permissions` (the narrowest wider mode that suffices) and a one-sentence `justification`; the approval prompt raised by that retry is how the user consents. Request wider access only after a real denial; a rejected escalation is final for that command. Requesting the current mode or a weaker one is a no-op: the command runs at the current mode without approval, because the sandbox never narrows a call. Without `sandbox_permissions`, `justification` may be omitted, empty, or whitespace-only; a non-empty reason without a mode is rejected. Repeating the effective mode also permits an omitted or blank reason. A different requested mode requires a non-empty reason; widening still requires approval.

<a id="running-in-a-remote-execution-environment"></a>
### Running in a remote execution environment

`bash` declares `environment: 'bound'`, so a call whose `exec.environment` names a non-local environment, such as one selected with `change_host`, runs there through `@deepseek-ai/dsh-environment` (a development dependency imported only for types; compositions that offer remote environments load it). One remote function run executes `/usr/bin/env bash -c <command>` with the null device as stdin. The working directory is `workdir` resolved against the target's `cwd`, or the daemon's working directory when the target has none; a missing directory fails as `invalid arguments: workdir "<path>" is not a directory in environment "<id>"`. The command inherits the daemon's environment variables; managed `DSH_*` variables describe the local harness and are not set. The executor's resolved `timeoutMs` and `maxOutputBytes` still apply: the command runs until it exits however much it prints, each stream keeps its last `maxOutputBytes` bytes, further bounded so the result fits the environment's `maxMessageBytes`, and the truncation notice reports `(unavailable)` because no spill file exists. A foreground call's result value and text are the same `foreground` result as a local run, including the `sandbox` facts a sandboxing composition reports. Remote calls have these limits:

- **No streaming or partial output.** Output arrives only after the command exits. A foreground command that reaches its timeout is killed, and the result is `[output truncated; full output: (unavailable)]`, `[timed out after <timeoutMs>ms]`, and `[exit code: null]`; a timeout never moves the command to a job.
- **Only the output tails return.** Output beyond the retained tails is discarded, not saved; redirect output you need in full to a file and read parts of it.
- **No PTY, POSIX only.** Commands run without a terminal; a Windows daemon fails as `REMOTE_SHELL_UNSUPPORTED`.

<a id="remote-background-commands"></a>
### Remote background commands

With a job registry composed, `run_in_background: true` on a remote call registers a job and returns `started background job <jobId>` at once; the result value's `cwd` is `workdir` joined to the target's directory. Without a registry the call fails with `background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs`, as a local call does. The job runs in the environment and directory the starting call targeted, so a later host switch, such as one made with `change_host`, does not move it. As for a local background job, no timeout applies.

The job has no output until the command exits: `job_output` reports `[status: running]` until then, and afterwards the stdout and stderr tails and `exit code: <N>`, with the dropped-output notice when a stream exceeded `maxOutputBytes` or the environment's retained tail. A signal that ends the command there settles the job `killed` with `signal: <signal>`. A failure that a foreground call reports as an error — a missing `workdir`, a Windows environment, an unreachable environment, a target that cannot confine the command — settles the job `failed` with the same message.

`job_kill` cancels the run in that environment. The job stays `stopping` until the environment confirms that every process the command started has ended, then settles `killed` with `stopped in environment "<id>"` and the kill reason. If the connection ends before that confirmation, the job settles `failed` with `the connection to environment "<id>" ended before it confirmed that the command stopped, so whether the command still runs there is unknown: <reason>`. A connection that ends while the command runs settles the job `failed` with the same detail, which then says the connection `ended before the command finished`. An environment daemon that cannot confirm a stop fails the job with its `ENVIRONMENT_PROTOCOL_UNSUPPORTED` message before the command starts.

<a id="remote-confinement"></a>
### Remote confinement

The sandbox policy `ctx.sandboxPolicy` resolves for this call travels with it as the run's `sandbox` option, so the target machine enforces the same file effects a local run under that policy would leave to this host — with `bwrap` on Linux in this version. Only the mode and a workspace root are sent. The root is the call's directory on that machine (`exec.environment.cwd`, else the environment's default directory), never this host's Session directory, because a confined mode compares the root against paths on the machine that enforces it. Explicit `additionalWritableRoots` are not sent: they are directories this host granted, and a path of the same name on the other machine is a different directory. `danger-full-access` reaches the target as a policy too, and a composition that mounts no sandbox policy sends none, which already means the access `danger-full-access` grants.

A target that cannot confine a command under a confined policy fails the call with `SANDBOX_UNAVAILABLE` before the command runs there; this tool never retries the command unconfined. When the composition advertises escalation, the failure keeps its class and code and ends with `[sandbox: no confined mode can run commands in this environment — retry this exact command once with sandbox_permissions: danger-full-access + justification; the approval prompt asks the user]`, because every confined mode needs the runner that is missing or failing there. The result reports the sandbox facts the target observed — `mode`, `enforcement`, and `denied` — rather than facts recomputed here, and marks them `remote: true`. A denial means the command ran and was blocked, and renders the same `[sandbox: file access denied under <mode> mode]` marker and escalation hint a local run produces. A call that times out before the target answers reports the mode it sent and no denial.

A remote call escalates as a local one does: `sandbox_permissions` and `justification` ask through `ctx.approval` on this host before the call runs there, and only the call that asked runs under the granted mode there. The prompt names the environment and the directory the call runs in — `Allow this operation on <environment> in <directory> with <mode> permissions: <justification>` — and the logged approval reason reads `escalate sandbox to <mode> on <environment> in <directory>: <justification>`. Granting `danger-full-access` is the way to run a command on a target with no usable sandbox runner.

`dsh-tool-bash-persistent`, `dsh-tool-pwsh`, and `dsh-tool-pwsh-persistent` stay local-only: their calls in a non-local environment fail as `ENVIRONMENT_UNSUPPORTED` before policy. Persistent shells keep a local process between calls, and PowerShell executors run local programs.

### What can go wrong

A composition with no executor provider never activates the tool. Background calls without the job runtime fail with `background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs`, and `sandbox_permissions` or `justification` without a sandboxing executor fails with `invalid arguments: sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)`. `enableRunInBackground: false` removes the parameter and rejects a forced background call at execution time.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Structured foreground and background results expose `cwd`, the executor-resolved launch directory. Persisted presentation metadata carries the same value so settled cards retain the directory used by that call. A command’s own `cd` does not change this launch value; native result text remains stdout, stderr, and status markers.

This section explains the design decisions behind the tool and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **Model-facing consumer of the shell seam.** The tool is the Consumer role of the bash capability: it registers the `bash` schema, renders results, and resolves per-call policy, while the executor seam owns process mechanics.
- **Request from named args only.** The tool never exposes `stdin`, `env`, or `stdoutMaxBytes`; it builds each request from command/workdir/timeout/signal fields plus the registry-collected `dshEnv`, so model-supplied keys cannot replace managed values.
- **Non-zero exits are reported, not errored.** Only infrastructure failures (spawn errors, aborts) surface as tool errors; the model interprets exit codes and markers.
- **Every local command belongs to the job runtime when one is composed.** A call registers its process handle with `ctx.jobs` as it starts, whether the model asked for the background or the tool waits on it; ids, ownership, completion notices, and disposal are the runtime's, and this tool only maps bash exit and sandbox facts into job output. A remote call joins the runtime only with `run_in_background`. Without a registry the tool is foreground-only, and it swaps between the two registrations as the registry comes and goes.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: tool registration, prompt section, arg validation, escalation, request assembly |
| [`src/background.ts`](src/background.ts) | Own asynchronous shell preparation, map process settlement onto job outcomes, and render a ring read as a process read |
| [`src/render.ts`](src/render.ts) | Model-facing result text: streams, markers, truncation notices |
| [`src/environment.ts`](src/environment.ts) | Calls that target a non-local execution environment: the policy the run carries, the remote function, timeout, outcome mapping, and the background job producer |

### Request resolution

The tool resolves the workdir before `ctx.shell.resolve()` runs: an explicit relative `workdir` is resolved against the Session's current directory, independently of the sandbox permission root. Sandbox policy resolves per call through `ctx.sandboxPolicy`; an escalation request goes through `ctx.approval` before anything executes, and the tool fails at load if the executor confines but no policy service is mounted. A remote call reuses that same resolution rather than deriving a mode of its own: the mode it resolves is the mode its target host enforces.

### Rendering story

The result text is stdout, then a marked `[stderr]` section, then conditional markers: truncation notice, sandbox denial (plus the same-turn escalation hint when the composition advertises escalation), timeout, signal, and exit code — each on its own line. The exit marker doubles as the UI card's exit-status pill: the shared `parseExitStatus` from `dsh-shell` consumes it from the output body, so replay shows the pill without duplicating the marker.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shell family to the executor seam, the job runtime, and the decision notes behind the behavior.

- [shell package map](../README.md) — the bash capability family and its roles.
- [Bash executor subsystem](../../../docs/subsystems/shell.md) — request/spec vocabulary, results, and background processes.
- [shell-env](../shell-env/README.md) — the managed `DSH_*` environment every call receives.
- [tool-jobs](../../jobs/tool-jobs/README.md) — `job_output`, `job_list`, and `job_kill` controls for background runs.
- [historical sandbox Agent Note](../../../.agents/notes/archived/feature/2026-07-06-sandbox.md) — escalation and mode-switching rationale.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-bash) — the exact `bash` argument schema.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-bash) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

Every request in this plugin's registration scope contains the bash guidance below at first-party order 1000. The policy owner contributes current sandbox state through its cache-safe runtime context rather than changing this section. Scoped tool restrictions can hide the schema without removing this independently registered section.

##### Bash guidance

```markdown
Check the [exit code: N] marker on every bash result; investigate failures before moving on.
```

#### Token effect

Small fixed input cost per request while the plugin is active, unchanged by sandbox mode or mode switches.

#### KV Cache effect

Prefix-stable while the registration scope and prompt text are unchanged. Plugin activation or disposal may invalidate reuse from this prompt section; sandbox mode switches do not.

### Tool schemas

#### What the model sees

The model sees the generated [`bash` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-bash). `run_in_background` appears only when this producer enables it and a job registry is composed; `sandbox_permissions` and `justification` appear only when the mounted executor advertises sandboxing; the justification asks the model to use the language of the current user request. Agent-scoped tool restrictions can remove the definition for that agent.

#### Token effect

Fixed schema cost on every request where the tools are visible; sandbox support adds the escalation fields and its conditional description paragraph.

#### KV Cache effect

Prefix-stable while visibility, background support, and executor sandbox capabilities are unchanged. A restriction, config change, or executor change may invalidate reuse from the first changed tool definition.

### Foreground result

#### What the model sees

The renderer emits the data-dependent stdout tail, then optional `[stderr]` and the stderr tail. With no output it emits exactly `(no output)`. Conditional lines are exactly `[output truncated; full output: <path-or-(unavailable)>]`, `[sandbox: file access denied under <mode> mode]`, `[timed out after <timeoutMs>ms]`, `[stopped: <reason>]`, `[killed by signal: <signal>]`, and `[exit code: <exitCode>]`; the sandbox escalation and runner-failure lines are quoted in [`dsh-bash-sandbox`](../bash-sandbox/README.md). The structured `sandbox` field carries `mode`, `denied`, `enforcement`, `runnerFailed`, and — for a call that ran in an execution environment — `remote: true`, which marks facts that target machine reported. A confined remote call renders the same denial marker and escalation hint.

#### Token effect

Zero result tokens before a call. Output is bounded per stream, while each emitted line remains in history until compaction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Background job context and results

#### What the model sees

Start returns exactly `started background job <jobId>`. This producer supplies incremental process output, optional `[some output was dropped from memory; full output: <paths-or-(unavailable)>]`, sandbox facts, and terminal detail such as `exit code: <exitCode>` or `signal: <signal>` to the generic job runtime. A remote job supplies its output once the command exits, and its stop and lost-connection details are quoted under Remote background commands. [`dsh-tool-jobs`](../../jobs/tool-jobs/README.md) owns the visible status line, completion notice, listing, and cancellation response.

#### Token effect

The start acknowledgement is small and retained; collected output is data-dependent and bounded by the executor's stream buffers. Consuming reads do not repeat prior output.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Tool errors

#### What the model sees

Validation and policy failures are normalized as `Error: <message>`. This package's stable messages are `invalid arguments: invalid command: expected a non-empty string`, `invalid arguments: invalid description: expected a non-empty string`, `invalid arguments: invalid timeoutMs: expected a positive number, got <value>`, the escalation pairing failures, `invalid arguments: run_in_background is disabled for this deployment (enableRunInBackground: false)`, `background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs`, `invalid arguments: sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)`, the approval availability/rejection/cancellation variants, the remote-environment messages listed under Running in a remote execution environment, `environment "<id>" is unavailable: no execution environment registry is loaded`, and `tool call aborted`. Each failure also records `error.name` and `error.code` on `tool/result`: argument violations, including `sandbox_permissions`, `justification`, or `run_in_background` when the schema does not advertise them, are `ToolArgsError` (`INVALID_ARGS`, message prefix `invalid arguments: `), escalation failures are `SandboxEscalationError` (`SANDBOX_ESCALATION_INVALID_ARGUMENT`, `_UNAVAILABLE`, `_REJECTED`, `_CANCELLED`), a missing job runtime is `ToolContextUnavailableError` (`TOOL_CONTEXT_UNAVAILABLE`), a remote call without an environment registry is `EnvironmentUnavailableError` (`ENVIRONMENT_UNAVAILABLE`), a remote call on a Windows environment is `HarnessError` (`REMOTE_SHELL_UNSUPPORTED`), and an environment that cannot enforce the resolved policy fails the call with its own `SANDBOX_UNAVAILABLE`, environment failures such as `ENVIRONMENT_UNREACHABLE` or `ENVIRONMENT_OUTCOME_UNKNOWN` pass through unchanged, and cancellation is `AbortError` (`ABORTED`). A launch or preparation failure keeps the class and code it was thrown with, such as `SandboxUnavailableError` or `SandboxPreparationError`, whether the call waited on a job or not; a platform spawn error, recognized by its errno `code`, becomes `SubprocessError` (`SUBPROCESS_SPAWN_NOT_FOUND` for `ENOENT`, otherwise `SUBPROCESS_SPAWN_FAILED`), even when it settles after the call was cancelled.

#### Token effect

Only the failing call adds these retained tokens; a rejected escalation does not add command output because the command does not run.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the tool is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **Replay exit pills parse from result text** — output whose final line happens to be exactly `[exit code: N]` / `[killed by signal: …]` shows a wrong pill on session replay and loses that line from the card body, because the parse treats it as the marker it consumes; a display-only known residual.
- **The `bash` tool opts out of `timeout-policy` budgets** — it keeps the executor-owned `BASH_TIMEOUT` path, per [the tool-call timeout-policy Agent Note](../../../.agents/notes/implemented/architecture/2026-07-07-tool-call-timeout-policy.md).
- **Background processes have no executor timeout** — callers must use `job_kill`, or rely on owner/service disposal, when work no longer matters; a foreground command registered as a job has none either, since its timeout bounds only the wait.
- **Remote commands return output only after they exit** — the environment's `exec` has no output stream, so a remote background job shows no output until its command exits, and a remote foreground call reports no output from a timed-out command and never moves it to a job; see [Running in a remote execution environment](#running-in-a-remote-execution-environment).
- **A remote job's stop needs its connection** — `killed` is reported only once the environment confirms that the command's processes ended; a connection lost first settles the job `failed` with its state unknown, and nothing on this host retries the stop or checks that host again.
- **Remote confinement is the target machine's job** — this tool sends the policy and reports what the target observed; the mechanisms that enforce it there are the environment daemon's (bubblewrap on Linux in this version). A target that cannot enforce a confined mode fails the call with `SANDBOX_UNAVAILABLE`, so no mode is ever applied as a weaker one.
- **Remote confinement grants the remote workspace only** — explicit `additionalWritableRoots` are not sent with a remote call: they are directories this host granted, and the machine that enforces the policy has no such directory. A remote `workspace-write` call writes under its target directory and the target's own temp areas only.
- **A timed-out remote call reports no denial** — the target returns output only when the command exits, so a killed call reports the mode it sent with `denied: false` rather than the effects the command may have attempted.
- **The job list shows every foreground command while it runs** — a settled one leaves with its result, but the Web task list does not yet mark which running rows a tool call is still waiting on.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
