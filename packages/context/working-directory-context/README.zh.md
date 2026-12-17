---
description: "验证 Session 的工作目录，并控制何时在运行时上下文中向模型提供该目录。"
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory-context

[English](README.md) | 中文

## 概述

`dsh-working-directory-context` 告诉模型它在哪个目录中工作。默认情况下，即使 Agent（智能体）关闭了可选运行时上下文，模型仍能看到工作目录。预设可以省略这一行，Host 仍会验证目录。每次请求之前，插件通过 [`dsh-working-directory`](../../session/working-directory/README.zh.md) 验证 Session 的目录，因此已消失的目录会先被替换为原始项目。`dsh-base` 与 `dsh-sdk-minimal` 两个 bundle 把它挂载在目录服务旁边。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在包含 `@deepseek-ai/dsh-working-directory` 与 `@deepseek-ai/dsh-system-prompt` 的组合中挂载此插件；它注入的正是这两个服务。[`required` 配置项](../../../docs/config-catalog.zh.md#deepseek-aidsh-working-directory-context)默认为 `true`。

```yaml
- name: '@deepseek-ai/dsh-working-directory-context'
```

若要在某个预设中省略目录行，保留 Host 配置项，在该预设中挂载本插件并设置 `required: false`，同时将 persona 的 `includeRuntimeContext` 设为 `false`。[聊天预设](../../bundle/web-app/presets/chat.patch.yml)使用这两项设置。若启用可选运行时上下文，目录行仍然可见。目录变更和恢复仍会单独排入通知。

该行给出经验证后由 `ctx.workingDirectory.get(session)` 报告的目录。使用实验性的 [`dsh-exec-host-policy`](../../experimental/exec-host-policy/README.zh.md) 插件时，只要 `ctx.execHostPolicy.canSwitchHosts(session)` 因 Session 只能使用一台机器而为 false，Session 选定的执行主机就是 Agent 唯一的机器，该行改为给出该主机上的目录。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释插件的设计；可观察行为见[使用本包](#use-this-package)。

### 设计理念

Host 在 `WORKING_DIRECTORY` 上下文顺序 100 处注册 `working-directory:current` 条目，不做变量插值；它还以 `prepend: true` 注册一个 `system-prompt/assemble` 监听器，因此该监听器位于最外层。对于带 Agent 的组装，该监听器先等待 `ctx.workingDirectory.ensure(agent, signal)`（它可能提交一次恢复并排入恢复通知），再运行内层监听器，然后以当前文本写入该条目：内层监听器删除了该条目时重新添加，文本被替换时予以覆盖。不带 Agent 的组装不含该条目。每次组装都通过 `ctx.get` 读取可选的 `ctx.execHostPolicy` 服务，因此插件在运行时不依赖 exec-host-policy。

作用域内设置了 `required: false` 的配置项会覆盖同名条目，验证仍由 Host 的监听器执行一次。提示词注册表在组装监听器运行完毕后和请求准入时都会应用该作用域的设置。释放覆盖项后，Host 条目重新生效。

释放 Host 配置项会移除其条目与监听器。此时仍在进行的组装会以 `WorkingDirectoryError` `WORKING_DIRECTORY_UNAVAILABLE` 拒绝。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：上下文条目与组装监听器 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级约定不够用时阅读以下页面。

- [工作目录](../../../docs/subsystems/working-directory.zh.md)——目录选择、恢复与模型上下文。
- [`dsh-working-directory`](../../session/working-directory/README.zh.md)——本插件借以验证并读取目录的目录服务。
- [`dsh-exec-host-policy`](../../experimental/exec-host-policy/README.zh.md)——执行主机选择与 `canSwitchHosts`。
- [context 组地图](../README.zh.md)——相邻的请求上下文包。

-----

<a id="model-experience"></a>
## 模型体验

### 工作目录上下文

#### 模型看到的内容

模型通过用户上下文中的一行文字获知目录。`<path>` 是 Session 的目录；当 `ctx.execHostPolicy` 报告模型无法切换主机时，则是所选执行主机上的目录。路径使用 JSON 引号且从不插值，因此目录名中的 `{{name}}` 保持字面值，提示词组装中的变换也无法删除或替换这一行。

##### 运行时上下文行

```markdown
Current working directory: "<path>".
```

#### Token 影响

目录可见时，在运行时上下文快照中占一行。目录变化、恢复，或改变所给出目录的主机选择会追加一份快照；目录未变化时不添加任何内容。

#### KV Cache 影响

该行不进入系统提示词，因此缓存的前缀在任何目录下都相同；可见的目录值变化时会在保留的历史之后追加一份运行时上下文快照。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **原始项目缺失**：Session 的目录与原始项目均不可用时，`ensure` 会拒绝，在[恢复或选定](../../session/working-directory/README.zh.md#known-limitations-and-deferred-work)某个目录之前，每个模型轮次都会失败。
- **给出执行主机时也验证本地目录**：即使该行给出的是执行主机上的目录，插件也会对 Session 的本地目录调用 `ensure`。恢复会记录一条不带 `host` 的 `workspace-root/change`，这会选择本地主机，因此该行和之后的工具调用都回到本机。
- **主机目录不会重新验证**：该行按选择记录给出执行主机上的目录；请求之前不会检查该目录是否仍存在于该主机上。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
