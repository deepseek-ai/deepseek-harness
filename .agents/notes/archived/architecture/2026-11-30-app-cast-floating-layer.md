# Agent Note: Application previews use their own floating layer

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-30-app-cast-floating-layer.zh.md)

## Problem

[Application casting](../../../../packages/computer-use/app-cast/README.md) shows one live preview for each CUA window that the Agent operated during the current turn. A preview needs a panel without a header whose size follows the source window's aspect ratio, placement beside the other previews, and a close control that dismisses the preview. The right Sidebar's floating panels, which the dock kit draws for Sidebar tabs, hold document tabs: rectangular panels with a header that the user sizes and can dock into the Sidebar. Hosting previews there required new appearance, sizing and placement inputs in both `ui-dockkit` and `ui-sidebar-right`.

## Decision

app-cast draws previews in its own floating layer, modeled on the dock kit's floating panels and their [edge recovery](../feature/2026-10-21-floating-window-edge-recovery.md), and leaves `ui-dockkit` and `ui-sidebar-right` unchanged. `CastFloats`, a class without React, holds each preview's rectangle, aspect ratio, stacking rank and whether the user has moved or resized it, and publishes them with the viewport bounds through one snapshot store. Placement, aspect-ratio updates, moves and resizes derive the drawn rectangle from the same stored rectangle, ratio and bounds, so a preview is placed exactly where it is drawn.

The layer registers in the existing `shell.overlay` slot and portals to the document body. Components receive the store through the inject `hooks` compartment and callbacks for raising, moving, resizing, closing and attaching frames; they read no React context and use no effect to synchronize state. The layer's container uses z-index 65, which places previews above the Sidebar's floating panels (60) and below drawers and dock-kit menus (70), hover cards, dialogs, menus and toasts; the theme defines no layer tokens. The on-screen Session comes from the existing read-only `ctx.sidebarRight.mounted`. Previews cannot be docked into the Sidebar.

## Alternatives considered

**Sidebar floating tabs with a presentation registered through a React context.** The first implementation added a headerless appearance and proportional sizing to dock-kit floats, and a tab body registered its presentation through a context and a layout effect. Business components may not read contexts or push render-derivable data to a parent through effects. Placement also read stored rectangles while drawing used rectangles projected to the aspect ratio, so a new panel could overlap a preview taller than 16:9.

**Sidebar floating tabs with the presentation in the tab definition and navigation parameters.** This removes both defects, but adds fields to `SidebarRightTabDefinition`, the dock-kit layout props and `planFloatTab`, and keeps a sizing model specific to previews in two shared packages whose floats serve document tabs.

**A layer token in the theme.** No layer scale exists. Adding one belongs to the theme package and would change a shared package for a single consumer.

## Consequences

Floating-panel gestures and geometry exist twice, and the dock kit and app-cast evolve them independently; the duplication check keeps app-cast's implementation its own rather than a copy. Previews take no part in dock-kit focus, stacking or docking: a dock-kit float never covers a preview, and drawers, menus and dialogs always cover previews. A preview whose aspect ratio arrives after it opens keeps its position when its real size still fits there without overlapping; otherwise a preview the user has not moved or resized is placed again.

Client specs cover placement against drawn rectangles, aspect-ratio updates, drag resistance and return, proportional corner resizing, stacking and frame attachment. Layering against the Desktop window, macOS window-drag regions and pointer capture outside the window require verification in Desktop.
