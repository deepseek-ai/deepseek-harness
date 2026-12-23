---
description: "会话面板的「后台任务」分栏：可展开的流式输出面板、位于已折叠的已结束列表上方的进行中行，以及无保留输出的已结束任务的静态行。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-jobs

[English](README.md) | 中文

## 概述

`dsh-client-ui-jobs` 在会话面板的「后台任务」分栏中展示本会话的后台任务，包括生命周期、耗时、进度与终态详情。进行中的任务和保留了输出的已结束任务提供可展开的输出面板；收起即停流。进行中的行在标签下方展示类型、当前进度与持续更新的时长。已结束的行折叠在计数之下；没有保留输出的任务保持静态，包括回答已交给模型的 subagent。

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

通过 web-app 清单加载本插件。它注册 [`sessionPanelActivities` 服务](../ui-session-panel/README.zh.md#session-island)的 `background-jobs` 活动（`order: 300`，标题为「后台任务」），把该会话的每个任务列为一条活动项：`running` 或 `stopping` 任务为 `running`，退出码为 `0`（或无退出码）的 `completed` 任务为 `done`，非 0 退出码的 `completed` 任务与 `failed` 任务为 `failed`（悬停卡片显示简要退出原因），`killed` 为 `canceled`；已结束任务设置 `weight: 0`，在面板条目拥挤时优先折叠其历史记录。因此，有任务在运行或停止中且面板未显示时，面板开关显示终端图标和这些任务的数量，没有其他活动存在进行中的工作时还显示标题「后台任务」；开关或面板保持该会话期间，该活动维持任务列表订阅。在会话看得到至少一个 job 之前，该分栏不渲染任何东西，面板因此连同标题一起隐藏它，普通对话不会为未使用的能力显示分栏。

进行中的行排在最前（最近开始的在前），后接按状态变更时间从新到旧排列的已结束行，组成单一列表。计入预算的活动项总数不超过 10 时，面板完整展开全部行且不显示折叠控件；超过 10 项时，面板按被折叠项总权重由低到高选择性折叠分栏直至可见项不超过 10（被折叠的分栏最多显示四行进行中行，并在下方提供带前置箭头的紧凑「展开」／「收起」切换，隐藏后再次显示面板时保持选择）。已展开的行在被折叠期间停止观察输出。每行只占 28px 一行：状态图标、标题（存在 `description` 时显示描述，否则回退为 `label`）、自动计算的已运行或相对时间、支持悬停的设备上悬停显示的停止按钮，以及可观察行末尾的展开箭头；点整行（包括箭头）都能展开或收起。标题放不下时在行内以省略号截断而不做跑马灯滚动；停止按钮悬停 500ms 后显示其操作说明。指针在行上停留 500ms 后，悬停卡片以 `description` 为标题（缺省时为任务类型，如「Bash 任务」），下方依次显示状态、等宽字体的命令预览（通过 `conversation.session.panel.activity.item.details` 渲染，最多 4 行且上限 200 字符）以及已结束任务的耗时；展开输出面板可查看完整命令并复制；指针停在停止按钮上时不显示悬停卡片。

按下可观察的行会展开其输出面板，再次按下则收起；同一时间只展开一行。有任务进行中时，已运行时间每秒更新一次；已结束行的相对时间定期刷新。

### 一 job 一行

`ctx.jobs` 镜像的 `job.list` 流是唯一名册：每个 `JobView` 行携带生命周期、时长、实时 `progress` 行或终态 `detail`，以及其保留字节数——进行中的 job，或留有保留输出的已结束 job，就是行可展开的依据。不存在需要 join 的第二份名册。

运行中的 job 行还带一个两击式停止控件，在支持悬停的指针设备上默认隐藏、悬停该行时显示，提示只写「停止」而不带命令：首击武装为纯文字「停止」按钮（桌面端移出该行或失焦时自动复位，触屏 4 秒后自动复位），确认击调用 `ctx.jobs.kill`，行状态经名册流收敛（先保持 `running`，再以 `canceled` 进入已结束列表，其 detail 携带 `cancelled by the user`）。kill 被拒绝时显示「无法停止」四秒。该 kill 不在模型的播报台账里认领任何东西，任务的 owner agent 因此照常收到标准完成通知——模型被明确告知用户停止了它的任务，而不是留给它去猜（[参考](../../jobs/tool-jobs/README.zh.md)）。

### 展开的面板

展开可观察的行会从 `ctx.jobs`（由 `dsh-api-job-controller` 安装）打开该 job 的输出观测流，注入内嵌终端面板。面板复制的是命令（不是输出），命令与输出行完整换行，输出在固定高度内滚动而非折叠，且不绘制自己的运行状态点——上方的行承载状态。保留缺口与流中断在面板上方渲染为提示。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

一项 [`sessionPanelActivities`](../ui-session-panel/README.zh.md#session-island) 活动（`id: 'background-jobs'`，`order: 300`）向会话面板提供每条任务的状态、标签、`time`、已结束项 `weight: 0`、停止回调、展开操作与悬停元数据，同时以 keyed 插槽提供会话岛图标（`conversation.session.panel.activity.icon`）、等宽悬停命令预览（`conversation.session.panel.activity.item.details`）以及按需挂载的输出面板（`conversation.session.panel.activity.item.content`）。所有数据经 `ctx.jobs` 到达——组件不持有任何传输状态。名册流跟随 `sessionPanelActivities` 的活跃持有，而 `JobOutputPanel` 仅在对应行展开期间打开该任务的输出观测流。

| 文件 | 角色 |
|---|---|
| [`src/client/JobActivityViews.tsx`](src/client/JobActivityViews.tsx) | 活动投影（`jobActivities`）、等宽悬停命令预览（`JobHoverCommand`）与按需挂载终端输出面板（`JobOutputPanel`） |
| [`src/client/index.ts`](src/client/index.ts) | `sessionPanelActivities` 注册、keyed 活动插槽注册与词典 |
| [`src/client/locales.ts`](src/client/locales.ts) | `job` 命名空间文案（zh 为事实源） |

后台任务行使用[嵌套几何规则](../../../docs/ui-radius.zh.md#nested-hover)中的标准菜单项圆角；带底色运行行内的控件保留紧凑圆角。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`dsh-api-job-controller`](../../api/job-controller/README.zh.md) —— 行、面板与停止控件背后的 `job.list`、`job.follow` 流、`job.kill` Remote 与 `ctx.jobs` 服务。
- [`dsh-jobs`](../../jobs/jobs/README.zh.md) —— 拥有环与投影语义的注册表契约。
- [`dsh-client-ui-session-panel`](../ui-session-panel/README.zh.md) —— 为本分栏排序、绘制标题并负责滚动的会话面板。
- [`dsh-client-ui-primitives`](../ui-primitives/README.zh.md) —— 面板所配置的 `TerminalBlock` 表面。

-----

<a id="model-experience"></a>
## 模型体验

无。本包为人类渲染宿主观测到的状态与实时输出，不触碰任何提示词、消息、schema、流或工具结果。模型对同一工作的视图仍在 [`dsh-tool-jobs`](../../jobs/tool-jobs/README.zh.md)。

#### KV 缓存影响

无；本包从不组装或发送 provider 请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定当前包约束，不是任务清单。

- **不渲染 channel 标签**——stdout 与 stderr 块拼接为一条流；按 channel 着色是展示层的后续工作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作语境——点击展开</summary>

无。

</details>
