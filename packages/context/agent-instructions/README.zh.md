---
description: "面向用户与维护者的工作区指令上下文说明，用于启用、设置预算或排查 AGENTS.md/CLAUDE.md 的加载与刷新。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-instructions

[English](README.md) | 中文

## 概述

`dsh-agent-instructions` 向 agent（智能体）提供来自用户全局文件和项目级文件的工作区指引；这些文件均与 `AGENTS.md` 兼容。它为第一次请求加载适用的指令链。它不会持续监视外部编辑：成功的文件系统操作会发现新适用的嵌套文件，并让后续变更或移除可见；恢复会话也会对账基线。`dsh-base` 默认启用此行为，profile 可以禁用。字节预算分别限制用户全局指令链与项目指令链：每条链内较宽泛的文件先被省略，最具体的文件最后被截断，空指令链不添加任何内容。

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

切换 Session 工作目录后，下一次请求前会重新加载适用的项目指令链；选择另一个执行宿主（例如用 `change_host`）同样如此，此时项目指令链来自该执行宿主中的检出目录。文件在新的检出目录中内容相同的指令原样留在上下文中，下一次请求只报告新增、改变或移除的文件。只有工作目录在其项目根目录下的深度不同时，才会随后发送一条完整替代基线。当[工具执行宿主插件](../../experimental/tool-exec-host/README.zh.md)的可选 `ctx.toolExecHosts` 服务报告模型可以切换宿主时，指令标题会标明其文件所在的宿主，例如 `Instructions from: AGENTS.md on host "build"`。当它报告模型无法切换宿主时，选中的执行宿主就是 agent 唯一的机器：没有标题标明宿主，用户全局指令链还会包含该宿主家目录中的 `.dsh/AGENTS.md` 与 `.agents/AGENTS.md`。

当 agent 需要依据工作区自身的指令文件工作时，挂载此插件。`dsh-base` 已包含它，并为每条指令链给予 65,536 字节预算，因此基于 base 的 profile 仅在需要其他 `maxBytes` 时替换该配置行；没有文件系统提供方的树加载不到任何内容，直到提供方出现。

### agent 获得的内容

第一次请求包含一条持久基线消息：先是用户全局指令链——`$DSH_HOME/AGENTS.md`，然后是 `<agentsHome>/AGENTS.md`——再按从宽泛到具体的顺序包含项目指令链：从项目根目录到会话工作目录的每个目录中所有现有候选文件。同一候选组内去除首尾空白后内容一致的文件只渲染一次：复制了 `AGENTS.md` 的 `CLAUDE.md` 不会被重复加载，与 harness home 文件重复的共享根 `AGENTS.md` 也会折叠在其后。当成功的 `read`、`write` 或 `edit` 调用到达更深的目录后，下一次请求会包含新适用的指令文件；已改变的文件会替换其内容，消失或成为较早候选文件重复项的文件会产生移除通知。调用在其所针对的执行宿主中运行，因此只有当会话的调用针对该执行宿主时，它才会贡献更深的指令文件；用户全局指令链始终以 DSH 宿主上的 harness home 与共享 agents 根目录开头。选中的执行宿主是 agent 唯一的机器时，该链随后依次接上该宿主家目录中的 `.dsh/AGENTS.md` 与 `.agents/AGENTS.md`，二者与项目指令链在同一次快照运行中读取，并以绝对路径显示。去除首尾空白后内容与较早用户全局文件一致的家目录文件只渲染一次，渲染的是较早的那个文件；家目录文件即使位于本机某个文件的路径上，也仍是独立文件。重新选择本机或允许切换宿主会移除这些家目录文件，选择另一个执行宿主则会把它们与该宿主的家目录文件比较。

### 配置

默认设置适合典型检出：`.git` 标记项目根目录，`AGENTS.md` 与 `CLAUDE.md` 是基础候选，`AGENTS.local.md` 与 `CLAUDE.local.md` 是叠加的本地 overlay。只有 `maxBytes` 必填——它在每条渲染消息内分别限制用户全局指令链与项目指令链，让每个部署显式选择自己的提示词预算；同时包含两条链的消息最多为 `maxBytes` 的两倍。

存放用户全局 `AGENTS.md` 的 harness home 属于进程策略，而不是配置行：该插件通过 `@deepseek-ai/dsh-home-paths` 解析 `$DSH_HOME` 或 `~/.dsh`，因此指令加载始终读取进程 home。共享 agents 根目录同样如此解析：`$DSH_AGENTS_HOME` 或 `~/.agents`。残留的 `dshHome` 与 `agentsHome` 配置行字段会被忽略。

只有确认项目根标记不存在时，项目根发现才会继续上溯。权限或 I/O 失败会停止发现，并抛出宿主或文件系统提供方的原始错误，而不会选择祖先项目。[历史根标记元数据决策](../../../.agents/notes/archived/bug-fix/2026-09-03-root-marker-metadata-failures.md)说明发现为何必须失败，而不能替换为其他根目录。

```yaml
- name: '@deepseek-ai/dsh-agent-instructions'
  config:
    maxBytes: 65536
```

受支持的字段一览：

```ts
export interface Config {
  projectRootMarkers?: string[]
  maxBytes: number
  maxSourceBytes?: number
  instructionFileCandidates?: string[]
  localInstructionFileCandidates?: string[]
}
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxBytes` | 必填 | 一条渲染消息中每条指令链（用户全局、项目）的上限，单位为字节；同时包含两条链的消息最多为该值的两倍 |
| `maxSourceBytes` | `1048576` | 渲染前单个源指令文件的上限 |
| `projectRootMarkers` | `['.git']` | 标记项目根目录的目录名 |
| `instructionFileCandidates` | `['AGENTS.md', 'CLAUDE.md']` | 每个项目目录中加载的基础文件名 |
| `localInstructionFileCandidates` | `['AGENTS.local.md', 'CLAUDE.local.md']` | 在基础文件之后加载的本地 overlay 文件名 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-agent-instructions)是每个受支持字段及其 JSDoc 的穷尽式真源。

### 观察预算

渲染分别为用户全局指令链与项目指令链做预算，每条链各受 `maxBytes` 限制。在一条链内，渲染优先保留最具体的文件：先丢弃完整的较宽泛文件，再截断剩下的最后一个文件，然后依次退回到精简引言、带该文件空标题的预算通知，最后是仅含预算通知的文本。因此用户全局文件只有超出自身预算时才会被省略或截断，且 harness home 文件先于共享根目录文件被省略；下文的回退情形除外。可见的 `Workspace instruction budget ...` 通知会指名两条链中被省略与被截断的路径。超出预算的宽泛文件会被忽略；刷新期间它被视为暂时不可用，而非被移除。

所有文件合起来能放进 `maxBytes` 时，消息包含全部文件且没有预算通知；只有一条链有文件时，该链单独在 `maxBytes` 内渲染。其他情况下，一个 `<system-reminder>` 框架包含合并后的预算通知（仅当有文件被省略或截断时）、一段引言（仅当某条链保留了框架时），以及按加载顺序排列的两条链渲染段落，因此基线中用户全局文件在前；这条消息可以超过 `maxBytes`，但至多为其两倍。若某条链在没有框架的情况下渲染，且合并后的框架会超过 `maxBytes` 的两倍，则所有文件改为作为一条链在一个 `maxBytes` 内渲染，这可能省略一个本可放进自身预算的用户全局文件；这只会在预算只有几百字节，或预算通知接近或超过 `maxBytes` 时发生。[按指令链分别预算的决策](../../../.agents/notes/implemented/architecture/2026-10-16-separate-instruction-chain-budgets.zh.md)记录了两条链分别预算的原因。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释插件背后的设计决策；可观察行为见[使用本包](#use-this-package)。

### 设计理念

该插件建立在一个原则上：工作区指令是持久的对话内容，按 agent 与会话分别归属。基线消息与刷新消息都是普通的带来源 `user/message` 事件，因此与其他历史一样可回放、可压缩（compaction）、可恢复，模型可见状态总能从会话日志重建。插件拥有完整的 `<system-reminder>` 框架，每条注入消息都原样到达模型。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：pre-step 监听器、`tools/result` touch 跟踪、inbox 组合 |
| [`src/config.ts`](src/config.ts) | `Config` schema、预算解析、基线标识 |
| [`src/files.ts`](src/files.ts) | 候选发现、项目根搜索、有界流式读取 |
| [`src/snapshot.ts`](src/snapshot.ts) | 项目指令链与家目录文件的单次 RPC 执行宿主快照，及其内存文件系统适配器 |
| [`src/render.ts`](src/render.ts) | 指令渲染、按指令链的预算截断、变更记录 |
| [`src/state.ts`](src/state.ts) | 持久消息来源、版本／digest 缓存、对账 |
| [`src/digest.ts`](src/digest.ts) | SHA-1 内容标识与每候选组重复键 |

### 主要流程

在会话第一次符合条件的 `agent/pre-step`，插件组合基线并把它折入进入步骤的批次、紧随已领取的消息之后。成功的第一方 `read`、`write`、`edit` 调用贡献的 touch 会沿父级执行 token 逐层上浮；当外层步骤进入持久历史后，一次投影会把可见会话状态与 inbox 对账，并排入新增、替换或移除。路径与 digest 都未变的内容绝不重复注入。发现跟随结构化文件系统活动，而非 shell 导航，因为每次本地 shell 调用都启动新进程，解析任意 shell 语法不是可靠的文件系统 seam。

### 不变式

每条注入消息都携带带类型的来源及其变更列表；完整基线还携带从规范化发现、优先级、项目根与预算配置派生的标识，匹配的持久消息会确认已排队的基线。模型可见文本不含隐藏状态标记，指令内容或模型可见元数据中的字面 `</system-reminder>` 文本都会被转义，因此仓库控制的文本无法关闭插件控制的框架。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级约定不够用时阅读以下页面。它们从指令文件格式逐步进入设计决策与穷尽式配置。

- [文档标准](../../../docs/AGENTS.md)——`AGENTS.md` 指令文件包含什么、如何维护。
- [工作区上下文决策记录](../../../.agents/notes/archived/feature/2026-06-24-workspace-context.md)——按 agent／会话隔离与生命周期理由。
- [上下文组地图](../README.zh.md)——相邻的请求上下文包。
- [生成的配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-agent-instructions)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a> <a id="prompt-shape"></a>
## 模型体验

### 基线上下文

#### 模型看到的内容

第一次请求的派生历史中包含一条持久 user 角色消息，其中按从宽泛到具体的顺序包含有界用户全局指令与项目指令链。可见基线兼容时，恢复会复用该消息；移动到另一个目录或执行宿主后，只要工作目录在其项目根目录下的深度相同，同样如此：该处的文件会与可见指令比较，只有差异会作为下文所述的上下文随后发送。当 `ctx.toolExecHosts` 报告模型可以切换宿主时，`Instructions from:`、`Additional instructions from:` 和 `Updated instructions from:` 之后的每个路径，以及预算通知中的每个路径，都以 `on host "<host>"` 结尾：用户全局文件使用本地宿主别名，项目文件使用检出目录所在宿主的名称。被移除的文件不标明宿主。切换宿主后仍留在上下文中的指令保留发送时所用的标题，该标题标明的是当时读取它的宿主。当 `ctx.toolExecHosts` 报告模型无法切换宿主且已选中执行宿主时，用户全局指令链在本机文件之后接上该宿主的家目录文件，每个文件的标题使用它在该宿主上的绝对路径，例如 `Instructions from: /home/u/.dsh/AGENTS.md`。

##### 基线指令模板

```markdown
<system-reminder>
The following workspace instructions may be relevant to your work. Use them as guidance when applicable. More specific instructions take precedence over broader ones. They do not override system, developer, or direct user instructions.

Instructions from: ~/.dsh/AGENTS.md

<user-global-instructions>

Instructions from: ~/.agents/AGENTS.md

<shared-agents-instructions>

Instructions from: AGENTS.md

<project-instructions>
</system-reminder>
```

#### Token 影响

渲染后基线只追加一次，并保留在派生历史中直到压缩。`maxBytes` 分别限制用户全局指令链与项目指令链，因此同时包含两条链的基线最多为 `maxBytes` 的两倍；执行宿主的家目录文件计入用户全局指令链。每条链内较宽泛文件在最具体文件截断之前被省略，空指令链不产生 token。

#### KV Cache 影响

仅追加，位于现有可复用前缀之后。可见基线标识兼容时，恢复会保持复用；不兼容的标识会追加一条完整替代基线，因此发现、优先级、项目根或预算变更只会从该历史位置起影响复用。

### 新发现的 scope 上下文

#### 模型看到的内容

成功的第一方文件系统调用到达更深目录后，下一次请求会包含一条保留的带来源 `user/message`，其中包含新适用的指令文件。基线之后才发现的用户全局文件（包括执行宿主上的家目录文件）渲染同一段落，但用 `These user-global instructions apply to all work.` 取代下面的 scope 句子，因为用户全局文件在任何项目目录之外也适用。

##### 附加指令模板

```markdown
<system-reminder>
Additional instructions from: packages/app/AGENTS.md

These instructions apply to work under `packages/app`. Use them as guidance when relevant; more specific instructions take precedence. They do not override system, developer, or direct user instructions.

<nested-instructions>
</system-reminder>
```

#### Token 影响

每个已发现 scope 都会添加有界历史 token，直到压缩。可见会话状态与版本／digest 比较会抑制未更改内容，PTC mode 将同一消息延迟至外层 `run_code` 结果及其所属持久步骤之后。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 已改变或移除的指令上下文

#### 模型看到的内容

已改变的文件会产生 `Updated instructions from: <path>` 加替换内容。消失或成为同一目录中较早候选文件重复项的候选文件会产生下方移除通知；一旦执行宿主不再是 agent 唯一的机器，该宿主的家目录文件同样如此。

##### 移除通知

```markdown
<system-reminder>
Instructions removed: packages/app/AGENTS.md

The previously loaded instructions from this file no longer apply.
</system-reminder>
```

#### Token 影响

每批已确认的变更或移除是一条保留历史消息。`maxBytes` 限制其中每条指令链，因此同时包含用户全局与项目变更的批次最多为 `maxBytes` 的两倍。提供方失败不添加消息，预算省略的更新仍可在后续文件系统 touch 中处理。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明指令加载何时不合适或需要运维注意。它们是当前包约束，不是任务积压。

- **发现跟随结构化 fs 工具，而非 shell 导航**：更改目录的 `bash` 命令不会触发嵌套指令发现，因为 shell 语法与每次调用的 shell 状态不是可靠的文件系统 seam。
- **刷新由 touch 驱动**：没有 watcher；外部编辑会在下一次成功的第一方 `read`、`write` 或 `edit` 时、恢复对账可见基线时，或进入步骤的 pre-step 恢复被遮蔽基线时可见。
- **候选语义有意保持简单**：不解释小写名称、`.claude/rules/` 与 `@path` import；项目 scope 默认加载 `AGENTS.local.md`／`CLAUDE.local.md` overlay，但两个用户全局根目录都没有本地 overlay，其他自定义名称需要显式候选配置。与用户全局 scope 目录同名的项目目录，或名称以 `\` 开头或为 `C:` 这类盘符的 POSIX 项目目录，会渲染为 `./<name>/...`，从而保留自己的 scope，而不会解析到某个全局根目录。
- **去重在同一候选组内基于内容**：候选只有在去除首尾空白后字节完全一致时才折叠。用户全局文件共享同一个组，顺序依次为 harness home、共享根目录，然后是作为 agent 唯一机器的执行宿主上的家目录文件，因此较晚的文件会折叠在内容一致的较早文件之后；同级项目候选同样折叠，而从 `AGENTS.md` 漂移的独立副本则会与它一起完整加载。预算保留内容的重复候选仍参与对账：保留的候选一旦改变或消失，它就会重新可见。未改变的隐藏重复项（包括因重复而从可见状态移除的文件）使用缓存元数据，不重新读取内容。
- **同一候选组共享失败命运**：组内任一候选（包括隐藏的重复项）的元数据或内容无法读取时，整个组在该轮保留最后一次成功状态。因此共享 agents 根目录不可读时，harness home 的变更通知也会推迟到之后某一轮同时观测到两个根目录时；执行宿主上的家目录文件不可读或过大时，本机用户全局文件的变更通知也会推迟。
- **执行宿主的家目录文件跟随它报告的家目录**：它们是该宿主的守护进程所报告家目录下的 `.dsh/AGENTS.md` 与 `.agents/AGENTS.md`；不读取该宿主上的 `$DSH_HOME` 与 `$DSH_AGENTS_HOME`。
- **本机用户全局文件的标题可能被理解为执行宿主上的路径**：选中的执行宿主是 agent 唯一的机器时，本机文件保留 `~/.dsh/AGENTS.md` 这样的标题。在该宿主上，同一路径指向该宿主自己的文件，而该文件在内容不同时以其绝对路径单独出现；模型无法在该宿主上读取或编辑本机的那个文件。
- **标题标明的宿主可能不是选中的宿主**：模型可以切换宿主时，切换宿主后仍留在上下文中的指令保留发送时所用的标题。选中的检出目录中内容相同的文件不会被指名。
- **字节预算省略在加载基线时决定**：所在指令链的预算从基线中丢弃的候选及其内容重复项不再被探测，直到再次加载基线，即加载完整替代基线时、恢复时，或切换宿主之后。此时该切换会添加在选中的检出目录中能放进预算的文件，并把不再能放进预算的文件报告为已移除，不带预算通知。
- **Symlink 指令文件会跨越信任边界跟随**：最终组件是 symlink 的候选文件会被解析并加载其目标，因此克隆仓库可以将树外文件内容呈现为较低优先级的工作区指引（它绝不覆盖 system、developer 或用户直接下达的指令）。加载不受信任仓库时，请用文件系统策略门禁或 OS 沙箱限制 `ctx.fs`。
- **指令内容受限但不会被摘要**：每条指令链内超出预算的宽泛文件会被省略，该链最具体的文件可能被截断；该插件绝不请求模型压缩指令文本。
- **预算不在指令链之间共享**：一条链未用完的字节不会让给另一条链，因此即使项目指令链只用了 1 KiB，70 KiB 的用户全局文件也会被截断到 `maxBytes` 以内。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
