---
kind: upgrade-guide
description: "cuaAccess.applicationIcons() now returns null for each queried target without an icon instead of omitting it."
---

# `applicationIcons()` reports targets without icons as `null`

English | [中文](guide.zh.md)

## Change

In 0.2.3-alpha.3, the `cuaAccess.applicationIcons()` Remote operation of `@deepseek-ai/dsh-cua` returns `Record<string, string>` and omits every saved lookup target the native helper returns no icon for. It now returns `Record<string, string | null>`: every queried target has an entry, and `null` marks a target without an icon, such as one that no longer exists. A key absent from the result was not queried. Grants without an icon target or executable path are still skipped. This affects only callers of `ctx.remote.cuaAccess.applicationIcons()` or the `@deepseek-ai/dsh-cua/remote` declarations; the Computer Use permission page is updated in the same release.

## Migration

1. Treat only string values as icon data: replace checks such as `icons[path] !== undefined` with `typeof icons[path] === 'string'`.
2. Handle `null` as a target that has no icon, and an absent key as a target that this result did not query.
3. Rebuild the caller against the current `@deepseek-ai/dsh-cua/remote` types and confirm that the compiler accepts every use of the returned values.
