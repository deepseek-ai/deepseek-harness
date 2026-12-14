---
kind: upgrade-guide
description: "使用 @deepseek-ai/dsh-agent-tool-presentation 的自定义 preset 和 profile 必须改用原生或 PTC 根工具注册表。"
---

# 直接挂载工具注册表

[English](guide.md) | 中文

## 变更

DSH 不再随附 `@deepseek-ai/dsh-agent-tool-presentation`。使用该选择器的自定义 profile、preset 和插件必须直接指定注册表。过去，缺少运行时时，使用选择器的 PTC preset 仍可能调用继承的原生工具。直接挂载 PTC 注册表后，运行时就绪前该 preset 不可用。

## 迁移

1. 在 `cordis.yml`、`cordis.patch.yml` 的 `insert` 或 preset 的 `plugins` 列表中找到选择器的声明。保留其 `id`，删除 `config.mode`，按下表替换 `name`。同步修改检查旧名称或设置旧模式的补丁。

   | 原 `config.mode` | 新 `name` |
   |---|---|
   | `native` | `@deepseek-ai/dsh-tool-registry-native` |
   | `ptc` | `@deepseek-ai/dsh-tool-registry-ptc` |

2. 如果自定义插件在 `apply` 中通过 `ctx.plugin()` 挂载选择器，请删除该调用和选择器的导入，在 preset 的 `plugins` 列表中直接声明注册表。loader 检查每个配置项自身的依赖。如果插件只依赖 `tools`，当 PTC 子插件等待 `ptcRuntime` 时，仍可能暴露继承的原生工具。在 `package.json` 中，将选择器依赖替换为组合包或插件实际加载的注册表包。版本需与已安装的 DSH 一致。宿主保留 `@deepseek-ai/dsh-tools`。该服务拒绝 `mode` 配置。
3. 每个作用域启用一个根注册表，或省略该配置项以继承最近的根注册表。基础组合包已声明两个根注册表。要切换到 PTC，请为 `tool-registry-native` 设置 `disabled: true`，为 `tool-registry-ptc` 设置 `disabled: false`。
4. 使用 PTC 时，宿主必须提供 `systemPrompt` 和支持 TypeScript 的 `ptcRuntime`。为 agent（智能体）运行的程序还需要 `workingDirectory`。基础组合包通过 `@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-ptc-runtime-node` 和 `@deepseek-ai/dsh-working-directory` 提供这些服务。
5. 重启 profile 并激活 preset。若提示 `waiting for ptcRuntime`，请在宿主中启用提供方，再次激活 preset。运行一个工具，确认原生模式直接调用该工具，或 PTC 模式通过 `run_code` 调用该工具。
