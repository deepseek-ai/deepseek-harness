---
description: "按 Git 的规则判断文件内容是文本还是二进制，并把文本按严格 UTF-8 解码；可在浏览器和 Node 中使用。"
kind: "package-library"
---

# dsh-util-text-detection

[English](README.md) | 中文

## 概述

当 Host 或 Client 包在比较或显示文件内容之前需要判断它是不是文本时，使用 `dsh-util-text-detection`。`isBinary` 采用 Git 的规则：内容的前 8,000 个字节里有 NUL 字节即为二进制。`decodeText` 在内容不是二进制且全部是合法 UTF-8 时返回文本，否则返回 `undefined`。本包只使用 `Uint8Array` 和 `TextDecoder`，不持有状态，也不注册任何内容。

## 目录

- [文本与二进制内容](#text-and-binary-content)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="text-and-binary-content"></a>
## 文本与二进制内容

[`dsh-workspace-changes`](../../deliverables/workspace-changes/README.zh.md) 对每个捕获的文件调用 `isBinary`，[forge 面板](../../experimental/client-ui-forge/README.zh.md)对未跟踪文件和工作区文件调用 `decodeText`。

```ts
import { BINARY_PROBE_BYTES, decodeText, isBinary } from '@deepseek-ai/dsh-util-text-detection'

declare const head: Uint8Array // the first BINARY_PROBE_BYTES bytes of a file
declare const content: Uint8Array // a complete file

const skip: boolean = isBinary(head)
const text: string | undefined = decodeText(content)
const probe: number = BINARY_PROBE_BYTES
```

`isBinary(bytes)` 最多检查前 `BINARY_PROBE_BYTES` 个字节，所以调用方可以传入完整文件，也可以只传入开头这些字节；这之后的 NUL 字节不算。这就是 Git 在输出 `Binary files differ` 之前所做的判断，因此本包判为二进制的文件，正是 `git diff` 不显示行内容的文件。按这条规则，UTF-16 文本是二进制，因为它的 ASCII 字符带有 NUL 字节。

`decodeText(bytes)` 需要完整内容。对 `isBinary` 判为二进制的内容，以及不是合法 UTF-8 的字节（包括内容在一个多字节序列中间结束的情况），它返回 `undefined`。它会去掉开头的字节序标记，并原样保留行尾。

-----

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **只支持 UTF-8**——`decodeText` 不读取其他编码；UTF-16 和 GBK 这类旧代码页返回 `undefined`，调用方把它们当作二进制处理。
- **两处旧判断保持独立**——[`dsh-util-file-operations`](../file-operations/README.zh.md) 的 `fileOperation` 取样 8,192 个字节，它所在的函数由执行主机按源码文本运行，因此不能导入任何模块；[`dsh-api-workspace-files`](../../api/workspace-files/README.zh.md) 拒绝已解码的一页文本里的 NUL 字符。第一个 NUL 字节位于偏移 8,000 到 8,191 的内容，在这里是文本，而在 `FileSystem` 读取时是二进制。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
