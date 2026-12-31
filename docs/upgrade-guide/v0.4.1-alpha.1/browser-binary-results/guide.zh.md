---
kind: upgrade-guide
description: "浏览器中的一元 Remote 结果和文档预览内容以 Blob 携带二进制数据。"
---

# 浏览器中的二进制 Remote 结果

[English](guide.md) | 中文

## 变更

浏览器插件收到的一元 Remote 结果中，原先的 `Uint8Array` 现在是 `Blob`。这包括嵌套字段，以及 `workspaceFiles.readBytes` 返回的完整文件和字节范围。Host 仍返回 `Uint8Array`。请求参数和 multipart 传输格式保持不变。

文档预览内容也随之变化：`content.kind` 为 `'bytes'` 时，`sidebar.right.tab.document` 的渲染器和 `sidebar.right.tab.document.action` 的控件收到的 `content.data` 是 `Blob`。

## 迁移

1. 重新生成并构建 Remote 客户端。更新自定义浏览器传输实现和测试替身，使其在各附件路径提供 `Blob`。
2. 用 `data.size` 获取字节数。支持 Blob 的浏览器 API 可直接接收 `data`。解析器需要字节数组时，在解析器所在线程中调用 `new Uint8Array(await data.arrayBuffer())`。
3. 在自定义文档预览渲染器中，用 `content.data.size` 代替 `content.data.byteLength`，并在解码前等待 `content.data.arrayBuffer()`。读取期间如果 `content.data` 已更换或组件已卸载，忽略读取结果。
4. 读取一个内容已知的文件，再读取其中一个范围。确认两次返回的 `data` 都是 `Blob`，大小与返回的字节数一致，并核对范围内的字节内容。再用每个自定义预览渲染器打开一个文件，确认内容正常显示。
