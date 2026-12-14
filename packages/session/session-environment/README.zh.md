---
description: "让 Session 的其余目录与它跟随的已保存环境保持一致，在这些目录下授予 workspace-write，并在模型上下文中列出它们，面向组合多目录 Session 的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-environment

[English](README.md) | 中文

## 概述

应用 Session 跟随的已保存环境。Session 的日志用 `environment/change` 写明它跟随哪个环境，环境的目录存放在工作区注册表里。本插件在 Session 加入工作区时记下环境，在每轮开始时列出环境的目录，让 `workspace-write` 可以修改其中可用目录下的文件，并在模型上下文中列出同样的目录。`dsh-base` bundle 会挂载它。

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

基于 `dsh-base` 的 profile 已经带有本插件。其他组合把它与 `agents`、`fs`、`sandboxPolicy`、`systemPrompt`、`workingDirectory` 的提供方一起挂载；它没有配置。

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

本插件在三个时刻从注册表列出环境的目录：第一次读取某个 Agent 时、每一轮的第一步，以及日志改记另一个环境之后。第一次读取发生在创建 Agent 时（包括恢复、fork、清空和压缩），在 Agent 接受输入之前。已经在运行的那一轮保持它开始时的列表，之后不再收到消息的 Session 永远不变，替换环境的资源不写任何 Session 事件。

每次模型请求之前，在 `agent/pre-step` waterfall 中，每一步一次，本插件检查列出的目录：消失的目录停止授权和列出，回来的目录重新授权和列出。检查同样不写事件。

`environment/change` 不触发读取。事件写明另一个环境时，原环境的授权在提交该事件的那一步结束；新环境的目录由下一次模型请求之前的读取列出并授权。

在本插件挂载之前就存在的 Agent，在它的下一次模型请求时读取。销毁 Agent 或卸载本插件会移除注册；此时仍在进行的读取不再注册任何目录，卸载会等待它结束。读取期间日志改记了另一个环境的，这次读取同样不注册任何目录，由下一次读取决定。

### 何时记录环境

本插件只为日志里没有记环境的 Session 写入这条记录，即通过 `ctx.workingDirectory.setEnvironment` 写一条 `environment/change`，时刻有两个。

存活的 Session 加入工作区时，即注册表发出 `workspace/session-attached` 时：如果 Session 的起始目录等于该工作区默认环境的主目录，就记下这个环境。注册表在 `attachSession` 完成之前等待这次写入，所以在工作区里创建的 Session 在第一轮之前就带有这条记录。此后 Session 按 id 跟随这个环境：环境换了主目录不会让它停止跟随。当时没有存活 Agent 的 Session，以及起始目录在别处的 Session，这时不记录任何内容。

每一轮的第一步，在列出目录之前：属于某个工作区、日志里还没有记环境的 Session，例如在本插件出现之前保存的 Session，或者加入工作区时没有存活 Agent 的 Session，按同样的规则采用所在工作区的默认环境。起始目录在别处的 Session，或者不属于任何工作区的 Session，不跟随环境。

本插件从不替换或移除已记录的环境。删除工作区会删除它的环境：跟随它的 Session 保留这条记录和自己的目录，从下一轮起没有其余目录。Session 自己的主文件夹和当前目录从不移动。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本插件监听 `agent/created`、`agent/pre-step`、`agent/disposed`、注册表的 `workspace/session-attached`，以及一个前置的 `session/event`。在 `agent/pre-step` 中，它先在第 1 步记下尚未记录的环境并列出环境的目录，再检查列出的目录，然后调用 `next()`，所以循环为这次请求刷新上下文时，渲染的已经是这一步记录和注册的内容。同一个 Session 的读取逐个进行；读取期间日志改记了另一个环境时，这次读取不注册任何目录，由下一步的读取应用新记录。`session/event` 监听器不触发读取：它只在 `environment/change` 提交时结束授权。本插件为每个 Session 保存列出的目录、已注册的目录及其所属的 Agent；它的 `session-environment:other-directories` 上下文在每次请求时渲染已注册的目录，没有时不贡献任何内容。所有注册都归本插件的上下文所有，卸载本插件会全部移除；卸载先取消并等待某一步或某次加入已经开始的工作，包括第一步对主文件夹的读取。

| 源文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 监听器、每个 Session 的注册，以及为尚未记录环境的 Session 写入记录 |
| [`src/directories.ts`](src/directories.ts) | 对环境目录的三条过滤 |
| [`src/follow.ts`](src/follow.ts) | Session 开始跟随哪个环境，以及环境的哪些目录是 Session 的其余目录 |

本包不发布运行时不变量伴随模块：授权归沙箱策略所有，记录归工作目录服务所有，环境及其目录归工作区注册表所有；本包不存储其中任何一项，并根据自己授权的目录渲染上下文里的那一句。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工作目录](../working-directory/README.zh.md)——`environment/change` 记录，以及读写它的服务方法。
- [沙箱策略](../../sandbox/sandbox-policy/README.zh.md)——注册规则和模型可见的策略文本。
- [工作区注册表](../../workspace/workspace/README.zh.md)——工作区以及每个工作区拥有的默认环境。
- [模型决策](../../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.zh.md)——为什么 Session 的日志按 id 写明环境，以及为什么每次创建都重新注册授权。

-----

<a id="model-experience"></a>
## 模型体验

### Session 的其余目录

#### 模型看到什么

Session 至少有一个已注册目录时，运行时上下文快照里有一条 `session-environment:other-directories` 贡献，位于工作目录和文件策略之间：`Other directories of this session: <JSON array of absolute paths>.`，按环境的顺序排列。可选的运行时上下文被关闭时它仍然保留；没有其余目录的 Session 不会收到这条贡献。Session 的模式为 `workspace-write` 时，沙箱策略的 `sandbox:policy` 上下文在 `Additional writable directories` 中列出同样的目录。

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
- **进程外的子 Agent**——通过 SDK 在另一个 DSH 进程中运行的子 Agent 只得到工作目录，得不到父 Session 的环境记录。
- **没有 Agent 的 Session**——只有活跃 Agent 的 Session 会获得注册。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
