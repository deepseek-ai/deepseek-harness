# Agent Note: Render preview effects in their owning Client plugins

Status: implemented

English | [中文](2026-12-14-app-cast-post-effects.zh.md)

## Problem

Application previews capture window contents. The virtual pointer is drawn in a separate native window. Capturing that window adds work even for a stationary pointer when its glow animates. A preview also needs to follow a transient that moves independently of its document.

## Decision

[Application cast](../../../../packages/computer-use/app-cast/README.md) owns one video per document and the keyed `app-cast.overlay` slot above it. Each optional plugin supplies a Host snapshot and a matching Client component. The animator reports motion and placement changes for a watched Session. Changes to geometry preserve action identity. Drawing never delays input dispatch.

## Alternatives considered

**Capture a second window.** This reproduces native pixels, but adds capture and texture synchronization even when most pixels are transparent.

**Draw the pointer in the capture plugin.** This couples capture to each gesture and duplicates the animation plugin's knowledge of motion preferences.

## Consequences

The desktop and preview plan their animations independently. The native animator plays immediately after cooldown and answers at dispatch without a round trip for keyframes. The preview follows the reported positions and travel duration. CSS animates the pointer at the browser’s refresh cadence independently of the video capture rate.
