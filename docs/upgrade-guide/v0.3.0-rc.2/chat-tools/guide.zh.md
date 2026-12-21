---
kind: upgrade-guide
description: "内置聊天预设省略工作目录提示，只提供网页搜索和抓取工具。"
---

# 聊天模式的工具和工作目录上下文

[English](guide.md) | 中文

## 变更

在 Web、Desktop 和 `sdk-preset` profile 中，内置的 `chat` 预设现在只提供可用的 `web_search` 和 `web_fetch`。此前，启用自动电脑操作或变更请求与工作树等插件后，聊天模式也可能获得这些插件的工具。现在调用被排除的工具会返回 `UNKNOWN_TOOL`。

聊天模式省略常规的 `Current working directory` 提示。已有消息保留在 Session 历史中。恢复旧会话时，模型可能收到一条先前运行时上下文已失效的通知。目录变更和自动恢复仍可能单独发送通知。

## 迁移

1. 任务需要其他工具时，选择标准模式新建 Session。在 `sdk-preset` 中，将[默认预设](../../../../packages/bundle/sdk-preset/README.zh.md#use-this-package)设为 `standard`。
2. 如果 profile 补丁替换了 `preset-chat.config.plugins`，仍会沿用自定义列表。要与内置行为一致，请将[聊天预设](../../../../packages/bundle/web-app/presets/chat.patch.yml)中的 `tool-registry-native` 和 `optional-working-directory-context` 行加入该列表，替换已有的根注册表行。保留 persona 的 `includeRuntimeContext: false` 设置。
3. 检查新建聊天 Session 的第一次请求。工具列表中应只有可用的网页工具，常规工作目录提示应已消失。
