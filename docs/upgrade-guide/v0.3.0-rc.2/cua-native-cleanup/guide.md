---
kind: upgrade-guide
description: "Old native build output can stop make clean after the Computer use packages move out of the experimental group."
---

# Remove old CUA build output when `make clean` stops

English | [中文](guide.zh.md)

## Change

When [Computer use became a built-in plugin](../../v0.3.0-rc.1/cua-bundle-retired/guide.md), its packages moved from `packages/experimental/` to `packages/computer-use/`. If you built the experimental packages from source, the old directories may still contain native build output. Without a `package.json` there, `make clean` reports `unknown entries remain` and stops before deleting anything. A fresh clone needs no cleanup.

## Migration

1. Check the paths in the error against the table below. Work only in the listed directories under `packages/experimental/` that no longer contain `package.json`. Leave `packages/computer-use/` intact.
2. Inspect each listed item before deleting it. Remove only confirmed build output. If you find source files, local changes, or symbolic links, stop and inspect them separately.
3. If an empty `native/` directory remains, run `rmdir native` from its parent directory. Even an empty `native/` blocks cleanup.
4. Run `make clean` or `pnpm run clean` from the repository root. Confirm that the command succeeds and the old package directories are gone.

| Old package under `packages/experimental/` | Generated paths relative to the old package |
|---|---|
| `app-cast` | `native/bin/` |
| `cua-animations` | `native/.build/`, `native/bin/` |
| `cua-macos` | `native/.build/`, `native/bin/`, `cua-helper.json` |
| `cua-windows` | `native/.build/`, `native/bin/` |
