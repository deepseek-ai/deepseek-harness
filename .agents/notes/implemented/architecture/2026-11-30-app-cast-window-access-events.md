# Agent Note: Application previews follow CUA window access events without capture leases

Status: implemented

English | [中文](2026-11-30-app-cast-window-access-events.zh.md)

## Problem

[Application casting](../../../../packages/experimental/app-cast/README.md) shows Desktop users the windows that their Session's Agent operates through CUA. It needs to know which window an operation addressed and while that operation runs, to stop previews after inactivity, when the Agent is disposed and when the user revokes the application, and to avoid showing an unrelated window after a window identifier is reused. CUA enforces [application consent](2026-09-26-cua-application-consent.md) on every observation and input that the model requests. The open question is whether a preview is such an observation, so that CUA must authorize each capture and withdraw it on revocation, or only a presentation of what consented operations already reach.

## Decision

A preview is presentation for the person at the computer, not an observation by the model. Desktop and a Web client served on localhost belong to the same local user and share one threat model; CUA consent protects that user's applications from the model, not from that user. Preview frames travel only through [frame forwarding](../../../../packages/experimental/frame-forwarding/README.md) to the renderer; they never enter model context, are not stored, and cannot dispatch input. A preview therefore needs no authorization of its own: it shows windows that a consented operation has just addressed.

CUA announces those operations and nothing more. During an open turn, each operation whose arguments name an application handle and a window emits `cua/window-access` after application consent admits it and before native dispatch. The event carries the Session, the window identifier, the application identity, the application name that consent decision showed, and a promise that resolves when the native operation ends. Saving a revocation emits `cua/app-revoked` once for each revoked application identity. Each listener is called separately; a listener failure is logged and cannot affect the operation or the revocation. CUA keeps no record of listeners or previews and issues no capture resource.

app-cast owns the preview policy: deduplication by application identity and window, the busy state taken from the completion promise, eviction and dismissal. It stops a capture when the document's last operation has been idle for `idleTimeoutMs`, when `turnEndTimeoutMs` has passed after a turn end, on `agent/disposed`, on `cua/app-revoked` for the captured application, at the end of the viewing connection, on dismissal and on source loss. While the Computer use preference `blockPreview` is set, it stops every capture and starts none. Its native helper receives only the window identifier. When capture starts, the helper reads the window's owning process from the operating system, through ScreenCaptureKit on macOS and through `GetWindowThreadProcessId` on Windows, and returns the application name, title and size to the Host. The helper keeps no process start time: capture stops when the window closes or a different process owns its identifier.

## Alternatives considered

**Make CUA the capture authority.** A Host service published window accesses and issued revocable capture leases. Resolving a lease rechecked the application grant and asked the platform helper, through a Host-only native method on both platforms, for the window's process identity. A lease ended with the turn, the Agent, the native connection and the grant, and revocation waited for every lease, including leases held by other Hosts sharing the profile, through lock files in the profile directory. This closed the identifier-reuse interval and stopped previews in other Hosts at once. It also added a third CUA Host service, a native protocol method on both helpers, a request-ordering exception in the native client and a file lock and watcher per capture, and it coupled a presentation feature to the consent store to guard an image that already belongs to the user it would guard against.

**Fold the lease operations into `ctx.cuaAccess`.** This removes the service name but keeps the whole lease mechanism and mixes per-Agent execution state into the permission Remote.

**Observe tool results.** Reading `tools/result` needs no CUA change. Tool arguments carry a connection-scoped application handle rather than the application identity, so revocation cannot be matched. Results arrive only after the operation, so previews would open late and could not show the busy state. The listener would also depend on the model-facing argument schema, including `cua` calls nested in programs.

**Carry process identity and window metadata in the event.** CUA would read the owning process, title and bounds for every window operation, most of which have no preview, and the helper must resolve the window again when capture starts because the event can be older than the capture.

## Consequences

CUA exposes two events for previews. app-cast depends on CUA for those event types and, on macOS, on the provider's `cuaCompanionLauncher` that starts its capture helper under the helper application ([later note](2026-12-03-app-cast-computer-use-companion.md)). The cost is two gaps that capture leases closed. A revocation saved by another Host sharing the profile does not reach this Host's previews; idle expiry still applies. Between the event and the start of capture, nothing checks the window identifier against the application: if the window closes and the operating system reuses its identifier in that interval, the preview shows the window that now holds it until capture stops. A closed native connection no longer ends previews. Preview capture runs under the Screen Recording grant of the application responsible for the helper, which on macOS is the Computer Use helper application.

The decision holds only while previews stay with the local user. If previews are sent to another computer or person, for example through remote access or shared sessions, or become available to a model, preview capture needs its own authorization decision and this note must be revisited.

CUA provider specs cover the emission conditions, the completion promise including failed operations, listener failures and revocation events. app-cast Host specs cover each stop condition and the helper's start result. The SDK `cua-run-code` scenario records the window accesses of a recorded program, and the Windows native test resolves a test window from its HWND and reports `window-not-found` once that window is destroyed.
