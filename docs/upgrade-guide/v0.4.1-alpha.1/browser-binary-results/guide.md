---
kind: upgrade-guide
description: "Unary Remote results and document preview content in the browser carry binary data as Blob."
---

# Binary Remote results in the browser

English | [中文](guide.zh.md)

## Change

Browser plugins receive a `Blob` wherever a unary Remote result previously exposed a `Uint8Array`, including nested fields and whole-file or range reads from `workspaceFiles.readBytes`. The Host still returns `Uint8Array`. Request arguments and the multipart wire format stay the same.

Document preview content changes as well: when `content.kind` is `'bytes'`, renderers in `sidebar.right.tab.document` and controls in `sidebar.right.tab.document.action` receive `content.data` as a `Blob`.

## Migration

1. Rebuild generated Remote clients. Update custom browser transports and mocks to supply a `Blob` at each attachment path.
2. Use `data.size` for the byte count. Pass `data` directly to browser APIs that accept a Blob. When a parser needs bytes, use `new Uint8Array(await data.arrayBuffer())` in the parser's thread.
3. In custom document preview renderers, replace `content.data.byteLength` with `content.data.size`, and await `content.data.arrayBuffer()` before decoding. Ignore the result if `content.data` was replaced or the component unmounted during the read.
4. Read a known file and a range of it. Check that each `data` is a `Blob`, its size matches the bytes returned, and the range contains the expected bytes. Open a file in each custom preview renderer and check that its content is displayed.
