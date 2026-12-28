---
kind: upgrade-guide
description: "自定义预设和已保存的插件列表需要添加 tool-cua 才能使用原生电脑操作。"
---

# 在 Agent 预设中启用电脑操作

[English](guide.md) | 中文

## 变更

原生提供方过去会给每个 Agent 注册工具和操作指引。现在只有加载 `@deepseek-ai/dsh-tool-cua` 的预设才会获得工具、操作指引和可选的 `computer-use` 技能。自定义预设和已保存的内置预设插件列表需要手动更新。内置的 `standard`、`cordis`、`ptc` 和 `cua-mcp` 启用该插件。极简模式不再默认提供 `cua_run_code`，和聊天模式一样省略该插件。没有预设的 Agent 继续使用原来的工具。

## 迁移

1. 在 profile 的 `cordis.patch.yml` 或定义预设的组合包中，将以下条目添加到预设的 `config.plugins` 列表即可启用 `cua_run_code`。插件页总开关和预设的 `config.enabled` 都开启时，电脑操作才可用。将该项设为 `false` 或省略整个条目即可单独关闭该预设的电脑操作。

   ```yaml
   - id: tool-cua
     name: '@deepseek-ai/dsh-tool-cua'
     config:
       enabled: true
   ```

2. 如果预设需要在 `run_code` 中调用 `tools.cua`，请在该条目的 `config` 下添加 `mode: raw`。原先在原生提供方的 `agentPreset` 字段中指定的自定义预设也要这样设置。提供方配置为 `agentPreset: false` 时仍只提供原始工具，省略插件条目的预设也能关闭它。
3. 在 Host 启用电脑操作，分别用受影响的预设新建会话。检查模型的工具列表或 `run_code` 里的工具。没有添加该条目的预设应当看不到这两种 CUA 工具。
