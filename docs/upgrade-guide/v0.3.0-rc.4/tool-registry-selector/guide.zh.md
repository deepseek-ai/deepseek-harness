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

2. 如果自定义插件在 `apply` 中通过 `ctx.plugin()` 挂载选择器，请删除该调用和选择器的导入。在原作用域直接声明注册表，让 loader 检查其依赖。

   - 对于宿主插件，在 profile 中声明注册表。未指定根注册表的 preset 会继承它。
   - 对于 preset 插件，在该 preset 的 `plugins` 列表中声明注册表。嵌套挂载 PTC 插件可能使 loader 无法发现缺少的 `ptcRuntime`，导致继承的原生工具仍然可用。

3. 从 `package.json` 中移除选择器依赖。由加载注册表的组合包或插件声明相应的注册表包依赖。版本需与已安装的 DSH 一致。宿主保留 `@deepseek-ai/dsh-tools`。该服务拒绝 `mode` 配置。
4. 每个作用域启用一个根注册表，或省略该配置项以继承最近的根注册表。基础组合包已声明两个根注册表。要切换到 PTC，请为 `tool-registry-native` 设置 `disabled: true`，为 `tool-registry-ptc` 设置 `disabled: false`。
5. 使用 PTC 时，宿主必须提供 `systemPrompt` 和支持 TypeScript 的 `ptcRuntime`。为 agent（智能体）运行的程序还需要 `workingDirectory`。基础组合包通过 `@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-ptc-runtime-node` 和 `@deepseek-ai/dsh-working-directory` 提供这些服务。
6. 重启 profile 并激活 preset。若提示 `waiting for ptcRuntime`，请在宿主中启用提供方，再次激活 preset。运行一个工具，确认原生模式直接调用该工具，或 PTC 模式通过 `run_code` 调用该工具。
