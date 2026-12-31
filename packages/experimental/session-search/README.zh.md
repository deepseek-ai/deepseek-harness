---
description: "为智能体提供搜索和读取当前工作区历史会话的工具。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-session-search

[English](README.md) | 中文

## 概述

为 agent（智能体）提供五个只读工具，用于搜索和读取当前工作区的历史会话。搜索使用 Host 的会话搜索索引。Web 和 Desktop 随附此实验性插件，默认关闭。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在**插件**页展开**实验性**分组，选择**会话搜索**，再选择**启用插件**。DSH 使用随附版本，无需下载。选择**停用插件**后，DSH 会移除对应的配置层，插件仍列在**实验性**分组中。

要通过 [profile](../../boot/app-boot/README.zh.md#profiles) 启用此组合包，请在该 profile 的 `package.json` 中将 `@deepseek-ai/dsh-experimental-session-search` 加入 `dsh.profile.bundles`。未开启 HMR（热模块替换）时，需重启应用才能使更改生效。

开启 HMR 后，启用或关闭组合包会在运行中的 Host 注册或移除五个历史会话搜索工具。内置 `chat` 预设不提供这些工具。在 `minimal` 等其他内置预设中，变更从下一次模型请求起生效。

此配置包启用智能体的搜索工具。没有它时，侧边栏也搜索同一索引。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 插入 Host 组 `optional-session-search`，在全局工具层注册这些工具。后续配置补丁可以按 id 覆盖其条目。[配置组合器](../../boot/app-boot/README.zh.md) 负责补丁顺序和错误处理。

该组只挂载这些工具。它们通过 Host 的 `ctx.sessionSearch` 搜索，并通过 Host 的 `ctx.sessionQuery` 读取追踪与事件，因此关闭组合包时不会释放任何索引。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[能力实现](../tool-session-query/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

间接影响，通过[能力实现](../tool-session-query/README.zh.md) 贡献模型上下文和结果。

#### KV Cache 影响

此配置层不直接添加请求内容；能力实现负责工具目录、提示和结果的缓存影响。如果切换组合包改变了运行中会话的工具列表，该会话已缓存的请求前缀会失效一次。

## 已知限制与暂缓工作

<a id="known-limitations-and-deferred-work"></a>

- 搜索仍仅限获授权的工作区。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

无。

</details>
