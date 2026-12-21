# Agent Note: Which held button owns a macOS window drag

Status: implemented

English | [中文](2026-12-21-macos-window-drag-owner.zh.md)

## Problem

Two connections can hold different buttons in one window. A window-directed `mouseMove` with `moveBy: true` names no button, but a macOS drag event needs one button, one press point and one event number.

## Decision

Keep the current order in [HeldInputs.moveWindow](../../../../packages/computer-use/cua-macos/native/Sources/CuaNative/HeldInputs.swift). The earliest button still held for that process and window determines the drag. Only the connection and application handle that pressed it can send the drag. Another caller gets `INPUT_BUSY` even if it holds a different button in that window.

## Alternatives considered

**Prefer the caller’s own button.** Two connections could then alternate drag events for different presses in the same window while both buttons remain down. The selected button would depend on which connection sent each move.

**Refuse a second button at press time.** This would also prevent combinations that only need overlapping button presses.

## Consequences

A later press cannot redirect an existing drag. Its owner must wait for the earlier button to be released before dragging with the later one. Reconsider this order if a caller can explicitly select a drag button.
