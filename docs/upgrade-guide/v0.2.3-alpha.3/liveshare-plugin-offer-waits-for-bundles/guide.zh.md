---
kind: upgrade-guide
description: "LiveShare 在插件管理器报告 bundle 列表之前不向分享读者开放任何插件方法，并且从不开放核心 profile bundle 的组件。"
---

# LiveShare 插件方法等待插件管理器的 bundle 列表

[English](guide.md) | 中文

## 变更

在 0.2.3-alpha.3 中，LiveShare 属主主机只在挂载时读取一次插件管理器的 bundle 列表，并且要求插件管理器当时已经在运行。插件管理器没有就绪的主机会把除排除的核心命名空间外的所有已注册插件方法开放给分享读者，其中包括核心 profile bundle 挂载的组件的方法，分享对话框也按命名空间逐个列出这些方法。现在主机在插件管理器可用时读取 bundle 列表，列表到达之前不开放任何插件方法，并且从不开放核心 profile bundle 的组件。

受影响的是插件开关为 `all` 或 `custom` 的分享的属主。读者会失去核心组件的方法；按插件保存的选择中，若某行原先是命名空间、现在属于某个功能 bundle，该行不再开放任何方法。没有插件管理器，或插件管理器无法列出 bundle 的主机不开放任何插件方法，并在属主日志中写明原因。

## 迁移

1. 对每个开放插件方法的分享打开分享对话框，检查插件开关下的各行并重新保存选择：各行现在以功能 bundle 命名，核心组件不再出现。
2. 如果对话框中没有插件行，在 profile 中启用插件管理器，或在属主日志中查找 `[liveshare] the plugin manager could not list its bundles`。
3. 在读者页确认所选插件的面板能加载，且该分享的其它方法被拒绝。
