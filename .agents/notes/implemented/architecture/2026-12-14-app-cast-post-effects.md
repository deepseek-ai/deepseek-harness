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

One local round trip lets the Host plan motion and dispatch from the renderer’s current pose and scale. Swift and C# share the same rules. The preview uses those milestones to draw its own pointer without receiving native keyframes.
