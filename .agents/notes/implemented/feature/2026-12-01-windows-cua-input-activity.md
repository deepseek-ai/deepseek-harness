# Agent Note: Distinguish Windows desktop input from CUA window activity

Status: implemented

English | [中文](2026-12-01-windows-cua-input-activity.zh.md)

## Problem

A screenshot can go stale when another Agent operates the same window. System input can also interrupt someone working in a different application. These observations require different owners and different scopes.

## Decision

The shared Windows helper knows which connection dispatched an action and which HWND and process received it. It records the latest successful peer dispatch for each reader. The Host checks the reader’s cached grant before reporting a window and receipt on its next model step. Desktop input has no application attribution.

A message-only window on a dedicated thread receives Raw Input for the session’s keyboards and mice. The helper stamps its own keyboard, pointer and cleanup events with a 32-bit tag. The receiver examines only the device handle, event class and source tag, and retains one event timestamp. A real device takes precedence over a coincident tag. Input from assistive software also gives the user priority. [Raw Input registration](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerrawinputdevices) and [the RAWINPUTHEADER device field](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-rawinputheader) describe delivery and device identity.

Before the first desktop effect, the helper refuses recent input and releases its dispatch slot. The Host waits once outside the application and clipboard locks, then rechecks consent and asks the helper to resolve the target again. Cancellation ends the wait. A continuing conflict produces a typed failure before clipboard publication, focus changes or input. Reads and releases can use the slot while another connection waits. The [provider README](../../../../packages/experimental/cua-windows/README.md#interaction-rules) owns the timing and notice settings.

## Alternatives considered

**Query the session idle clock for every operation.** Windows accepts timestamps supplied by SendInput. The helper uses GetLastInputInfo once at startup to cover activity before registration. Its source is unknown, so the historical notice describes input on the PC. [GetLastInputInfo](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo)

**Discard events with an empty device handle, or ignore all input just after dispatch.** Precision touchpads may have no device handle. A user can also type immediately after the Agent. Chromium used an injection tag for remote input and later broadened its filter because IMEs and remote touch can synthesize additional untagged input. Here, such input gives desktop users priority. [Tagging change](https://github.com/chromium/chromium/commit/aec6b0749859289ed90c653883ad6ba24684c92c) and [follow-up](https://github.com/chromium/chromium/commit/ccbc6cacb39a9849d67be95fba5efd7a68c7fc39)

## Consequences

The input time applies to the interactive Windows session. Other software’s unmarked events can cause a wait. An application posting its own window messages does not establish hardware input. The source tag is an attribution aid. Verify tag propagation for keys, Unicode typing, pointer movement and clicks on a Windows desktop, followed immediately by physical input from another device.
