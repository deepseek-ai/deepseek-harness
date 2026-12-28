---
description: "通过声明式 preset 选择 Agent 的工具、提示词和技能。同一进程可以运行多种组合。配置失败会显示在列表中；现有 Agent 保留已经使用的组合。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-preset-registry

[English](README.md) | 中文

## 概述

通过声明式 preset 选择 Agent 的工具、提示词和技能。同一进程可以运行多种组合。配置失败会显示在列表中；现有 Agent 保留已经使用的组合。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

### 最小配置

```yaml
- id: agent-preset-registry
  name: '@deepseek-ai/dsh-agent-preset-registry'
  config:
    default: standard
- id: preset-standard
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: standard
    plugins: []
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `default` | 无 | 未显式指定时使用的 preset ID。未配置默认值时仍可读取已记录的选择。此时省略 preset 会返回 `agent-preset/no-default` 及可用的 ID |
| `selectedDefault` | 无 | 用户为新会话选择的默认预设，优先于 `default` |
| `chatEnabled` | `false` | 在选择菜单中显示声明了 `availability: chat` 的预设 |
| `legacyEnabled` | `false` | 在选择菜单中显示声明了 `availability: legacy` 的预设 |

Web 内置定义来自 `dsh-web-app` bundle，[`sdk-preset` profile](../../bundle/sdk-preset/README.zh.md) 挂载它们的生成拷贝。定义使用普通插件行；注册表不扫描目录，也不接受 preset 路径。profile patch 仍可能带有已废弃的 `modeSelectionEnabled` 字段；注册表未声明该字段，既不读取也不重写它。

`list` Remote 将内置模式排在自定义模式之前。组内先按 `order` 排序，再按 ID 排序。普通选项省略 `availability`。选择器省略 `hidden` 声明。名单同时提供历史模式的显示信息和传统模式开关控制的 ID。存在声明了 `availability: chat` 的预设时，名单还会返回 `chatEnabled`。只要已启用聊天模式，或用户或部署将其设为默认值，该字段为 true。

Web 和桌面端初始只提供智能体模式。导入的第一条 DeepSeek 对话加入工作区、打开聊天模式会话或选中聊天模式时，注册表会调用 `enableChat()`。缺少聊天模式声明或设置条目时会跳过写入，也不会重复写入。自动写入在后台执行，失败不影响会话，下次使用时会重试。手动启用会写入同一字段。[设置服务](../../settings/settings/README.zh.md)默认写入当前配置档。如果共享的 home 补丁覆盖了注册表配置，使用该补丁的配置档会共享这项设置。

新建会话时，注册表依次检查用户保存的选项和部署默认值，每次都先解析别名，再检查可见性。如果已配置的选项全部隐藏且智能体模式可选，则使用智能体模式。首选 ID 未知时返回 `agent-preset/not-found`。

选择器的显示规则不限制显式按 ID 选择。`select`、`read`、`resolve`、挂载、会话恢复和定时任务都将 `cordis` 作为 `standard`（传统模式）的别名，除非用户配置声明了自己的 `cordis`。新选择记录解析后的 ID，已有日志和投影保留原 ID。缺少定义时仍会报错。

注册表不写入任何声明。`read` Remote 把一条声明的子插件列表按 entry-list YAML 方言（含 `!!js` 条件）渲染回来，供客户端展示 preset 的组成；没有任何接口接受 YAML 写回。新建 preset 或覆盖内置 preset 都是 bundle 补丁：插入一行 `@deepseek-ai/dsh-agent-preset`，或按该行 id 写覆盖补丁，再用 `plugin_manager` 安装到 profile。智能体模式可在对话中编写这类 bundle。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

每个声明在启动时创建注册表拥有的 scope 和内存 Loader 树。更新或移除声明会让旧代际退役；Agent、子 Agent 和临时历史读取各自持有引用，最后一个引用释放后才销毁插件树。插件注册继承 preset scope，Agent scope 的父链接决定可见性；Agent loop 仍由宿主共享。

preset 的服务提供方及其消费方必须共享同一个 `cordis:group` 隔离 realm。条目局部隔离不会沿 Agent 注册 scope 传播：组外的普通 Context 查找（包括 `agent.ctx`）仍选择 Host realm。`agentPresets.serviceFor()` 显式检查保留的组合，不改变普通服务查找。

激活审计检查导入失败、缺失服务和向全局泄漏的服务。导入失败、激活失败和泄漏会拒绝挂载。等待 Host 服务的行保持挂载，每次读取和绑定都在 Host Loader 树结算后重新审计，因此启动顺序不决定结果。失败只禁用该定义的新绑定。`presetForSession(session)` 同步解析最新记录的预设 ID，未记录时返回 null。会话日志保存 preset ID 和之后的切换记录；重启恢复使用生效 ID 的当前定义，缺失时拒绝恢复。若会话已记录所请求的 preset 且正运行其当前版本，`select` 不做任何改动，也不追加切换记录或触发 `tools/change`。

会话在没有轮次运行、且没有轮次在已记录的 preset 之下开始过时可以换 preset：`select` 重新装配 Agent 并追加 `agent-preset/selected`，否则以 `agent-preset/locked` 拒绝。日志里没有 preset 记录的会话（例如由导入器或不带 preset 名单的 profile 写入的）不论已有多少轮次都可以选择。它的 Agent 在某个 preset 之下进入 `running` 时，注册表在该轮的 `turn/start` 之前追加选择记录，因此它在 preset 名单之下运行的第一轮就固定了 preset。`agentPresetSelectable` 投影把这一状态带给客户端；日志没有记录时，`composed` Remote 读取运行中的 Agent 当前装配的 preset。`label` Remote 读取会话生效预设的显示元数据，未记录或定义不可用时返回 null。

`inspectCompositions()` 读取本注册表仍保留的全部代际；传入 Agent 上下文时只选择它绑定的精确代际，在此没有绑定时返回空列表。每个 `AgentPresetInspection` 包含 preset ID、纯数据形式的活动模块引用及解析基址，以及泄漏的服务名。检查器查询运行中的服务，而不是模块级挂载表；结果不包含 Loader 树或 fiber。这些记录定义在 [composition-inventory.ts](src/composition-inventory.ts) 中。

| 文件 | 职责 |
|---|---|
| [index.ts](src/index.ts) | 注册、代际与 Agent 绑定 |
| [mount.ts](src/mount.ts) | 隔离插件树与激活审计 |

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Scope](../../core/scope/README.zh.md) — 注册隔离。
- [Agent](../../core/agent/README.zh.md) — 会话运行时。
- [Cordis](../../../docs/cordis-primer.zh.md) — 插件配置与生命周期。

<a id="model-experience"></a>
## 模型体验

### Preset 选择

#### 模型看到的内容

没有直接内容：所选 preset 的 `plugins` 拥有模型可见的工具和提示词片段。

#### Token 影响

本包自身没有；每个挂载的 `plugins` 行声明自己的工具和片段。

#### KV Cache effect

已有 Agent 保留插件和提示词。新 Agent 从当前定义构建前缀。为已有轮次的会话选择另一个 preset 会替换它的系统提示词和工具 schema，因此下一次请求与此前的请求没有共用的缓存前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- preset 不是安全沙箱：YAML 及插件可以执行 Host 代码。用户覆盖替换完整子插件列表，不自动合并内置列表的未来更新。进程退出后不保存旧代际的插件实现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
