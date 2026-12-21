---
kind: upgrade-guide
description: "`ui-sidebar-documentpreview` 的 `newFilePreview` 字段不再生效：代码预览固定使用只读 CodeMirror 查看器，对应的设置开关已移除。"
---

# `newFilePreview` 不再选择代码预览

[English](guide.md) | 中文

## 变更

在上一个版本中，`ui-sidebar-documentpreview` 条目的 `newFilePreview` 字段决定右侧边栏代码预览的正文：默认值 `false` 保留代码块视图，`true` 显示带“在文件中查找”的只读 CodeMirror 编辑器。“设置 → 通用设置 → 会话偏好”中的**启用新版文件预览**开关会写入这个字段。

现在代码预览固定使用只读 CodeMirror 查看器，该开关已移除。条目仍接受 `newFilePreview` 的两种取值，因此包含该字段的 profile 仍能加载，但取值不再生效。设为 `false` 或未写该字段的 profile 现在同样显示 CodeMirror 查看器，带行号、“在文件中查找”，以及[代码查看器](../../../../packages/client/ui-code-viewer/README.zh.md#syntax-highlighting-diff-lines-search-and-copy)列出的按键。代码文件不再提供代码块视图。

## 迁移

1. 从 `ui-sidebar-documentpreview` 条目中删除该字段，检查它可能出现的所有位置：profile 的 `cordis.patch.yml`、开关写入的 `$DSH_HOME/cordis.patch.yml`，以及你维护的 overlay 或 `cordis.yml`。例如，从下面的条目中删除 `newFilePreview` 这一行：

   ```yaml
   - id: ui-sidebar-documentpreview
     config:
       newFilePreview: true
   ```

   `config` 中没有其他字段时删除 `config`；条目只剩 `id` 时删除整个条目。
2. 在这些文件中搜索 `newFilePreview`，确认已无匹配。重启 DSH，从右侧边栏打开一个源码文件，确认代码预览显示行号和**在文件中查找**按钮。
