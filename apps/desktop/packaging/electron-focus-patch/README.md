---
description: "Native Electron patch applied while Desktop packaging prepares its runtime, so embedded browser guests receive page focus without moving window focus."
---

# Electron focus patch

English | [中文](README.zh.md)

## Summary

Desktop packaging patches the pinned Electron binary so CDP input, focus emulation, and `Page.bringToFront` on an embedded `<webview>` guest give that guest page focus without moving native window focus to the Desktop window. The patch runs once at build time, before signing; installed applications never modify their own files.

## Table of Contents

- [Build behavior](#build-behavior)
- [Development launches](#development-launches)
- [Supported targets](#supported-targets)
- [Changing the stubs](#changing-the-stubs)

<a id="build-behavior"></a>

## Build behavior

On macOS, Windows x64 and Linux x64, [runtime preparation](../../scripts/prepare-runtime.ts) extracts Electron and calls [the patcher](patch.ts). A mismatch in the pinned digest or any original hook instruction stops packaging. The patcher writes the committed [stub bytes](stubs.generated.ts) and redirects each hook to them. On macOS, preparation applies an ad hoc signature to the patched app before running the Node version check. Later, electron-builder copies the distribution, applies fuses and signs the final app.

Linux x64 uses `INT3` alignment padding in the executable ELF load segment. The hooks use virtual addresses for relative branches and subtract the segment’s address bias for file writes. The ELF headers, segment permissions and file size stay unchanged.

On Windows x64 the patch extends `.text` and inserts the corresponding runtime-function records into `.pdata` in address order. All section RVAs stay fixed. Only `.reloc` follows `.rsrc`, so electron-builder can write ASAR integrity data, icons and version information before signing.

| Native operation | Effect on an embedded guest |
| --- | --- |
| CDP input focus | Sets page focus on the target guest's main widget. |
| CDP key events, text insertion and IME composition | Input sent to the main widget follows focus within the guest. An explicit child widget receives its own input. |
| Mouse event pre-dispatch | Skips WebContents focus transfer for guest events marked `kFromDebugger`. |
| Focus emulation teardown | Disabling emulation or detaching the debugger restores page focus even when emulation was already off. The guest keeps focus only when its primary frame tree owns focus and the top-level view has native focus. Any active capture is released. |
| CDP `Page.bringToFront` | Keeps activation notifications, then focuses the guest's own main widget instead of the outermost WebContents. Top-level targets keep native window focus. |

<a id="development-launches"></a>

## Development launches

`dev:desktop` and `start:desktop` select the focus patch using the architecture reported by the installed Electron executable. On macOS, the [development bundle](../../scripts/development-app.ts) is patched and signed ad hoc. Its cache record includes the Electron architecture and lives outside the bundle. Preparation removes the record before replacing the bundle and writes it only after signing succeeds. A failed signing attempt therefore triggers a rebuild on the next launch.

Other supported platforms [stage a patched copy](../../scripts/development-electron.ts) under `.desktop-build/development`. The installed `electron` package stays unchanged. On unsupported targets the launcher warns and keeps Electron’s default focus behavior.

<a id="supported-targets"></a>

## Supported targets

The patch supports Electron 44.11.5 on macOS arm64, macOS x64 (Intel), Windows x64, and Linux x64. Windows ARM64 and Linux ARM64 retain Electron's default focus behavior. Calling the patcher directly for an unsupported target throws `UnsupportedFocusPatchTarget`. Each Electron upgrade needs new digests, offsets, and stubs for all supported targets.

<a id="changing-the-stubs"></a>

## Changing the stubs

After editing an assembly source, regenerate the constants with [the generator](generate.ts) and replace its [fixture object](../../tests/fixtures/electron-focus-patch). Clang assembles macOS and Linux stubs into Mach-O objects. Linux x64 and macOS x64 share the [System V routines](focus-stubs-sysv-x64.inc) with separate target addresses and native focus methods. Only the instructions go into the Linux executable. Windows uses the `ml64.exe` named by `ML64`. Supply objects assembled elsewhere with `--mac-arm64-object`, `--mac-x64-object`, `--linux-x64-object`, or `--win-x64-object`.

[Patch tests](../../tests/electron-focus-patch.spec.ts) compare the fixture objects with the committed instructions and reassemble the macOS and Linux sources when `/usr/bin/clang` is available. Set `DSH_FOCUS_PATCH_MAC_ARM64`, `DSH_FOCUS_PATCH_MAC_X64`, `DSH_FOCUS_PATCH_LINUX_X64`, or `DSH_FOCUS_PATCH_WIN_X64` to an original binary to check its complete patched digest.

Pass the patched Electron executable to the [native focus test](../../tests/fixtures/iab-focus/run-native-smoke.py) to check guest input, window activation, and focus after debugger detach. The test checks pre-edit text and selection in the guest, isolation of the other guest and host editor, IME input sent to a cross-process iframe, and focus after a native click followed by a window switch.

On Linux, the runner uses a private headless Mutter session when it detects Wayland or you pass `--wayland`. Install `mutter`, `dbus-run-session`, and the Python `dbus` module for this mode. The test checks that guest activation leaves the foreground window unchanged. It then checks top-level `Page.bringToFront` separately and uses Alt+Esc on the private display to switch windows. Other modes require an interactive desktop.

## Dev Note

None.
