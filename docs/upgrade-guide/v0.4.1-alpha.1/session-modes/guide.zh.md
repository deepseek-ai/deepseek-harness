---
kind: upgrade-guide
description: "Web、桌面端和 sdk-preset 默认使用代码模式，新会话不再使用内置创造模式。"
---

# 选择会话模式

[English](guide.md) | 中文

## 变更

Web 和桌面端默认提供聊天模式（`chat`）和代码模式（`ptc`）。代码模式通过 `run_code` 调用工具，并提供插件开发工具。「显示代码工作视图」不再影响模式选择。标准模式改名为传统模式（`standard`）。此前在 Web 中将标准、极简或创造模式设为默认模式的用户，在重新选择前默认使用代码模式。

已有的标准、创造模式会话和定时任务按传统模式运行，即使开关关闭也能继续。已有极简模式会话仍使用极简模式。原始日志保持不变。自定义预设保留自己的名称。

## 迁移

1. 在「设置 → 会话模式」选择默认模式。需要直接调用工具时，打开「启用传统模式」。若要通过 YAML 在 Web 中显示极简模式，从 `dsh --profile web --dump-default-config` 复制 `preset-minimal` 声明，在对应配置的 `cordis.patch.yml` 中按行 ID 覆盖，保留除 `availability: hidden` 外的完整配置。
2. 将新建任务入口中的 `cordis` 改为 `ptc`。将原来覆盖 `preset-cordis` 的配置改为独立预设声明，或更新为覆盖 `preset-ptc`，并保留代码模式的 PTC 工具注册表。
3. `sdk-preset` 默认使用 `ptc`。若客户端依赖原生工具调用，在配置补丁的 `agent-preset-registry` 行设置 `default: standard`。极简模式使用 `default: minimal`。独立的 `sdk` 和 `sdk-minimal` 配置保持不变。
4. 新建会话，检查选择器中的模式。使用 SDK 时，检查首次模型请求。代码模式提供 `run_code`，传统模式提供各个工具。
