---
kind: upgrade-guide
description: "macOS Computer Use shows windows on other Spaces in place, reports activate dispatch only for a sent request, and rejects unexposed other-Space trees with WINDOW_ON_OTHER_SPACE."
---

# macOS Computer Use handles windows on other Spaces

English | [中文](guide.zh.md)

## Change

In v0.2.3-alpha.3, the macOS helper treated a window on another Space (desktop) like a missing or current window:

- `window.show()` could return `WINDOW_UNAVAILABLE` for a window displayed on another Space, and `app.show()` could request a reopen while the app still had windows there.
- `app.activate()` returned `dispatched: true` when the app was already in front and could return before a Space switch finished.
- `getAccessibilityTree()` returned an empty tree for a window that Accessibility does not expose on another Space.

The helper now behaves as follows; the `show()` and `activate()` signatures and result fields are unchanged:

- `show()` keeps keyboard focus and the Space of the focused display. A window displayed on another Space returns `dispatched: false`. A hidden app is unhidden, and a minimized window is restored on its own Space. When the window state or the return of keyboard focus cannot be confirmed, `show()` returns `BACKGROUND_RESTORE_UNAVAILABLE`; a closed window returns `WINDOW_UNAVAILABLE`. `app.show()` prefers windows on the current Space.
- With Stage Manager, a window on another Space counts as displayed only when Accessibility confirms its full size. Otherwise `show()` treats it as a strip window: it briefly focuses and raises the window, so the Dock switches its display to that Space and Stage Manager expands it, then refocuses the previous window. The display with the focused window returns to its Space; another display stays on the window’s Space. The user sees these switches; they need no approval. Without a focused window on screen, `show()` returns `BACKGROUND_RESTORE_UNAVAILABLE`.
- `app.activate()` returns `dispatched: false` when the app was already in front. It waits a bounded time for the foreground and any Space switch to settle; the display can stay on the Space of the activated app.
- `getAccessibilityTree()` rejects such a window with `WINDOW_ON_OTHER_SPACE`.
- A coordinate `mouseMove` outside every window of the app returns `HOVER_UNAVAILABLE` instead of `NATIVE_ERROR`. For a window on another Space, `FOREGROUND_REQUIRED` advises using a window on the current Space or asking the user to switch Spaces instead of `app.activate()` or `AXRaise`.

## Migration

1. Read `dispatched` from `app.activate()` as “an activation request was sent”. Before window input, read `onCurrentSpace` from `app.getWindows()` or a fresh accessibility tree.
2. Where code accepted an empty tree from `getAccessibilityTree()`, handle `WINDOW_ON_OTHER_SPACE`: inspect the window screenshot and verify each coordinate input, or ask the user to switch Spaces.
3. Handle `BACKGROUND_RESTORE_UNAVAILABLE` from `show()` by reporting the error and inspecting the window instead of repeating the call.
4. For `FOREGROUND_REQUIRED` on a window whose `onCurrentSpace` is false, follow the message instead of activating the app.
5. To verify, move a window of a test app to another Space and call `window.show()` on it. It returns `dispatched: false`, and the current Space stays selected.
