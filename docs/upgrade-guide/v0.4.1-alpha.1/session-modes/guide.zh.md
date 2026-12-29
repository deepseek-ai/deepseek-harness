---
kind: upgrade-guide
description: "Web、桌面端、sdk-preset 和 headless 默认通过程序调用工具，并移除内置创造模式。"
---

# 选择会话模式

[English](guide.md) | 中文

## 变更

Web 和桌面端默认使用智能体模式（`ptc`）。有其他模式可选时才显示选择器。导入的第一条 DeepSeek 对话成功加入工作区，或打开聊天模式会话后，聊天模式（`chat`）会自动启用并保持可用。已设为默认的聊天模式继续生效。「显示代码工作视图」仍独立生效。

标准模式改名为传统模式（`standard`），默认关闭。极简模式（`minimal`）默认隐藏。内置创造模式（`cordis`）已移除。在随附的 Web 和桌面端配置中，原先保存的默认模式如果是标准、极简或创造模式，升级后会使用智能体模式。可用的自定义默认模式仍然生效。

已有的标准或创造模式会话和定时任务按传统模式运行，即使开关关闭也能继续。已有极简模式会话仍使用极简模式。日志保留原始 ID。配置中声明的自定义 `cordis` 优先，没有同名声明时，`cordis` 是 `standard` 的别名。

## 迁移

1. 在「设置 → 会话模式」点击「启用聊天模式」可手动添加聊天模式。要显示传统模式，在「内置」右侧点「高级设置」，打开「启用传统模式（原标准模式）」。启用这两种模式都不会更改默认模式。点击模式卡片可更改默认模式。
2. 从 `agentPresets/list` 构建菜单。仍可切换模式的会话可按 ID 显式选择预设，即使界面开关关闭也能选择 `standard`。新建插件任务使用 `ptc`。
3. 检查 `cordis.patch.yml` 和已安装的组合包。请移除对 `preset-cordis` 的覆盖。该行已移除，Loader 会发出警告并跳过这些覆盖。智能体模式的自定义配置请迁至 `preset-ptc`。续聊或恢复定时任务前，请先恢复并核实原有的工具限制。要为 `cordis` 保留自定义行为，请用独立的行 ID 插入声明。以下示例仅允许调用 `read`，并在选择器中隐藏该预设。

   ```yaml
   - insert:
       - id: preset-private
         name: '@deepseek-ai/dsh-agent-preset'
         config:
           id: cordis
           availability: hidden
           plugins:
             - name: '@deepseek-ai/dsh-tool-registry-native'
               config: { allow: [read] }
             - name: '@deepseek-ai/dsh-tool-fs'
   ```

4. 从已发布的 `@deepseek-ai/dsh-web-app` 和 `@deepseek-ai/dsh-sdk-preset` 导入 `presets/cordis.patch.yml` 会失败。智能体模式请改用 `presets/ptc.patch.yml`。使用 `BuiltInPresetCopyKey` 的代码请改用 `presetAgentName` 和 `presetAgentDescription`，并移除对 `presetCordis*` 和 `presetPtc*` 的引用。
5. 每次覆盖都会替换整行的 `config`。请以 `dsh --profile web --dump-default-config` 输出的声明为基础，重新应用自定义改动。保留新的 `order` 值、智能体模式中的 `tool-registry-ptc`、`tool-cordis` 和按条件启用的 `tool-plugin-market`。仅在未自定义名称的内置 `preset-chat` 中保留 `availability: chat`，在 `preset-standard` 中保留 `availability: legacy`，在 `preset-minimal` 中保留 `availability: hidden`。省略 `availability` 会让对应预设默认可见。
6. `sdk-preset` 默认使用 `ptc`。若需直接调用工具，请在其 `agent-preset-registry` 的配置中设置 `default: standard`。极简模式使用 `default: minimal`。独立的 `sdk` 和 `sdk-minimal` 配置保持不变。
7. headless 新建和续跑都默认使用 `run_code`。JSON 只报告外层调用及结果。需要逐工具结果的脚本请每次加载 [`--patch apps/cli/config/examples/native.patch.yml`](../../../../apps/cli/config/examples/native.patch.yml)，或将其中两行写入配置。启用 [Auto 模式](../auto-review-response-review/guide.zh.md)后，审查器在执行前检查整段程序。即使退出码为 0，也要检查 `tool_result.error.code`。
8. 用 `dsh --profile web --dump-config` 检查覆盖结果。新建会话，核对当前选中的模式。检查 SDK 发出的首次模型请求，智能体模式应提供 `run_code`，传统模式应提供各个工具。
