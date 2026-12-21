---
kind: upgrade-guide
description: "使用 @deepseek-ai/dsh-agent-tool-presentation 的自定义 preset 和 profile 必须改用原生或 PTC 根工具注册表。"
---

# 直接挂载工具注册表

[English](guide.md) | 中文

## 变更

DSH 不再随附 `@deepseek-ai/dsh-agent-tool-presentation`。使用该选择器的自定义 profile、preset 和插件必须直接指定注册表。过去，缺少运行时时，使用选择器的 PTC preset 仍可能调用继承的原生工具。直接挂载 PTC 注册表后，运行时就绪前该 preset 不可用。

如果新建会话时找不到某个 preset，请打开设置中的 **Agent 预设**。若某个配置项显示 `<id> (@deepseek-ai/dsh-agent-tool-presentation): never started`，说明它仍引用已移除的包。请按下表替换。

## 迁移

1. 在 `cordis.yml`、`cordis.patch.yml` 或插件代码中找到各处 `@deepseek-ai/dsh-agent-tool-presentation` 声明。按原有的 `config.mode` 选择注册表。

   | 原 `config.mode` | 注册表包 | 宿主配置项 ID |
   |---|---|---|
   | `native` | `@deepseek-ai/dsh-tool-registry-native` | `tool-registry-native` |
   | `ptc` | `@deepseek-ai/dsh-tool-registry-ptc` | `tool-registry-ptc` |

2. 在原作用域直接声明注册表。如果插件在 `apply` 中通过 `ctx.plugin()` 挂载选择器，请删除该调用和选择器的导入。不要在另一个插件内挂载 PTC 注册表。preset loader 可能无法发现它对 `ptcRuntime` 的依赖，导致继承的原生工具仍可直接调用。

   - **使用基础组合包的宿主。** 删除选择器配置项，复用已有的根注册表。为选中的配置项设置 `disabled: false`，为另一个设置 `disabled: true`。不要再插入第二个根注册表。
   - **未使用基础组合包的宿主。** 在 profile 中将选择器替换为一个注册表配置项。使用上表中对应的宿主配置项 ID。启动时按 ID 检查必需项。如果使用自定义 ID，缺少运行时可能只会触发警告。
   - **Preset。** 在该 preset 的 `plugins` 列表中替换选择器，保留配置项 ID。未指定根注册表的 preset 会继承最近的根注册表。

3. 替换配置项时，请删除 `config.mode`，并在创建该配置项的声明或 `insert` 中修改 `name`。覆盖已有配置项的补丁可以校验 `name`，但无法重命名插件。请更新或删除引用旧 ID、名称或模式的补丁。
4. 将 `package.json` 中的选择器依赖替换为组合包或插件实际加载的注册表包。版本需与已安装的 DSH 一致。宿主保留 `@deepseek-ai/dsh-tools`。该服务拒绝 `mode` 字段。
5. 使用 PTC 时，宿主必须提供 `systemPrompt` 和支持 TypeScript 的 `ptcRuntime`。为 agent（智能体）运行的程序还需要 `workingDirectory`。基础组合包通过 `@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-ptc-runtime-node` 和 `@deepseek-ai/dsh-working-directory` 提供这些服务。
6. 重启 profile。若 preset 提示 `waiting for ptcRuntime`，请在宿主中启用提供方。重新加载 Web 页面或重启 Desktop，刷新 preset 列表后再尝试激活。运行一个工具，确认原生模式直接调用该工具，或 PTC 模式通过 `run_code` 调用该工具。
