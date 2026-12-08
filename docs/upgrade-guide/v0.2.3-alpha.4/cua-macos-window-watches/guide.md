---
kind: upgrade-guide
description: "macOS Computer Use applies recentActivityWindowMs to one-shot window watches and uses version 2 of the shared helper protocol."
---

# macOS Computer Use window watches

English | [中文](guide.zh.md)

## Change

`recentActivityWindowMs` sets the lifetime of a watch after a Session uses a window. Its default changes from a 60000 ms lookback to a 30000 ms watch. The first subsequent interaction by another input source consumes the watch and queues a notice. Custom macOS helpers use shared protocol 2 and push `windowActivity` frames.

## Migration

1. To use the default 30 seconds, omit `recentActivityWindowMs` from the macOS provider configuration. To watch for one minute, set it to `60000`. Existing numeric values and `"off"` remain valid.
2. If you set `helperPath`, update that executable alongside the provider. Providers built against `CuaBackend.windowRead` must use `windowActivity` to receive authorized notices.
3. Read a window, then click it twice within the configured interval. The next model request in the observing Session receives one notice identifying that window.
