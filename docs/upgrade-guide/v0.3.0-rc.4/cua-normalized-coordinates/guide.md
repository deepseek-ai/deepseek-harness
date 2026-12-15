---
kind: upgrade-guide
description: "Computer Use replaces the relative option with normalized for window coordinates."
---

# Rename the CUA coordinate option to `normalized`

English | [中文](guide.zh.md)

## Change

The `mouseMove`, `click`, `drag` and `scroll` methods and their raw `cua` requests reject `relative`. The window scale stays the same. `normalized: true` accepts integers from 0 to 999 in thousandths of the window width and height. Omit the option for screenshot pixels.

## Migration

1. Replace `relative` with `normalized` in CUA programs, tool arguments and saved examples. Keep the existing values. For example, use `win.mouseMove([500, 500], { normalized: true })` for the window center.
2. After observing the window, run the updated call and check that it targets the same point. Use `moveBy` only for signed mouse motion on macOS.
