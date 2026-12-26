---
description: "在 Web 会话面板的「共享任务」分栏中查看共享任务板。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-agent-team

[English](README.md) | 中文

## 概述

此包为会话面板添加「共享任务」分栏，位于「子智能体」与「后台任务」之间。Host 投影帧持续更新任务状态，无需刷新控件。普通 subagent（子智能体）导航负责成员列表和队友对话。Web bundle 默认加载此包；它不添加模型可见输入。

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

在根会话的模型与推理等级菜单中选择**智能体团队协作**，进入二级设置面板后打开**开启智能体团队协作**。一级行显示已保存的开启／关闭状态，不改变选择；状态文字与其 12px 箭头使用相同的前景色。设置面板将开关放在共享任务协调、复杂任务效果与 token 开销的说明上方；说明使用普通正文，并作为开关的描述，不使用信息 tooltip。打开设置面板时聚焦可用的开关。当前 Session 保存成功后，开关通过设置服务将同一选择写入 `agent-team.defaultEnabled`。新根 Session 使用这个默认值，重启后也生效。其他已有 Session 保留各自的模式。若设置服务不可用或默认值保存失败，当前 Session 仍保留这次选择。

开启后，打开根会话的会话面板，即可在「子智能体」分栏查看成员，并在其下方的「共享任务」分栏查看任务。子会话保留子智能体导航，不显示 Team 开关，包括尚未发现子代理地址时。任务板读取当前 Session 的 `agentTeam` 投影，因此只在自身投影已开启的 Session 中显示。「共享任务」分栏先列进行中的任务，再列待处理的任务，各按任务原顺序；最后是已完成的任务，原顺序靠后的在前，因为任务没有完成时间。当所有活动分栏总项数超过 10 且面板选中本分栏自动折叠时，本分栏最多显示五个活跃任务并在下方显示可点击的「展开」／「收起」文字切换，该选择在 Session 内保持，隐藏后再次显示面板也不变。会话没有共享任务且没有任务记录错误时，隐藏「共享任务」分栏，与「子智能体」分栏互不影响。关闭后保留任务和子代理。开关所在整行在悬停时高亮，点击可切换状态。开关调用 `remote.agentTeams.setEnabled`，等待保存后的投影更新，失败由菜单宿主提示；锁定或保存中不能通过整行切换。

会话记录过模型请求后，从菜单开关关闭团队需要确认；仅选择模型不会触发确认。请求历史尚未加载时，开关暂不可操作。弹窗说明工具、协作与可能的缓存影响，不会删除任务记录。取消、按 Escape 或关闭弹窗都保持团队状态不变。弹窗关闭后，焦点回到模型选择按钮。即使菜单已关闭，确认操作仍针对最初的会话。只有会话保存失败时，弹窗才会保留错误供重试。会话保存成功后弹窗关闭，若设置服务未能确认默认值已保存，则显示短暂提示。Team 模式没有斜杠命令；菜单切换不会生成 `command/run` 或 `command/done` 记录。

Chat 隐藏历史 `/team on` 和 `/team off` 记录中尚未完成或执行成功的回执。失败回执仍显示 Agents 图标、本地化的“智能体团队协作”标题，以及本地化的失败前缀和已记录原因的首个非空行，不翻译原因原文。展开回执可查看完整原始错误。参数无法识别或缺失时仍显示回执。

[Web bundle](../../bundle/web-app/README.zh.md) 默认加载本包。Web Client loader 挂载 `/client` export；root Host export 不执行行为，本包也没有用户配置字段。

### 查看任务板

待处理的 pending 任务（包括可开始和被依赖阻塞的）使用 `waiting`，进行中的任务使用 `running`，已完成的任务使用 `done`，投影失败使用 `attention`；由于共享任务没有状态变更时间戳，每条均设置 `time: null`，面板因此不显示耗时或相对时间。

面板根据本包注册的 `sessionPanelActivities` 活动绘制标题与灰色总计徽章，将活跃任务排在已完成任务之前组成单一平铺列表（所有活动分栏总项数不超过 10 时全部展开，否则按被折叠项总权重由低到高选择性折叠直至可见项不超过 10）。紧凑只读行在 28px 的一行中显示主题、状态图标和展开箭头，主标题 13px；展开详情（通过 `conversation.session.panel.activity.item.content` 的 `shared-tasks` 键渲染）使用 12px 文字，并从标题边缘开始。指针在收起的行上停留 500ms 后，悬停卡片显示完整主题、状态、描述和负责人。任务行遵循面板的列：状态图标中心距行起始 14px，标题从 30px 开始，箭头中心距行末端 14px。所有任务详情初始关闭，打开一项会关闭上一项。详情仅显示完整描述（如有），下方以单行显示负责人标签和负责人名称，两者使用相同颜色，间距为 4px。过长的负责人名称以省略号截断，仅在被截断时通过工具提示显示完整内容。负责人的工具提示在悬停 500ms 后显示。负责人显示任务保存的 `ownerName`，例如 `lead` 或 `reviewer/checker`，不依赖已加载的 subagent 目录。缺少 `ownerName` 时显示 `ownerId`；两个字段都没有时显示本地化的无负责人标签。会话面板负责任务板滚动，任务列表与详情不单独滚动。Agent 通过工具修改任务；面板不提供修改控件。投影失败作为一条 `attention` 活动项报告，即使没有任务也始终立即显示在分栏顶部。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Client export 通过 Cordis effect 注册语言字典、`sessionPanelActivities` 活动（`id: 'shared-tasks'`、`order: 250`、`showOnIsland: false`）、按键注册的 `conversation.session.panel.activity.item.content` slot，以及模型菜单 slot；它不挂载 Remote namespace。[模型菜单](../ui-model-selection/README.zh.md#use-this-package)负责面板导航和焦点返回；Team 通过 `conversation.input.model.teamIcon` 提供触发按钮图标、通过 `conversation.input.model.options` 提供一级摘要，并通过 `conversation.input.model.pane` 的 `agent-team` 键提供设置内容。销毁插件 fiber 会移除这些注册。

会话面板负责 `shared-tasks` 活动分栏的显示、分组、折叠、滚动和关闭。该活动从 `ctx.sessions` 读取当前 Session 的 `agentTeam` 投影，并在启用时将未删除的任务和任何投影错误投影为 `SessionPanelActivityItem` 行；`TeamTaskContent` 通过 `useProjection('agentTeam')` 读取同一投影。任务 ID、依赖、准备状态、写入范围及其提示仍保留在任务数据中，但不作为详情字段显示。

[Chat 可见性策略](../ui-chat/src/client/contract/chat-visibility.ts) 仅隐藏名称为 `team`、已记录参数去除首尾空白后恰为 `on` 或 `off`，且尚未完成或执行成功的历史命令。其余回执在执行中显示本地化摘要，成功时保留原始结果文本，文本为空则使用本地化的完成提示。渲染既不读取当前 Team 投影，也不解析英文结果文案。过滤与本地化仅影响 Chat 展示：命令记录、日志、轨迹和原始错误均保持不变。

| 文件 | 职责 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | 语言字典、会话面板分栏和模型菜单注册 |
| [`src/client/TeamBoard.tsx`](src/client/TeamBoard.tsx) | 从投影派生的任务区 |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的面板与命令文案 |
| [`src/index.ts`](src/index.ts) | 不执行行为的 Host entry |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Web bundle](../../bundle/web-app/README.zh.md)——默认挂载本 Client plugin。
- [Agent Teams 服务](../../team/agent-team/README.zh.md) — 任务和投影行为的权威来源。
- [会话面板](../ui-session-panel/README.zh.md)——承载「共享任务」分栏并绘制其标题。

-----

<a id="model-experience"></a>
## 模型体验

无直接影响，因为该浏览器 projection 不注册面向模型的输入。

#### KV Cache 影响

无直接影响；Team 工具与普通会话提交负责后续任何模型可见用途。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **无邮箱时间线** — 面板显示任务，不显示消息。
- **没有 lifecycle 或 workspace control**——panel 不能 spawn、rename、delete 或 interrupt teammate，write scope 仍只是提示性 metadata。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
