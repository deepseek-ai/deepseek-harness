---
kind: upgrade-guide
description: "自定义客户端需要挂载代码查看器，才能在侧栏预览普通文本和源文件。"
---

# 侧栏文本预览需要代码查看器

[English](guide.md) | 中文

## 变更

代码查看器不可用时，侧栏原先会显示纯文本。现在普通文本和源文件共用「代码」查看器。查看器未注册、加载失败或挂载失败时，预览区会显示错误提示。内置的「纯文本」选项已移除。

## 迁移

1. 如果你维护自定义客户端插件列表，请在安装并启用 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview` 的同时安装并启用 `@deepseek-ai/dsh-client-ui-code-viewer`。默认的 `@deepseek-ai/dsh-bundle-web-app` 已包含这两个插件。
2. 如果插件通过 ID 选择内置纯文本渲染器，请将 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/text` 替换为 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code`。
3. 在侧栏打开一个非空的 `.txt` 文件，确认能看到正文和行号。
