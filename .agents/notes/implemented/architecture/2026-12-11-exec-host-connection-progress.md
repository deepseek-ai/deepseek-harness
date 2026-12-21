# Agent Note: Execution-host connection progress

Status: implemented

English | [中文](2026-12-11-exec-host-connection-progress.zh.md)

## Problem

Opening an execution host can take a long time: a transport may install Node, install the daemon and ripgrep, and authenticate a fresh daemon. The directory browser showed only a loading label, and a failure collapsed to one localized sentence while the underlying bootstrap error stayed on the Remote failure. The wait had no stage feedback, no diagnostics and no way to stop the attempt. The environment architecture did not expose connection lifetime to clients beyond the final Remote answer.

## Decision

The [execution-host registry](../../../../packages/experimental/exec-host/README.md) delivers the progress of an open to the calls that wait for it. `capabilities(handle, { signal, progress })` accepts a reporter with `stage(stage)` and `log(level, message)`; the registry keeps it with the waiting call, beside the call's `confirm` callback, and hands the transport one reporter as `ExecHostOpenContext.progress` that forwards each report to every call still waiting; a call that joins an open in flight first receives the stage the open is in. A stage report says that the open entered `connect`, `platform`, `node`, `daemon`, `ripgrep` or `start`; the next stage or the settlement of the open ends it. The registry reports `start` itself, clips each line to 2000 UTF-16 code units without splitting a surrogate pair, and reports the error message of a failed open as the last line.

The [SSH provider](../../../../packages/experimental/exec-host-ssh/README.md) reports the stage before each bootstrap phase starts. Diagnostic lines name the resolved destination, the detected target, the Node and `rg` used from the destination's `PATH`, the cache or download/upload path, installed paths and failure causes. A nonfatal ripgrep failure logs a warning while the connection succeeds.

The [execution-host option](../../../../packages/experimental/client-ui-exec-host/README.md) opens the host through a new stream method, `execHostOption.connect(handle, signal)`, and renders the directory browser only after the stream ends. The method passes a reporter to `capabilities()`, yields each stage and line in order, and ends when the connection is open; a failure ends the stream with the same coded Remote error a unary call would report. The option keeps one attempt as its own state: the last stage and at most 200 lines. A dialog appears only after a short delay, so a connection that is already open goes straight to the browser; it shows the current stage over a bar that fills by the stage's position in the fixed order, and the log in the shared code card, which copies it. Failure replaces the stage and bar with the localized reason and Retry; Cancel aborts the Remote call, and its transport work once no other call waits for the same open.

The UI renders stage labels and recovery copy from locale dictionaries. Log lines are Host-produced diagnostics and may contain paths and error text; a warning or error line starts with its level. They are shown only in the connection dialog, not written to the Session log or sent to the model.

## Alternatives considered

**A forwarded Host event.** The registry could emit an `exec-hosts/progress` Cordis event for every open and the API remotes allowlist could forward it to every Client. The Client then has to attribute events to its own request: an attempt identity, a store shared by all Sessions, and rules for an attempt that another caller started, a copy connection on the same handle, or a page that missed the first event. It also makes a release package name an experimental one and needs a Client-safe export of the event types. A reporter that travels with the waiting call has none of these: the registry already knows which calls wait for an open.

**Progress on the directory read.** Streaming progress from `listDirectories` would make the directory listing consume progress frames and tie connection lifetime to one read. A separate `connect` lets the connection finish, or fail with its own dialog, before the browser opens.

**Poll a Host-side status Remote method while connecting.** Polling adds latency, races with connection completion, and needs the Host to retain snapshots for every client.

**Render the progress into the shared directory browser dialog.** That dialog is generic and locale-owned by its package; adding connection state and logs there couples two packages and affects every directory flow. The option owns the connection dialog and opens the existing browser after connection.

**Report a status and detail for every stage.** A stage report that also carried `running`, `done`, `skipped` or `failed` and a detail string let the dialog draw a checklist of all six stages. The checklist repeated what the current stage, the bar and the log already state, and every provider phase needed a wrapper that reported its end on each exit path. The log carries versions, paths and causes.

**Only raise bootstrap timeouts.** A larger budget can make a slow destination succeed, but it leaves the wait opaque and still fails where the bounded Remote deadline ends. Progress and diagnostics address the user-visible wait; timeouts remain deployment configuration.

## Consequences

The registry calls a reporter inside the transport's own reports, so it logs a reporter that throws instead of letting one call fail the open that others share. Progress reaches only callers that ask for it, so runs and file copies that open a connection report to nobody. A call that joins an open in flight starts with its current stage and none of its earlier lines, and one that finds the connection open sees nothing. The stage names are those of the transports in this release; the option's types repeat them, and its Host half stops compiling when the registry adds one the dialog does not know.

The connection dialog exposes technical diagnostics that the previous UI hid, including URLs, paths and raw errors, which helps recovery but makes the dialog part of the debugging surface. It has no byte-level progress, so a long download keeps the current stage active until the phase ends. A fast failure still opens the dialog immediately, while a fast success does not show one.

## Testing

Registry tests assert the reports a waiting call receives, a call that joins or leaves an open in flight, a reporter that throws, the failure line and surrogate-safe clipping. A provider loader composition test pins the stage order and the warning log of a nonfatal ripgrep failure. Host tests of the option cover the stream's items, its end and its coded failures; Client tests cover the dialog states, focus changes, a replaced or cancelled attempt and the log bound; the Web e2e golden-compares the localized failure notice and asserts the log card.
