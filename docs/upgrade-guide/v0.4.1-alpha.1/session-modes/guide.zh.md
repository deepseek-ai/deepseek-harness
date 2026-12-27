---
kind: upgrade-guide
description: "Web、桌面端、sdk-preset 和 headless 默认通过程序调用工具，并移除内置创造模式。"
---

# 选择会话模式

[English](guide.md) | 中文

## 变更

Web 和桌面端提供聊天模式（`chat`）和智能体模式（`ptc`）。新会话默认使用智能体模式，可以撰写文档、分析数据、编写代码。开启「自动电脑操作」后，智能体还可以操作你授权的应用。「设置 → 通用设置 → 显示代码工作视图」仍控制轨迹和代码差异的显示。关闭它不会再隐藏智能体模式或重置默认模式。

标准模式改名为传统模式（`standard`），默认关闭。极简模式（`minimal`）默认隐藏。内置创造模式（`cordis`）已移除。在随附的 Web 和桌面端配置中，原先保存的默认模式如果是标准、极简或创造模式，升级后会使用智能体模式。可用的自定义默认模式仍然生效。

已有的标准或创造模式会话和定时任务按传统模式运行，即使开关关闭也能继续。已有极简模式会话仍使用极简模式。日志保留原始 ID。如果配置声明了自定义 `cordis`，则继续使用该预设。

## 迁移

1. 在「设置 → 会话模式」选择默认模式。如需直接调用工具，先打开「启用传统模式」，再点击「传统模式」卡片将其设为默认模式。仅打开开关会保留当前默认模式。
2. 从 `agentPresets/list` 构建菜单。仍可切换模式的会话可按 ID 显式选择预设，即使界面开关关闭也能选择 `standard`。Host 将 `cordis` 识别为 `standard` 的别名，除非用户配置中声明了自己的 `cordis`。新建插件任务使用 `ptc`。
3. 从 `cordis.patch.yml` 和已安装的组合包中移除对 `preset-cordis` 的覆盖，该行已不存在。可将自定义改动迁至 `preset-ptc`，或插入使用独立 ID 的自定义声明。若从 `@deepseek-ai/dsh-web-app` 或 `@deepseek-ai/dsh-sdk-preset` 导入 `presets/cordis.patch.yml`，请改为导入 `presets/ptc.patch.yml`。使用 `BuiltInPresetCopyKey` 的代码请改用智能体模式的 `presetAgentName` 和 `presetAgentDescription`，并移除对 `presetCordis*` 和 `presetPtc*` 的引用。
4. 每次覆盖都会替换整行的 `config`。请以 `dsh --profile web --dump-default-config` 输出的当前声明为基础，重新应用自定义改动。保留新的 `order` 值、智能体模式中的 `tool-registry-ptc`、`tool-cordis` 和按条件启用的 `tool-plugin-market`，以及 Web 中的模式选择规则。在 `preset-standard` 中设置 `availability: legacy`，在 `preset-minimal` 中设置 `availability: hidden`。省略这些字段会让对应预设默认可见。若希望显示极简模式，可复制其完整配置并去掉 `availability`。
5. `sdk-preset` 也默认使用 `ptc`。在该配置的补丁中，若需直接调用工具，请在 `agent-preset-registry` 的配置中设置 `default: standard`。极简模式使用 `default: minimal`。独立的 `sdk` 和 `sdk-minimal` 配置保持不变。
6. headless 新任务和续跑任务默认使用 `run_code`。JSON 流报告外层调用及结果，嵌套工具调用不再各自产生一条 `tool_result` 记录。依赖直接工具调用的脚本可以在仓库根目录加上 [`--patch apps/cli/config/examples/native.patch.yml`](../../../../apps/cli/config/examples/native.patch.yml)，也可以把其中两行配置写入 headless 配置补丁。自动评审会检查嵌套工具调用，但不能检查程序直接执行的 Node 操作。
7. 新建会话，核对当前选中的模式。检查 SDK 发出的首次模型请求，智能体模式应提供 `run_code`，传统模式应提供各个工具。
