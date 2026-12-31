---
description: "用 git 工作树快照和文件工具编辑前后的整文件捕获汇总每个顶层轮次改动的文件，以 workspace/changes Session 事件宣告，并在 Session 存活期间提供摘要和逐文件对比；配置、仓库要求与覆盖规则。"
kind: "package-reference"
---

# @deepseek-ai/dsh-workspace-changes

[English](README.md) | 中文

## 概述

本插件汇总每个顶层轮次改动了哪些文件、每个文件的行数，并提供每个所列文件在轮次开始与结束时的内容对比。比较轮次开始和结束时的 git 工作树快照；文件工具编辑的每个文件在首次编辑之前和轮次结束时各复制一份整文件，以此覆盖 git 覆盖不到的文件。没有仓库或没有 git 时，只列文件工具的编辑。Session 日志只收到一条写明轮号的 `workspace/changes` 事件；摘要和对比留在 Host 上，直到 Session 释放。Web 的改动文件卡片渲染它们。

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

正式提供的 Web bundle 挂载本插件。任何具备 `subprocess` 能力且 Host 上有 git 可执行文件的组合都可以挂载它：

```yaml
- name: '@deepseek-ai/dsh-workspace-changes'
  config:
    maxFiles: 500
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `timeoutMs` | `3000` | 单条 git 命令允许运行的毫秒数，超时则终止该命令；检查超时会重建私有索引或退回到文件工具捕获 |
| `outputMaxBytes` | `8388608` | 每条命令保留的 git 输出字节数，diff 列表更大时放弃本轮记录 |
| `maxFiles` | `500` | 单份摘要携带的最大文件数；`total` 仍报告完整数量 |
| `maxFileBytes` | `2097152` | 文件在文件工具编辑前后被捕获、或从快照读出做对比所允许的最大字节数；更大的文件不提供对比，其中在文件工具编辑前后被捕获的也不带行数 |
| `diffTimeoutMs` | `100` | 逐行对比允许运行的毫秒数，超时后退化为整文件替换 |

本插件需要 `subprocess` 与 `fs` 服务。有工作目录且不是子代理来源的 Session 都会被记录；子代理 Session 不记录。快照通过私有 index 写入 Session 自己拥有的临时对象目录，仓库自己的对象库以只读 alternate 的方式挂接；仓库的 index、对象、工作树和 ref 保持不变，用户此前未提交的改动也不会进入摘要。Session 释放时删除该目录。工作目录内的嵌套仓库和 submodule 记录为 gitlink，其内部改动不会出现。不在任何 git 仓库内的工作目录不做快照。没有 git 时——或者 macOS 上只有 `/usr/bin/git` 的开发者工具桩程序时——同样定位不到仓库，插件记录一次日志。两种情况下摘要都只列下文所述的文件工具编辑，并以工作目录作为工作区；shell 的改动不会出现。

在 `write`、`edit`、`apply_patch` 或有修改作用的 `str_replace_editor` 调用解析目标并取得修改防护之后，记录器在实际修改前把该文件复制到 Session 的临时目录，每轮每个路径只复制第一次，轮次结束时再复制一次；副本按其字节的 SHA-1 命名，相同内容只存一份。这一步不需要 git。仓库定位与显示路径跟随该轮开始时的工作目录；即使 Session 切换目录，文件捕获仍跟随该操作已解析的目标。快照覆盖到的路径保留 git 的行数；其余路径由副本提供，也就是匹配忽略模式的文件、仓库之外的文件，以及没有快照时的每一次文件工具编辑，行数来自两份副本的逐行对比，因此同一文件的重复编辑只计一次，文件工具编辑之后的 shell 改动也包含在内。轮次结束时内容没有变化的路径不会列出。超过 `maxFileBytes` 的副本不会保存：该文件列出时带 `oversized`，没有行数；两侧都这么大的路径同样列出，因为没读过的内容永远不能认定为没有改动。只差一个末尾换行的路径对比为两侧相同，而 git 仍会把那一行计入行数。`/tmp` 与平台临时目录下的文件被排除，除非它们位于仓库内。快照覆盖范围之外只通过 shell 命令做出的改动不会被记录。

记录器跟随 Host 对 Session 目录的每次移动：Session 进入 worktree 之后开始的 turn 在该检出目录中拍快照，并以它为基准列出相对路径；已经开始的 turn 保留它开始时的目录。每个文件携带持久的 `path`——位于工作目录内时为相对路径，否则为绝对路径——以及用于排序和标签的 `display` 路径：相对路径，仓库内位于工作目录之上的文件为 `../` 路径，家目录下的文件为 `~` 路径，其余为绝对路径。文件按 `display` 的码元顺序排序，因此上级路径和绝对路径排在工作目录自身文件之前。`workspace/changes` 事件只携带轮号；`ctx.workspaceChanges.summary(sessionId, seq)` 返回该序号的事件宣告的摘要，Session 已释放或本 Host 进程从未记录时返回 undefined。`ctx.workspaceChanges.diff(sessionId, seq, index, signal)` 对比该下标所列的文件：从两棵快照树或两份副本得出带三行上下文的 hunk；git 报告为二进制或某一侧含 NUL 字节时返回 `binary`；某一侧超过 `maxFileBytes` 时返回 `oversized`。逐行对比运行超过 `diffTimeoutMs` 时退化为一个替换全部行的 hunk，并标记 `coarse`。因此 Host 重启后重新打开的对话，先前轮次既没有卡片也没有对比。

intent 监听器在策略准入后、提供方修改前捕获 `apply_patch` 的每个新增、更新、删除和移动目标；移动捕获两端。Review 将每个路径与首次基线比较并列出净变化，包括中止补丁已经完成的效果。绑定到非本地工具环境的调用不会被捕获，因为它们修改的是该环境中的文件，而不是 Session 目录。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

每个 Session 由一个 `TurnRecorder` 串行执行 Git 操作。每轮独立保存状态，因此被中断的轮次仍能在下一轮开始后完成自己的文件记录。`turn/start` 将当前目录的基线采集加入队列。记录器对每个目录只定位一次仓库，同一 Git 工作树的各目录共用一份私有索引。私有索引和新对象存放在 Session 的临时目录中，仓库对象库挂为只读备用库。

首次快照将仓库索引复制为私有索引（没有索引时从空索引开始），并执行 `git -c core.ignoreStat=false -c core.splitIndex=false add --all --ignore-errors` 与 `write-tree`。热快照在仓库索引、`info/exclude`、暂存相关配置与私有索引文件均未变化时，通过 `GIT_INDEX_FILE` 针对该私有索引并行执行两次只读检查：`diff-files --name-only -z --ignore-submodules=dirty` 与 `ls-files -z --others --exclude-standard`。两者均为空时直接返回上次的树，不写入任何内容；有路径修改或新增且未涉及 `.gitignore` 或 `.gitattributes` 文件时，记录器复用同一私有索引：在没有排除 pathspec 且变动路径不超过 500 个时，以 `git -c core.ignoreStat=false -c core.splitIndex=false --literal-pathspecs add --all --ignore-errors --pathspec-from-file=- --pathspec-file-nul` 仅暂存这些路径，否则或在该命令返回非零退出码时回退到完整的 `add --all --ignore-errors`，再执行 `write-tree`。不可读文件会被跳过并通过退出码 1 报告，快照仍产出可用树，但不保留该私有索引。

出现以下情况时，记录器丢弃私有索引并从仓库索引重建：仓库索引、`info/exclude` 或暂存相关配置（含 `core.attributesfile` 与 `core.excludesfile`）变化，私有索引文件缺失或被修改，任意 Git 可见的 `.gitignore` 或 `.gitattributes` 文件新增、修改或删除，或检查命令失败、输出被截断、包含替换字符、向 stderr 输出警告。记录器只读取影响暂存的配置键，且只保留其 SHA-256 摘要。外部取消会向上传播；配置查询失败会保留此前有效的私有索引，而检查或更新开始后的错误或取消会删除私有索引。仓库或工作树配置了过滤器驱动、设置了 `core.sparseCheckout` 或 `core.splitIndex`、`add --ignore-errors` 跳过了路径，或 Git 早于 2.26 时，不保留私有索引。无法确定或应用过滤器策略时，记录器发出警告并仅汇总文件工具捕获的修改。

`tools/pre-execute` 等待基线就绪。`fs/write-intent`、`fs/edit-intent` 和 `fs/delete-intent` waterfall 委托防护决策，并在修改前等待已解析目标的捕获完成。没有 `tool/result` 时跳过轮末快照。否则，`agent/turn-stopping` 通过同一私有索引采集轮末快照，结合 `diff-tree -r -M --numstat` 与 `check-ignore` 的结果，对未覆盖路径再次复制并逐行比较，随后追加事件并按事件序号保存摘要和内容来源。

对比在被请求时计算：`ls-tree -l` 定位快照一侧并取其大小，`cat-file blob` 在 `maxFileBytes` 之内读出，副本从磁盘读取，两侧随后走同一个带超时的逐行对比。`turn/end` 仅在最后一次记录尝试之后仍有工具结果结束时再次记录，这覆盖了中止、失败和被转向的轮次，且不会重复一次失败的尝试；早先记录之后的空列表会取代它。仓库的 index 只读取。

git 通过 `subprocess` 能力运行，使用净化后的环境、`GIT_CONFIG_COUNT=0`（凭据清理会移除索引配置的键，因此不继承这些环境配置）、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、配置的超时与有界输出。Git 操作失败且无法恢复时，记录器放弃本轮记录并发出警告，下一轮重新开始。Session 释放与插件释放会中止排队的工作、忘记摘要并删除临时目录。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Web 产出物](../../client/ui-deliverables/README.zh.md)——读取所提供摘要并打开其文件的改动文件卡片。
- [子进程能力](../../subprocess/README.zh.md)——git 运行所经过的接缝。
- [历史本轮改动文件卡片决策](../../../.agents/notes/archived/feature/2026-09-11-turn-changed-files-card.md)——快照设计、覆盖规则、暂缓的影子仓库与被否决的备选方案。

<a id="model-experience"></a>
## 模型体验

无，因为记录器只追加一条仅写日志、只有客户端读取的 `workspace/changes` 事件，不注册任何面向模型的内容。

#### KV Cache 影响

这里的内容不会进入模型请求，因此不影响提供方缓存复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 摘要、快照树与捕获的副本只在本 Host 进程内随其 Session 存活；Host 重启后重新打开的对话，先前轮次既没有卡片也没有对比。这是既定行为：Host 已经打不开内容的卡片不显示。
- 启用 `core.splitIndex` 时，Git 仍可能在仓库里写入 `sharedindex.*`。快照命令会覆盖 `core.hooksPath` 并设置 `core.fsmonitor=false`。Git 2.35.1 及更早版本会把这个布尔值当作钩子路径。
- 快照命令会禁用仓库或工作树配置中声明的过滤器，包括这些配置引用的文件中声明的过滤器。只在系统或用户全局配置中声明的过滤器仍会运行。如果两处配置有同名过滤器，快照会禁用它。生成快照期间，配置仍可能变化。
- 插件先在临时索引中记录改动和删除，再用 `git add --renormalize` 重新读取使用被禁用过滤器的文件，避免复用之前经过过滤的内容。禁用 Git LFS 过滤器后，临时存储可能需要容纳完整文件。如果无法确定过滤器或重新读取文件失败，插件会发出警告，只汇总文件工具的改动。
- `rev-parse --absolute-git-dir` 需要 Git 2.13 或更高版本。Git 2.26 之前的版本不支持 `--show-scope`，仓库本地配置中有过滤器或 `extensions.worktreeConfig` 时，插件只汇总文件工具的改动。如果仓库格式不受支持或 Git 出现其他错误，插件会发出警告并放弃本轮记录。
- Session 的首次快照会把工作树里所有未跟踪且未被忽略的文件写进 Session 的临时目录；没有 `.gitignore` 却带着大体积构建产物的仓库，在 Session 释放前会占用同等的临时空间。
- 每条 git 命令各自受 `timeoutMs` 限制，一次快照没有总时限。
- 复用私有索引依赖 Git 针对私有索引的工作树元数据检查：原地改写文件但保持字节长度不变并恢复原时间戳的修改可能在元数据变化前被漏掉，仅修改时间戳也可能让 Git 报告该文件已修改并重新暂存，在大小写不敏感的文件系统上纯大小写改名也可能不会触发重建。
- 复用私有索引只在快照开始时检查一次仓库索引、`info/exclude`、暂存相关配置与 Git 可见的 `.gitignore` 和 `.gitattributes` 文件，且在 `write-tree` 后不复扫工作树。在下一次私有索引重建前，以下变化可能保持陈旧：对被忽略的 `.gitignore` 或 `.gitattributes` 文件、`.git/info/attributes`、外部排除或属性文件以及全局或系统级过滤器驱动读取的外部输入的修改；匹配忽略规则的已跟踪文件删除后在未经仓库索引或规则变化的情况下重新创建；普通目录与嵌套仓库之间的原地切换；以及在 `core.fileMode=false`、`core.symlinks=false` 或 `core.autocrlf` 下的模式、符号链接或换行符边界情况。快照进行期间的并发修改可能要到下一次快照才体现。
- 用户在轮次进行中自己做的编辑会被算到该轮。
- 不在任何 git 仓库内的工作目录只列文件工具的编辑，卡片里因此没有 shell 改动；Harness home 下的影子仓库暂缓，直到其排除规则能可靠地代替缺失的 `.gitignore`。
- 快照覆盖范围之外只捕获文件工具点名的路径：那里只被 shell 命令改动的文件不会出现，在首次文件工具调用之前被两者都改过的文件从该调用起开始对比。
- 每次文件工具编辑都会把整个文件复制一次，每轮每个路径一次，上限 `maxFileBytes`，即使快照也覆盖该路径；副本随 Session 的临时目录一起删除。
- 对比会把所列文件的完整文本送到客户端，包括被忽略的文件、工作目录之上的仓库文件和工作区外的文件；摘要路由只送路径、行数和该轮开始时所在的目录。必须把这类内容留在 Host 上的部署应把本插件组合出去。
- 退化为整文件替换的对比携带两侧的全部行，最多两倍 `maxFileBytes`。
- Windows 路径在 `path` 中保留原生分隔符；`display` 始终用斜杠分隔。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
