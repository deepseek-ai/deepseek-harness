---
description: "记录 Session 跟随的已保存环境，让它的其余目录与环境保持一致，在这些目录下授予 workspace-write，并在模型上下文中列出它们，面向组合多目录 Session 的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-environment

[English](README.md) | 中文

## 概述

记录并应用 Session 跟随的已保存环境。Session 的日志用 `environment/change` 写明它跟随哪个环境，这个 Session 事件由本包声明；环境的目录存放在工作区注册表里。每轮开始时，本插件为日志里没有记环境的 Session 记下环境，并列出环境的目录；它让 `workspace-write` 可以修改其中可用目录下的文件，并在模型上下文中列出同样的目录。`dsh-base` bundle 会挂载它。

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

基于 `dsh-base` 的 profile 已经带有本插件。其他组合把它与 `agents`、`fs`、`sandboxPolicy`、`sessionProjections`、`systemPrompt` 的提供方一起挂载；它没有配置。

```yaml
- name: '@deepseek-ai/dsh-session-environment'
```

[工作区注册表](../../workspace/workspace/README.zh.md)是可选的，目录存放在它那里。挂载了它的组合里，本插件跟随它保存的环境；其他组合里，例如恢复已存 Session 的 headless 运行，Session 的日志保留这条记录，但没有其余目录。

### Session 可以使用哪些目录

Session 的其余目录，是它跟随的环境里除 Session 起始目录以外的目录，按环境的顺序排列。日志里没有记环境的 Session，以及环境已不在注册表里的 Session，没有其余目录。本插件在注册之前去掉：

- 在自身物理路径下不是现存目录的目录。沙箱拒绝不存在、不是目录或经由符号链接到达的可写根，那样会拒绝该 Session 的每一次受限操作；
- Session 的主文件夹（即会话头记录的目录）以及它里面的任何目录。Session 在主文件夹里工作时，工作区根已经覆盖这些文件。被 Host 操作移到别处（例如进入工作树）的 Session 在它移到的目录里工作，不能写主文件夹，除非另一个列出的目录包含主文件夹；
- 被另一个保留下来的目录包含的目录。

环境里包含主文件夹的目录会保留，因此整个外层目录可写，Session 在主文件夹的工作树里工作时主检出也可写。

保留下来的每个目录按环境的顺序通过 `ctx.sandboxPolicy.registerWritableRoot` 授权，本插件自己的运行时上下文贡献向模型列出同样的目录。授权遵循该方法的规则：只对该 Session 生效，只影响之后解析策略的操作，不随 Session 存储。`read-only` 下不授予写权限，目录仍会列出。无法检查的目录按不存在处理；本插件对每个 Session 和目录记录一条警告。

### 何时列出和检查目录

本插件在两个时刻从注册表列出环境的目录：第一次读取某个 Agent 时，以及每一轮的第一步。第一次读取发生在创建 Agent 时（包括恢复、fork、清空和压缩），在 Agent 接受输入之前。已经在运行的那一轮保持它开始时的列表，之后不再收到消息的 Session 永远不变，替换环境的资源不写任何 Session 事件。

每次模型请求之前，在 `agent/pre-step` waterfall 中，每一步一次，本插件检查列出的目录：消失的目录停止授权和列出，回来的目录重新授权和列出。检查同样不写事件。

在本插件挂载之前就存在的 Agent，在它的下一次模型请求时读取。销毁 Agent 或卸载本插件会移除注册；此时仍在进行的读取不再注册任何目录，卸载会等待它结束。

### 何时记录环境

这条记录是一条 `environment/change` Session 事件，只带环境的 id。最后一条事件决定 Session 跟随哪个环境，没有这条事件的 Session 不跟随环境。事件只写环境的标识：环境的目录留在工作区注册表里，所以事件本身不授予任何权限，也不进入模型对话。本包声明这条事件，并用仅 Host 可见的 `environment` Session 投影折叠它；fork 随复制的事件继承这条记录。

本插件在一轮的第一步、列出目录之前写入这条记录，并且只为日志里没有记环境的 Session 写：

- 属于某个工作区的 Session 记下该工作区的默认环境，不论 Session 的起始目录在哪里；
- 子 Agent 的 Session 记下创建者日志里写明的环境，前提是创建者当时有存活的 Agent。

两条规则都不适用的 Session 不跟随环境，下一轮会再判断一次。加入工作区不写任何内容：在工作区里创建的 Session 从第一轮起带有这条记录，在本插件出现之前保存的 Session 和导入的 Session 从下一轮起带有。此后 Session 按 id 跟随这个环境，所以环境换了主目录不会让它停止跟随。起始目录不在环境任何目录里的 Session，会得到环境的全部目录。记录写不进去时会记录日志；这一轮没有其余目录，下一轮再写。

本插件从不替换或移除已记录的环境，也没有任何操作能让 Session 改为跟随另一个环境。删除工作区会删除它的环境：跟随它的 Session 保留这条记录和自己的目录，从下一轮起没有其余目录。Session 自己的主文件夹和当前目录从不移动。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本插件先注册 `environment` 投影，再安装监听器，监听 `agent/created`、`agent/pre-step` 和 `agent/disposed`。在 `agent/pre-step` 中，它先在第 1 步记下尚未记录的环境并列出环境的目录，再检查列出的目录，然后调用 `next()`，所以循环为这次请求刷新上下文时，渲染的已经是这一步记录和注册的内容。同一个 Session 的读取逐个进行，失败的读取会记录日志，记录和注册保持原样。本插件为每个 Session 保存列出的目录、已注册的目录及其所属的 Agent；它的 `session-environment:other-directories` 上下文在每次请求时渲染已注册的目录，没有时不贡献任何内容。所有注册都归本插件的上下文所有，卸载本插件会全部移除；卸载先取消并等待某一步已经开始的读取。

| 源文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `environment/change` 事件及其投影、监听器、每个 Session 的注册，以及为尚未记录环境的 Session 写入记录 |
| [`src/directories.ts`](src/directories.ts) | 对环境目录的三条过滤 |
| [`src/follow.ts`](src/follow.ts) | 环境的哪些目录是 Session 的其余目录 |

本包不发布运行时不变量伴随模块：授权归沙箱策略所有，环境及其目录归工作区注册表所有。本包只把环境的 id 存进 Session 日志，并根据自己授权的目录渲染上下文里的那一句。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [沙箱策略](../../sandbox/sandbox-policy/README.zh.md)——注册规则和模型可见的策略文本。
- [工作区注册表](../../workspace/workspace/README.zh.md)——工作区以及每个工作区拥有的默认环境。
- [模型决策](../../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.zh.md)——为什么 Session 的日志按 id 写明环境，以及为什么每次创建都重新注册授权。

-----

<a id="model-experience"></a>
## 模型体验

### Session 的其余目录

#### 模型看到什么

Session 至少有一个已注册目录时，运行时上下文快照里有一条 `session-environment:other-directories` 贡献，位于工作目录和文件策略之间：`Other directories of this session: <JSON array of absolute paths>.`，按环境的顺序排列。可选的运行时上下文被关闭时它仍然保留；没有其余目录的 Session 不会收到这条贡献。它是必出的，理由和工作目录那条贡献相同：两者说的都是 Session 在哪里工作。沙箱策略的 `sandbox:policy` 上下文是可选的，Session 的模式为 `workspace-write` 时在 `Additional writable directories` 中列出同样的目录；`read-only` 和 `danger-full-access` 下它不列任何目录，所以只有这一句在每种模式下都列出这些目录。

#### Token 影响

一句话，长度随已注册的路径而定，出现在第一次请求以及列表变化后每次请求的上下文消息里；没有其余目录的 Session 为零。

#### KV Cache 影响

稳定的系统提示词不受影响。注册被添加或移除时，这条贡献和策略贡献都会变化，于是在保留的历史之后追加一份完整的上下文快照；之前的消息保持已缓存的前缀，没有其余目录的 Session 不会多出消息。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **两次读取之间**——在某一步中途被删除的目录，在下一次模型请求之前仍保持注册，在此之前该 Session 这一步里的受限操作以 `SANDBOX_INVALID_ROOT` 失败。
- **常驻进程**——常驻 shell、终端或 PTC 运行时保留启动时的权限，所以在退出之前仍能写已经离开环境的目录。
- **Windows**——那里的进程限制忽略额外可写目录；文件工具遵守它们，受沙箱限制的 shell 命令写不到。
- **其余目录本身是链接工作树**——[Git 目录授权](../../experimental/sandbox-policy-git/README.zh.md)只读取 Session 的当前目录，所以在本身是链接工作树的其余目录里，`git add` 和 `git commit` 在 `workspace-write` 下会被拒绝。
- **指令文件和技能**——不读取其余目录里的 `AGENTS.md` 和技能；文件视图、`@` 引用、改动摘要和语言服务只覆盖当前目录。
- **环境被删除，或组合里没有工作区注册表**——日志保存的是环境的 id，不是它的目录。工作区已被删除的 Session，以及由没有挂载注册表的 profile 打开的 Session，没有其余目录。
- **远端执行主机**——环境的目录是本机路径，只对在本机执行的调用生效。
- **一个 Session 一个环境**——日志记下环境之后，没有任何操作能让 Session 改为跟随另一个环境。
- **进程外的子 Agent**——通过 SDK 在另一个 DSH 进程中运行的子 Agent 只得到工作目录，得不到父 Session 的环境记录。
- **创建者不存活的子 Agent**——子 Agent 的第一轮开始时，如果创建者没有存活的 Agent，这个子 Agent 不记录环境，也没有其余目录。
- **没有 Agent 的 Session**——只有活跃 Agent 的 Session 会获得注册。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
