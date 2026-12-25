---
description: "Decides whether file content is text or binary by Git's rule and decodes text as strict UTF-8, in a browser and in Node."
kind: "package-library"
---

# dsh-util-text-detection

English | [中文](README.zh.md)

## Summary

Use `dsh-util-text-detection` when a Host or Client package must decide whether file content is text before it diffs or shows that content. `isBinary` applies Git's rule: content is binary when one of its first 8,000 bytes is a NUL byte. `decodeText` returns the text of content that is not binary and is valid UTF-8 throughout, and `undefined` otherwise. The package uses only `Uint8Array` and `TextDecoder`, keeps no state, and registers nothing.

## Table of Contents

- [Text and binary content](#text-and-binary-content)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="text-and-binary-content"></a>
## Text and binary content

[`dsh-workspace-changes`](../../deliverables/workspace-changes/README.md) calls `isBinary` on each captured file, and the [forge panel](../../experimental/client-ui-forge/README.md) calls `decodeText` on untracked and working-tree files.

```ts
import { BINARY_PROBE_BYTES, decodeText, isBinary } from '@deepseek-ai/dsh-util-text-detection'

declare const head: Uint8Array // the first BINARY_PROBE_BYTES bytes of a file
declare const content: Uint8Array // a complete file

const skip: boolean = isBinary(head)
const text: string | undefined = decodeText(content)
const probe: number = BINARY_PROBE_BYTES
```

`isBinary(bytes)` inspects at most the first `BINARY_PROBE_BYTES` bytes, so a caller may pass a complete file or only that many leading bytes; a NUL byte after them does not count. This is the test Git applies before it prints `Binary files differ`, so a file this package calls binary is one `git diff` shows without lines. UTF-16 text is binary by this rule, because its ASCII characters carry a NUL byte.

`decodeText(bytes)` needs the complete content. It returns `undefined` for content `isBinary` reports and for bytes that are not valid UTF-8, including a multi-byte sequence the content ends inside. It drops a leading byte order mark and keeps line endings as written.

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **UTF-8 only** — `decodeText` reads no other encoding; UTF-16 and legacy code pages such as GBK return `undefined`, and a caller treats them as binary.
- **Two older checks stay separate** — `fileOperation` in [`dsh-util-file-operations`](../file-operations/README.md) samples 8,192 bytes inside a function that an execution host runs from its source text and that therefore imports nothing, and [`dsh-api-workspace-files`](../../api/workspace-files/README.md) rejects a NUL character in a decoded page. Content whose first NUL byte sits at offset 8,000 through 8,191 is text here and binary to a `FileSystem` read.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
