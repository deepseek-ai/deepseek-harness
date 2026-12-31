---
description: "为 Web 或桌面端会话选择智能体模式或聊天模式，设置新任务默认值，查看各模式的工具与配置。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-agent-preset

[English](README.md) | 中文

## 概述

为 Web 或桌面端会话选择智能体模式或聊天模式，设置新任务默认值，查看各模式的工具与配置。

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

在**设置 → 会话模式**中，智能体模式排在首位，也是新任务的默认模式。智能体可以编写代码、撰写文档、分析数据。开启「自动电脑操作」后，它还可以操作你授权的应用。点击卡片可设置新任务的默认模式，并同步到当前空白任务。若部署没有指定默认模式，新任务的选择器会显示「选择模式」。**显示代码工作视图**独立生效。

点击「内置」右侧的**高级设置**，面板从上到下列出聊天模式和传统模式的开关。可以单独打开或关闭**启用聊天模式**。在你手动设置之前，使用聊天模式或打开从 DeepSeek 导入且尚未选择模式的对话，都会自动打开该开关。若聊天模式是默认模式，请先选择其他默认模式再关闭。关闭后会清除暂存的聊天模式选择，当前空白聊天任务会切换到可用的默认模式。已开始的对话保留原模式。打开旧聊天或导入的对话时，开关仍保持关闭。

打开**启用传统模式（原标准模式）**开关，选择器和设置页就会增加传统模式。该开关默认关闭。关闭开关时，由 Host 确定新任务的默认模式。在内置配置中，若传统模式是默认模式，关闭开关后改用智能体模式。关闭开关时，选择器会清除由该开关控制的暂存选择。若刷新后的列表提供了默认模式，当前使用这些模式的空白任务也会切换到该模式。启用传统模式时保留当前生效的默认模式，包括自定义模式。若更新被拒绝，保留已保存的设置并显示错误。自定义模式仍可在独立分组中选择。

每张卡片都提供**查看配置**，以只读的 Loader YAML 展示声明的插件，包括 `!!js` 条件。加载失败的预设仍可查看，方便用户检查诊断信息指向的声明。按 Escape 只关闭查看器并把焦点还给卡片。离开设置页会清空查看器，迟到的读取结果不会重新打开它。

若唯一可用的模式已选中，新任务和输入框都隐藏选择器。有其他模式可选时，已有轮次但没有 preset 记录的会话（例如导入的 DeepSeek 会话）在输入框工具行的访问模式旁边显示同一个选择器。它显示 Host 为该会话的 Agent 装配的 preset，选择立即生效。选择器保留到有轮次在已记录的 preset 之下开始为止；之后由会话标题栏显示该 preset。选择器显示期间，标题栏不带 preset 标签。输入框工具行不超过 620px 时，选择器只显示图标、不显示 preset 名称，使工具行保持一行；名称仍是它的无障碍名称。

标题栏标签的提示在悬停 500ms 后显示 preset 的名称和描述，点击或点按会固定该提示。标题行不超过 540px 时（例如在手机上），标签只显示图标、不显示 preset 名称，因此名称要在提示中查看；名称仍可供辅助技术读取。

输入框的选择器同时提供内置智能体模式和聊天模式时，会显示一条引导介绍各自的能力。关闭引导或选择模式后，浏览器会在 `localStorage` 中保存 `dsh.agent-preset.composer-notice-dismissed`，所有会话都不再显示引导。点击引导会把焦点交给编辑区。这次点击或首次输入会在当前会话中隐藏引导，直到页面刷新。菜单打开时也会暂时隐藏引导。输入框宽度不超过 460px 时，引导与工具行的起始边对齐。

即使菜单不再列出原预设，标题栏和两个选择器仍可显示会话的当前模式。具名覆盖项保留自己声明的名称和描述。Host 以记录的预设 id 为键提供显示元数据，其中包含本地化所用的实际预设 id。在内置配置中，原创造模式的会话显示传统模式，使用 `minimal` 的会话显示极简模式。

内置的智能体模式、聊天模式和传统模式卡片提供包含示例的只读指南。各页签保留各自的滚动位置，关闭后焦点回到打开指南的控件。默认徽标取代卡片的分组徽标。粗指针设备完整显示描述，其他设备最多显示四行，悬停可查看全文。

设置中的**让 Agent 创建会话模式**和**插件 → 添加插件**下的**让 Agent 创建插件**都打开一个智能体模式任务。两个入口都会在当前或最近使用的工作区中将可编辑的提示词追加到草稿，不发送消息。若两者都不存在，应用会提示用户选择工作区。两个入口均不更改默认值。智能体模式不可用时，插件菜单会说明原因。仅在智能体模式可用且会话流程已挂载时，设置中才提供创建入口。

在桌面端，模式选择器中的直接选择切换到另一个内置 preset 时，可选的[产品埋点](../product-analytics/README.zh.md)服务会收到 `agent_preset_switch`：未绑定 Session 的选择在暂存给下一个 Session 时计入，已绑定 Session 的选择在 Host 应用后计入。事件携带按 preset id 映射的来源与目标类别（`cordis` 记为 `creator`；`chat`、`ptc`、`minimal`、`standard` 保持原 id；其他 id 记为 `other`），以及选择时已知的代码工作工具设置。选择自定义目标、被拒绝的选择、Host 最终落在其他 preset 的选择、默认值修改及其空白 Session 同步均不报告；来源模式或代码工作工具设置未知时做出的选择同样不报告。不采集自定义 preset 的 id 和名称。

内置卡片按智能体、聊天、传统的顺序单列排列。打开或关闭某种模式时，其他卡片的宽度保持不变。自定义卡片在下方单独按网格排列。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

此界面插件的 Host 端通过[设置服务](../../settings/settings/README.zh.md)保存 `ui-agent-preset.chatEnabled`。该偏好未设置时，若会话已记录内置聊天模式，或用户恢复了导入的对话，插件会自动启用聊天模式。客户端只在选择器和设置卡片中过滤内置聊天模式。用户或部署设为默认的聊天模式保持可见。替换用户已保存的聊天默认值时，界面偏好会保留之前的选择。具名覆盖项保持原有的可见性。

插件注册仅供 Host 使用的布尔投影 `hasDeepSeekChatHistory`。如果 `assistant/message` 中的 `source.provider` 和 `source.model` 均为 `deepseek-chat-export`，或者 `turn/end` 中的 `reason.kind` 为 `error` 且错误码以 `DEEPSEEK_EXPORT_` 开头，投影值就变为真。这样也能识别没有有效回复的导入对话。插件只在恢复没有预设记录的会话时读取该标记。

`agentPresets/list` 提供列表并标记当前默认值，`agentPresets/read` 为查看器提供一条声明的 YAML；默认值的修改写入 `agent-preset-registry` settings 命名空间。选择器、空白会话同步和只读会话标签使用记录的 preset 标识；会话没有记录时，输入框的选择器用 `agentPresets/composed` 读取它的 Agent 当前装配的 preset，`agentPresetSelectable` 投影为 true 且 `sessionListMetadata` 记录了已开始的轮次时，显示输入框的选择器而不显示标签。这两个值在会话第一个 `turn/start` 的同一帧里变化，所以新会话从新会话选择器直接到标签，不显示输入框的选择器。连接重置和设置更新会刷新列表。传统模式开关使用读取列表前获取的设置版本。若设置版本更新，开关会暂时禁用，直到列表刷新。读取期间若收到更新通知，客户端会丢弃该次读取结果并重新读取。若列表读取失败，或可选项和 `unavailable` 都未包含会话记录的预设 id，会话标签会通过 `agentPresets/label` 请求显示元数据。仅当会话、记录的预设和列表都未变化时才使用返回的结果。读取失败时，标签保留内置模式的本地化名称或预设 id。

`CreatePluginMenuItem` 向 `plugins.add.actions` 贡献菜单项，先关闭菜单再打开草稿。两个创建入口都向 `uiWorkspace.startSession` 传入 `agentPreset: 'ptc'`。若主区的空白任务已列出其他预设，导航会打开另一个空白任务。暂存选择在应用后即清除。切换被拒绝时，共享的 `Toast` 会显示原因。

`AgentPresetSeatController.select()` 与 `apply()` 返回本次尝试的结果：Host 提交暂存 preset 时为 `applied`；没有当前 Session 时为 `staged`；忙碌、没有暂存选择、Session 的 preset 已固定或已使用该 preset，或 Host 最终落在其他 preset 时为 `unchanged`；Host 拒绝时为携带原始原因的 `refused`。已开始的 Session 不接收暂存选择，因为它指的是下一个新 Session 的 preset；在 preset 仍可更换的已开始 Session 上做的选择直接交给 Host。选择器注入的 `select` 根据该结果报告 `agent_preset_switch`，并且只返回拒绝原因。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Scope](../../core/scope/README.zh.md) — 注册隔离。
- [Agent](../../core/agent/README.zh.md) — 会话运行时。
- [Cordis](../../../docs/cordis-primer.zh.md) — 插件配置与生命周期。

<a id="model-experience"></a>
## 模型体验

通过选定的 preset 间接影响模型，其插件拥有模型可见能力。

#### KV Cache effect

选择变更只影响之后的任务，已有插件与提示词保持不变。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- 配置查看器只支持读取。bundle 可以声明新预设，也可以按行 id 覆盖内置预设。覆盖会替换整个子插件列表。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
