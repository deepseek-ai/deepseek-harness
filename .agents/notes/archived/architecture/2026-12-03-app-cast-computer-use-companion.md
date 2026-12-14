# Agent Note: Application previews capture as a companion of the Computer Use helper application

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-03-app-cast-computer-use-companion.zh.md)

## Problem

[Application casting](../../../../packages/computer-use/app-cast/README.md) captures each preview with its own native helper. macOS attributes screen capture to the responsible process of the capturing process: a helper started by DSH Desktop captures under Desktop's grant, or under the terminal's in a source checkout. Desktop never asks for Screen Recording, a locally packaged build is ad-hoc signed and loses the grant on every repackage, and a person who uses Computer Use already granted Screen Recording to `DSH Computer Use.app` for screenshots. Previews would have asked the same person for the same permission a second time, on an application that cannot keep it.

## Decision

The private `startCompanion` request accepts the kind `app-cast` and a listening Unix socket. The Computer Use helper application connects the socket, starts its bundled capture companion with the connection as standard input and output, and acknowledges readiness. macOS attributes capture to the helper application, whose permission page owns the Screen Recording grant.

- **Capture belongs to app-cast.** Both platforms use the app-cast executable and its JSON-lines protocol. Windows starts it directly. On macOS, app-cast uses the optional `cuaCompanionLauncher` service declared by `@deepseek-ai/dsh-cua` and provided by `@deepseek-ai/dsh-cua-macos`.
- **A separate process, not the control process.** A capture fault cannot take down the process that releases held input and serves consent.
- **The application selects the executable.** Its signed bundle contains the companion at a fixed path, including in development builds. The helper checks its signature and, when team-signed, requires the same team.
- **The connection owns the child.** The Host holds its control connection while the companion streams. Closing that connection stops and reaps the child.

## Alternatives considered

**Move the capture engine into the helper application as a second connection role.** One grant as well, but the Computer Use native package takes on ScreenCaptureKit streaming, Metal, the frame-forwarding producer SDK and its license, a second protocol and socket, and a helper publication for every capture change; `cuaWindowStreams` added capture semantics to the CUA service surface for one consumer.

**Load the capture engine into the helper process as a dynamic library.** The helper application runs with the hardened runtime, so loading a library signed by another identity needs library validation disabled in a process that holds the Accessibility grant, and a capture fault would take down the control process.

**Keep the Desktop helper and request the grant from it.** Fixes only the first run: the grant still lands on Desktop or the launching terminal, still disappears with each ad-hoc repackage, and still asks the same person twice.

## Consequences

One grant covers screenshots and previews. The macOS bundle generation and its notarized release include the app-cast executable. A grant that macOS has not given reports `permission-denied` from the companion, which the preview shows with a shortcut to the Computer Use permission page.

A companion inherits the helper application's attribution only while that application runs. The hold keeps it running while a companion is connected; a helper replaced underneath a running companion leaves the capture already started running and the next preview under the new instance.

The verification that matters is a real machine: a companion started by the signed helper application captures under its grant with none on Desktop, and the team-signature rule admits the packaged helper. Those runs belong to the pull request's test record rather than to this note.
