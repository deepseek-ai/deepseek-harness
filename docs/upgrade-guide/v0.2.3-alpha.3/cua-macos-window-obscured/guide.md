---
kind: upgrade-guide
description: "macOS Computer Use reports system-pointer input over a covered point of the selected window as WINDOW_OBSCURED instead of FOREGROUND_REQUIRED."
---

# macOS Computer Use reports obscured pointer targets

English | [中文](guide.zh.md)

## Change

In v0.2.3-alpha.3, the macOS helper returned `FOREGROUND_REQUIRED` whenever system-pointer input missed the selected window, including when the Dock or another window covered the target point. Activating the application cannot uncover a point under the Dock, so callers that activated and retried received the same error again.

The helper now separates the two cases for `click`, `mouseMove` and `drag` with `useSystemInput: true`, and for `toggleMouse` on both routes:

- `FOREGROUND_REQUIRED`: the selected application is not in the foreground, or the pointer is outside the selected window.
- `WINDOW_OBSCURED`: the selected application is in the foreground and the point is inside the selected window, but another window receives the pointer there. The message names that window as the Dock, a window that stays above application windows, another application window or another window of the selected application. It reports the covered part of the selected window in thousandths of the window width and height, and names the alternatives that apply to the rejected input.

Windows already used `WINDOW_OBSCURED` for covered target points. Model-facing Computer Use instructions state that `WINDOW_OBSCURED` must not be retried unchanged.

## Migration

1. Handle `WINDOW_OBSCURED` from macOS wherever code branches on Computer Use error codes, for example a `NativeError` caught in a `cua_run_code` program. Do not respond with `app.activate()` and an unchanged retry.
2. Follow an alternative from the message:
   - choose a point outside the reported area;
   - use an advertised accessibility action such as `app.invoke(id)`;
   - for `click`, `mouseMove` or `drag`, repeat the call without `useSystemInput`;
   - for `toggleMouse`, first move the pointer outside the area with `mouseMove` and `useSystemInput: true`.
3. Keep activation as the response to `FOREGROUND_REQUIRED` only.
4. To verify, place a window of the selected application under a Dock that stays visible, then call `click` with `useSystemInput: true` on a covered point. The call returns `WINDOW_OBSCURED` with the covered area, and the same `click` without `useSystemInput` reaches the window.
