# Agent Note: Windows window activity and per-action input gaps

Status: implemented

English | [中文](2026-12-04-windows-cua-window-input-gaps.zh.md)

## Problem

An observed window can change because another Agent operates it or someone clicks or scrolls in it. A separate decision is whether an action can interrupt the desktop now: showing a window, foregrounding an application and sending system input have different costs.

## Decision

Windows showing a window without requesting foreground activation does not require an idle desktop, so its input policy defaults to `off`. This omits input sampling and the admission deadline while retaining normal desktop serialization; a zero wait budget would instead refuse an occupied queue.

Window activity produces a system reminder at the next naturally scheduled model step, without interrupting the current program. The Windows provider owns its listeners through the existing `CuaBackend.windowRead` callback. Its shared native helper records successful peer dispatches and passive external clicks or wheel input for authorized observations. Observation starts before capture or accessibility traversal, rolls back failed first reads, and preserves an older delivered observation when a refresh fails. A delivered notice disarms the window until a new read or the observer's own action. The Host rechecks cached consent; history queries bypass the desktop queue. The [README](../../../../packages/experimental/cua-windows/README.md#interaction-rules) owns configuration and model-visible behavior.

Windows observes clicks and wheels through a dedicated-thread `WH_MOUSE_LL` callback while windows are armed. It uses the event point, foreground-thread mouse capture and the configured wheel routing mode to identify a root HWND, then matches its process. The legacy hybrid wheel route is omitted because it has no unambiguous cross-process target. The callback retains only target, source and time, and never blocks or changes input. [Mouse hook](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelmouseproc), [event metadata](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-msllhookstruct), [wheel routing](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-systemparametersinfow).

Admission uses a separate Raw Input receiver with keyboard and all-input clocks. The helper stamps SendInput and cleanup events with a 32-bit tag. Only a matching tag with no device handle is excluded; a real device takes precedence. `GetLastInputInfo` seeds both clocks once at startup. Its unknown input type conservatively affects both scopes until the required quiet interval passes. [Raw Input registration](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerrawinputdevices), [device identity](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-rawinputheader), [startup clock](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo).

The native `findGap` checks immediately, at the configured quiet interval and at the deadline. Queue time consumes the same budget. Each attempt releases the queue before sleeping, and validates input and the target before the first desktop effect. Delayed checks must establish that the gap already existed at the deadline. Once an action starts, later input affects only the next action; cancellation still releases held input. Windows typing, paste and scrolling use the system-input policy, and launch uses the activation policy because it can foreground an application.

## Alternatives considered

**A fixed Host backoff and desktop-wide history notices.** One delay cannot express the different interruption costs or find an earlier gap. A desktop timestamp cannot establish that an observed window changed. Native per-action admission and separately attributed window reminders keep those decisions independent.

**Query GetLastInputInfo for every operation.** It cannot distinguish keyboard from pointer activity or identify the sender. SendInput can supply its event timestamp, so a session idle query alone cannot exclude helper input.

**Discard every empty-device event or ignore input immediately after an Agent action.** Precision touchpads may have no device handle, and a user can type immediately after an Agent. IMEs and remote input may derive untagged events; these conservatively count as external input. Chromium's [tagging change](https://github.com/chromium/chromium/commit/aec6b0749859289ed90c653883ad6ba24684c92c) and [follow-up](https://github.com/chromium/chromium/commit/ccbc6cacb39a9849d67be95fba5efd7a68c7fc39) document this limitation.

## Consequences

Input clocks cover the interactive Windows session. Unmarked automation can delay dispatch; application-posted window messages do not establish hardware input. Window notices infer routing before delivery, so application forwarding or later hooks can change the actual recipient. Windows can silently remove a slow low-level hook; input protection remains independent of that optional observation. Physical keyboards, mice, precision touchpads, IMEs and RDP require separate acceptance beyond the real SendInput fixture. Controlled-clock tests cover deadlines and cancellation; desktop tests cover tagged input, per-action scopes, configured overrides and both reminder sources.
