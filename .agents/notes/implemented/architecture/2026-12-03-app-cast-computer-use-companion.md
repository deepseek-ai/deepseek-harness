# Agent Note: Application previews capture as a companion of the Computer Use helper application

Status: implemented

English | [中文](2026-12-03-app-cast-computer-use-companion.zh.md)

## Problem

[Application casting](../../../../packages/experimental/app-cast/README.md) captures each preview with its own native helper. macOS attributes screen capture to the responsible process of the capturing process: a helper started by DSH Desktop captures under Desktop's grant, or under the terminal's in a source checkout. Desktop never asks for Screen Recording, a locally packaged build is ad-hoc signed and loses the grant on every repackage, and a person who uses Computer Use already granted Screen Recording to `DSH Computer Use.app` for screenshots. Previews would have asked the same person for the same permission a second time, on an application that cannot keep it.

## Decision

The Computer Use helper application starts the capture helper as its companion. The control protocol gains one private request, `spawnCompanion`: the helper connects a Unix socket the Host listens on and starts the Host-supplied executable as its own child with that connection as standard input and output. The responsible process of the child is the helper application, so the grant Computer Use holds covers the capture, and the helper application's permission page remains the single owner of that grant's state, request and settings navigation.

- **The capture code stays in app-cast.** The helper is built, packaged and signed with Desktop as before, on both platforms, and speaks the same JSON-lines protocol whether Desktop or the Computer Use helper started it. Only who starts it differs: `@deepseek-ai/dsh-cua` declares the optional `cuaCompanionLauncher` service, `@deepseek-ai/dsh-cua-macos` provides it, and app-cast starts the helper directly where no provider offers it, which is Windows.
- **Computer Use stays independent of app-cast.** `spawnCompanion` knows nothing about capture; with the app-cast row switched off it is never sent.
- **A separate process, not the control process.** A capture fault cannot take down the process that releases held input and serves consent.
- **The helper admits only its own team's code.** A release helper runs an executable signed by the same team; an ad-hoc signed source build, which has no team, runs any validly signed executable. The socket is reachable by any same-user process, exactly as the control socket is, so this rule states what the helper will run rather than defending against that user.
- **The hold outlives the request.** The control connection that started a companion stays open until the companion's connection closes, so the helper application keeps running and responsible for the companion rather than exiting with its last client while the child still captures.

## Alternatives considered

**Move the capture engine into the helper application as a second connection role.** One grant as well, but the Computer Use native package takes on ScreenCaptureKit streaming, Metal, the frame-forwarding producer SDK and its license, a second protocol and socket, and a helper publication for every capture change; `cuaWindowStreams` added capture semantics to the CUA service surface for one consumer.

**Load the capture engine into the helper process as a dynamic library.** The helper application runs with the hardened runtime, so loading a library signed by another identity needs library validation disabled in a process that holds the Accessibility grant, and a capture fault would take down the control process.

**Keep the Desktop helper and request the grant from it.** Fixes only the first run: the grant still lands on Desktop or the launching terminal, still disappears with each ad-hoc repackage, and still asks the same person twice.

## Consequences

One grant covers screenshots and previews. The helper application's generation digest, publication and notarization are untouched by capture changes; the capture helper changes with Desktop. A grant that macOS has not given reports `permission-denied` from the companion, which the preview shows with a shortcut to the Computer Use permission page.

A companion inherits the helper application's attribution only while that application runs. The hold keeps it running while a companion is connected; a helper replaced underneath a running companion leaves the capture already started running and the next preview under the new instance.

The verification that matters is a real machine: a companion started by the signed helper application captures under its grant with none on Desktop, and the team-signature rule admits the packaged helper. Those runs belong to the pull request's test record rather than to this note.
