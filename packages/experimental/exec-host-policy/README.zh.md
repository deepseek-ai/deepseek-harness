---
description: "在 Session 可以使用的执行主机上运行其工具调用，并让其模型在这些主机之间切换。"
kind: "package-reference"
---

# @deepseek-ai/dsh-exec-host-policy

[English](README.md) | 中文

## 概述

在[执行主机注册表](../exec-host/README.zh.md)中注册的另一台机器上运行支持执行主机的工具，例如 `read` 和 `edit`。Host 插件通过 `ctx.execHostPolicy` 记录 Session 可以使用的机器及其调用所在的机器；以某台机器为目标的调用不会在其他任何机器上运行。在默认的 `switch` 风格下，Session 可以使用多台机器时，其模型用 `change_host` 切换。`parameter` 风格给这些工具增加可选的主机参数；`prefix` 风格增加按主机区分的副本，例如 `build_read`。其他工具在其他主机上调用失败，不访问任何机器的工具除外。该实验包需要显式组合。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [深入阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

插入执行主机注册表、至少一个执行主机提供方和本插件。[执行主机 bundle](../client-ui-exec-host/README.zh.md) 会插入这三者：它为用户 SSH 配置中的每个具体 `Host` 别名提供一个执行主机，并提供工作区，这些工作区的 Session 在其中一台执行主机上运行。插件用 `ctx.tools.setHosts()` 选择其作用域的执行主机注册表，该注册表提供该作用域或其子作用域（例如 preset）所选的任何根的条目；它的行可以位于作用域中的任意位置。根插件可以稍后加载或独立重新加载：没有加载根时，作用域的工具调用以 `TOOL_REGISTRY_UNAVAILABLE` 失败；根加载后，其工具在所选主机上运行。已注册的主机不为任何 Session 服务，直到 Host 插件把它列入该 Session 允许的主机。下面的 overlay 通过 `--patch` 传入，为基础 bundle 添加一台 SSH 主机：

```yaml
- insert:
    - id: exec-host
      name: '@deepseek-ai/dsh-exec-host'
    - id: exec-host-ssh
      name: '@deepseek-ai/dsh-exec-host-ssh'
      config:
        handle: build
        displayName: Build machine
        host: build-box
    - id: exec-host-policy
      name: '@deepseek-ai/dsh-exec-host-policy'
```

在 PTC 根之上，插件在选中的主机上提供 `run_code`，每个程序的调用都继承其 `run_code` 调用的主机和目录。插件像解析其他任何已绑定条目一样解析 `run_code`，因此允许主机的检查适用于这次调用，而程序发起的工具调用继承这次调用的目标。这些检查不限制程序自身的代码：它在本机的 PTC 运行时中运行，在 Session 沙箱模式的约束下，Node 代码仍然可以访问本机的文件、网络和子进程，而把这次调用移到另一台主机只会移动它的工具调用。这一访问范围归 [PTC 运行时](../../ptc-runtime/ptc-runtime-node/README.zh.md)所有：`disableNodeApi` 把 API 面限制为 ECMAScript 内建对象、定时器、`console`、`inspect`、`Image` 和宿主绑定，其默认值 `false` 则使 Node 全局对象、`import` 以及直接的文件系统、网络和子进程操作保持可用。可以使用多台机器的 Session，其程序在 `switch` 风格下可以调用 `list_host` 和 `change_host`；选择从下一次 `run_code` 调用起生效。`prefix` 风格搭配 PTC 根会在加载时失败，因为带前缀的 `run_code` 会失去程序入口的作用。卸载插件会移除该执行主机注册表，根的条目重新在本地运行。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `style` | `switch` | 模型选择主机的方式：`switch`（`change_host`）、`parameter`（支持执行主机的工具上的可选参数）或 `prefix`（支持执行主机的工具的带前缀副本） |
| `parameter` | `host` | `parameter` 风格的参数名 |
| `separator` | `_` | `prefix` 风格中主机与工具名之间的分隔符 |
| `localAlias` | `local` | dsh 所在机器的主机名 |

Session 允许的主机决定其模型能做什么。没有记录列表的 Session 只能使用本机。在 `switch` 风格下，可以使用多于一台机器的 Session，其模型会得到 `list_host` 和 `change_host`；对其他每个 Agent，插件通过该 Agent 上的工具限制隐藏这两个工具。其他插件从 `ctx.execHostPolicy` 读取 `canSwitchHosts(session)` 和本地主机别名；在每种风格下，`canSwitchHosts(session)` 都只根据列表的长度作答，不报告调用在哪台机器上运行，因此列表中唯一的机器不是所选机器的 Session 会被读作无法切换。模型无法切换时，选中的执行主机就是它唯一的机器：模型上下文中的工作目录行和 `workspace-write` 根目录给出该主机上的目录；工作区指令保留本机的用户全局指令，并在该主机 checkout 的指令之前加入该主机的 `~/.dsh/AGENTS.md` 和 `~/.agents/AGENTS.md`，二者以绝对路径标明；skill（技能）目录包含该主机的项目 skill 和家目录 skill，以及资源位于 URL 或没有资源基底的其他 skill，不包含安装在本机上的 skill；连接器的 CLI（命令行界面）路径以及本机的 DeepSeek Harness checkout 和 Web GUI URL 都被略去。模型可以切换时，选中其他主机期间，本机的用户全局指令和 skill 仍然可用，指令路径和 skill 路径会标明其所在的主机。

在 Session 不得使用的机器上发起的调用，会在审批和策略运行之前以 `HOST_NOT_ALLOWED` 失败。在 `switch` 风格下，这指的是列表不包含的所选机器。在 `parameter` 风格下，省略主机参数的调用在本机上运行，列表不包含本机时失败；指定列表之外的主机则属于未知主机。在 `prefix` 风格下，Agent 只能看到其 Session 的执行主机对应的带前缀副本，列表不包含本机时，不带前缀的名称调用失败。拒绝会给出允许的机器，或者报告其中没有一台已注册，并且只对支持执行主机的工具告诉模型如何指定允许的主机：不支持执行主机的工具既没有主机参数，也没有带前缀的副本，在这样的 Session 中无法运行。声明 `host: 'independent'` 的工具（例如 `list_host`）不访问任何机器，在任何 Session 中都能运行，`'explicit'` 工具 `change_host` 也是如此。在 `parameter` 风格下，不支持执行主机却声明了同名参数的工具保留它自己的参数，对它的调用在本机上运行，而列表必须包含本机。没有 Agent 的调用只能使用本机。

不得使用本机的 Session 保留其本地目录：不带主机的 `ctx.workingDirectory.set()` 改到另一个目录会以 `HOST_NOT_ALLOWED` 失败，因为这样的移动会选择本机。Session 的调用在执行主机上运行期间，创建或进入 worktree 会更早地以 worktree 插件的 `WORKTREE_HOST_UNSUPPORTED` 失败。指明某台允许的执行主机的移动可以通过，并让 Session 的调用留在那台主机上；指明列表不包含的机器的移动则失败。比较的两边都是规范路径：请求的目录和已记录的目录都通过 `ctx.fs` 按工作目录服务的方式解析，因此指向同一目录的 `.`、符号链接、末尾分隔符或 `..` 路径段都不算移动。工作目录服务恢复一个已消失的目录时，它唯一的那条 `workspace-root/change` 保留所选的执行主机，Session 不排入目录通知，因为它的工具调用使用的是该主机上的目录。在每种风格下，`setCurrentHost` 记录的选择都决定模型上下文包含哪台主机的项目指令和 skill；在 `parameter` 和 `prefix` 风格下，它不决定调用在哪里运行。

如果你限制模型可以调用的工具，请包含 `list_host`，以便模型在切换前查找主机名。

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-exec-host-policy)是完整的字段参考。`list_host` 列出调用方 Session 可以使用的已注册机器的名称，不连接这些机器，也不切换主机。`change_host` 接受这些名称之一：执行主机句柄或 `localAlias`。可选的 `cwd` 选择该主机上解析相对路径的目录；相对的 `cwd` 基于该主机上次的目录解析。省略 `cwd` 时，重新选择本 Session 在该主机上次使用的目录，最初是该主机的允许主机条目给出的目录。每次调用都针对一台主机和一个目录：`switch` 风格下是所选的主机和目录；`parameter` 和 `prefix` 风格下是指定的主机及其上次选中的目录，最初是该主机的允许主机条目给出的目录。本地主机始终使用 Session 的工作目录。执行主机句柄与 `localAlias` 相同时，每次 `change_host` 调用都以 `EXEC_HOST_ALIAS_CONFLICT` 失败；`list_host` 和 `prefix` 风格都不包含该主机。Session 的目录位于 [worktree 插件](../worktree/README.zh.md)记录的 worktree 中期间，该插件拒绝执行主机：`change_host` 在主机上检查过目录之后以 `WORKTREE_HOST_UNSUPPORTED` 失败，不改变任何选择，Session 离开该 worktree 之后又可以成功。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

`ExecHostToolRegistry` 是执行主机注册表：它本身没有工具，`ctx.tools` 在其中包含每个查看作用域所选根的视图，并在每次查询时解析。它按 `ExecHostStyle` 的改写结果提供该视图。`SwitchStyle` 复制每个既未声明 `host: 'explicit'` 也未声明 `'independent'` 的条目，保留其原型和属性描述符，并添加 `resolveHost`，它返回调用方 Agent 的 Session 所选的目标，即主机及其目录，或在该 Session 不得使用这台机器时抛出错误。每个副本在 `origin` 中指明来源，PTC 根的提示 section 沿该链查找。风格为每个根定义只保留一份副本，因为模型步骤只接受它声明过的条目对象。工具管线在准备根调用时调用一次 `resolveHost`，在策略之前拒绝不支持的组合，并让程序调用使用其 `run_code` 调用的目标。程序入口与其他任何条目一样被绑定，因此它的调用按 Session 的列表检查，其程序发起的调用继承这次调用的目标，而运行程序代码的运行时位于本机。

`ctx.execHostPolicy` 是各种风格共用的 Host 服务。它的操作都不联系任何主机；`setCurrentHost` 返回 promise，其余操作是同步的。`setAllowedHosts(session, hosts)` 替换该 Session 的工具调用可以在其上运行的机器，不改变其他任何内容：调用仍留在当前运行的机器上，一旦列表不包含这台机器，调用就会在那里被拒绝。条目可以是本机 `{ kind: 'local' }`，也可以是以句柄指定的执行主机及其上解析相对路径的目录 `{ kind: 'exec-host', id, cwd }`。这次调用拒绝空列表、`id` 为空的执行主机和重复列出的机器；它不检查主机是否已注册，也不检查目录是否存在，因此从进程外部取得其中任一项的调用方（例如创建[执行主机上的工作区](../client-ui-exec-host/README.zh.md)的 Remote）要先在该主机上检查。`allowedHosts(session)` 读取该列表；在记录列表之前，列表只有本机。`currentHost(session)` 读取 Session 的调用所在的机器；`setCurrentHost(agent, host)` 让后续调用在列表包含的一台机器上运行，对执行主机则在给定的目录中运行。它接收 Session 的 Agent，因为它通过 `ctx.workingDirectory.setHost()` 记录选择；机器不在列表中时它会拒绝，也会以 `working-directory/access` 监听器的拒绝而拒绝，例如 Session 的目录位于 worktree 中期间 worktree 插件的拒绝。`id` 至少要有一个字符，因为 `workspace-root/change` 会记录它，而工作目录的读取方会拒绝空的 `id`。[subagent 运行时](../../subagent/subagent/README.zh.md)在本地子级启动时通过 `setAllowedHosts` 把父级的列表复制到该子级，并把父级的当前主机记录在该子级的起始目录变更中。`canSwitchHosts(session)` 报告列表是否包含多于一台机器，`localAlias` 报告本机的名称；二者决定模型上下文如何描述主机。

switch 风格只注册一次 `list_host` 和 `change_host`，并按 Agent 隐藏它们：对 Session 只能使用一台机器的每个 Agent，它持有一个 `ctx.tools.restrict({ deny })`，该限制在 Agent 创建时设置，并在 Session 记录列表时更新。被隐藏的工具不出现在该 Agent 的 schema 中，对它的调用会作为未知工具被拒绝。prefix 风格读取查看方 Agent 的 Session 来选择带前缀的副本，并在 Session 记录列表时发出 `tools/change`。

该列表是插件记录 `plugin:exec-host-policy/allowed-hosts`，其 payload 是完整列表；以日志中的最后一条记录为准。payload 未通过校验的记录会被跳过，因此它之前的列表仍是该 Session 的列表。当前主机单独记录，并由工作目录服务记录：`setCurrentHost` 和 `change_host` 调用 `ctx.workingDirectory.setHost()`，后者追加 `workspace-root/change` `{ cwd, host: { id, cwd } }`，其中 `cwd` 是 Session 当前的本地目录，`host` 给出执行主机及其目录；选择本地主机时只追加 `{ cwd }`，选择未变化时不追加任何内容。这次调用在该服务按 Session 划分的队列中运行，因此同时发出的一次选择和一次目录移动按调用顺序提交；它还经过 `working-directory/access`，其他插件可以在那里拒绝它。目录读取方只读取 `cwd`，因此不会把其他主机上的路径当作本地目录。仅宿主可见的 `execHostPolicy` projection 把列表记录和这些事件折叠为允许的主机以及每个执行主机上次的目录。

支持执行主机的工具从 `exec.host` 读取目标，并自行通过执行主机注册表运行。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、配置和风格设置 |
| [`src/switching.ts`](src/switching.ts) | switch 风格按 Agent 提供的主机工具和提示上下文，以及各种风格共用的本地目录规则 |
| [`src/style.ts`](src/style.ts) | `ExecHostToolRegistry`、`ExecHostStyle`、共享的风格基类及其拒绝文本，以及定义复制 |
| [`src/switch-style.ts`](src/switch-style.ts) | switch 风格 |
| [`src/parameter-style.ts`](src/parameter-style.ts)、[`src/prefix-style.ts`](src/prefix-style.ts) | parameter 和 prefix 风格 |
| [`src/aliases.ts`](src/aliases.ts) | 本地主机和已注册执行主机的主机名 |
| [`src/selection.ts`](src/selection.ts) | 允许主机记录，以及基于该记录和 `workspace-root/change` 的 projection |
| [`src/list-host.ts`](src/list-host.ts)、[`src/change-host.ts`](src/change-host.ts) | 主机发现、选择和远程目录校验 |
| [`src/service.ts`](src/service.ts) | `ctx.execHostPolicy`：Session 允许的主机和当前主机，以及其模型能否到达多于一台主机 |

</details>

-----

<a id="further-exploration"></a>
## 深入阅读

- [执行主机注册表](../exec-host/README.zh.md)——执行主机标识、远程函数和连接生命周期。
- [执行主机子系统](../../../docs/subsystems/exec-host.zh.md)——公开服务参考。
- [文件工具](../../fs/tool-fs/README.zh.md)——在其他主机上运行的 `read`、`write` 和 `edit`。

-----

<a id="model-experience"></a>
## 模型体验

### 主机发现和选择的工具 schema

#### 模型可见内容

在 switch 风格下，可以使用多于一台机器的 Session，其模型能看到 [`list_host` 和 `change_host` 的工具 schema](../../../docs/tool-catalog.zh.md#deepseek-aidsh-exec-host-policy)。`list_host` 不接收参数，返回该 Session 可以使用的已注册机器的名称和显示名称，本地主机在允许时排在首位。`change_host` 接收 `host` 和可选的 `cwd`，并报告选中的主机和目录；Session 的工作目录位于已记录的 worktree 中期间，指明执行主机的调用以 [worktree 插件的拒绝](../worktree/README.zh.md#use-this-package)失败。其他任何 Session 的模型都看不到这两个工具。

##### `change_host` 描述的原文

```markdown
Select the host that your following tool calls run on; tool names and parameters stay the same. Tools that do not support the selected host fail; select a host that supports them. Called from a run_code program, the selection applies from the next run_code call, and the program's tool calls stay on its current host.
```

#### Token 影响

对可以使用多于一台机器的 Session，两个 schema 的 token 开销固定；其他情况下没有开销。只有模型调用 `list_host` 时，主机列表才会占用工具结果的 token。

#### KV Cache 影响

注册或移除主机不会改变工具 schema。列表让 Session 从一台机器变为多台，或从多台变回一台时，会添加或移除这两个 schema，从工具 schema 起使缓存复用失效。`list_host` 的结果和其他工具结果一样加入对话。

### 选中主机的上下文

#### 模型可见内容

在 switch 风格下，对可以使用多于一台机器的 Session，紧跟工作目录之后的运行时上下文会给出所选主机。选中本地主机时，上下文也会给出该主机名，因此模型能看到何时回到本地执行，例如变更本地工作目录后。对只能使用一台机器的 Session，即使这台机器是执行主机，也不提供该条目；此时单独的工作目录条目显示所选主机上的目录。对可以使用多台机器的 Session，工作目录条目仍显示 Session 的本地目录，[工作区指令](../../context/agent-instructions/README.zh.md#model-experience)路径和[已加载 skill 的基础目录](../../skill/tool-skill/README.zh.md#model-experience)以 `on host "<host>"` 结尾，标明持有该文件的本地主机别名或执行主机，例如 `Instructions from: AGENTS.md on host "build"`。只有 `canSwitchHosts(session)` 为 true 时才出现这一行，而它只读取列表的长度；所选机器不在列表中期间，这一行仍给出那台机器，尽管在那里的每次调用都被拒绝，而拒绝会告诉模型用 `change_host` 选择列表中的主机。

##### 选中本地主机时的原文

```markdown
Tool calls run on the local machine, host "<local alias>".
```

##### 选中其他主机时的原文

```markdown
Tool calls run on host "<host>" (<display name>) in directory "<cwd>"; relative paths resolve against that directory. The working directory applies to host "<local alias>". Tools that do not support this host fail.
```

#### Token 影响

对可以使用多于一台机器的 Session，选中本地主机时每个请求约 12 个 token，选中其他主机时约 60 个 token。每个标明其所在主机的指令路径或 skill 路径增加约 5 个 token。切换主机会发送文件在所选 checkout 中有差异的工作区指令；只有工作目录在其项目根目录下的深度不同时，才会发送完整的指令链。

#### KV Cache 影响

运行时上下文位于缓存的系统提示之后；选择其他主机或目录会替换该条目，从运行时上下文起使缓存复用失效。

### `parameter` 风格的主机参数

#### 模型可见内容

支持执行主机的工具获得一个由 `parameter` 命名的可选字符串参数，描述为 `Host to run this call on. Omit it, or pass "<local alias>", to run on the local machine when this session may use it.`。其他工具的 schema 不变；该风格不注册这两个主机工具，也不提供选中主机的上下文。

#### Token 影响

每个请求中，每个支持执行主机的工具 schema 约增加 25 个 token。

#### KV Cache 影响

前缀稳定；参数文本不随注册变化。

### `prefix` 风格的带前缀工具

#### 模型可见内容

对 Session 可以使用的每台执行主机，每个支持执行主机的工具以 `<host><separator><tool>` 再出现一次，其中主机句柄只保留 `[a-zA-Z0-9_-]` 字符，描述以 `Runs on host "<handle>". ` 开头。不带前缀的工具在列表包含本机时在本机上运行，否则失败；该风格不注册这两个主机工具，也不提供选中主机的上下文。

#### Token 影响

每个请求中，Session 可以使用的每台执行主机增加一份所有支持执行主机的工具 schema。

#### KV Cache 影响

只要 Session 的执行主机不变即保持前缀稳定；注册或移除其中一台，或者记录另一份列表，都会改变工具 schema，从其起使缓存复用失效。

### 其他主机上的工具调用

#### 模型可见内容

不支持所选主机的工具调用以 `HOST_UNSUPPORTED` 失败。在 Session 不得使用的机器上发起的调用以 `HOST_NOT_ALLOWED` 失败，并带有下列前三段文本之一。对只能使用一台机器的 Session，第一段文本省略最后一句；对本机，其中的 `host "<host>"` 改为 `the local machine, host "<local alias>"`。对不支持执行主机的工具，第二段和第三段文本省略最后一句，这类工具既没有主机参数，也没有带前缀的副本。把列表之外的主机名传给 `change_host` 或主机参数时，调用作为无效参数失败，并带有第四段文本。在每段文本中，`<quoted names>` 是该 Session 可以使用的已注册机器。这些机器都未注册时，前三段文本把本应给出这些机器的句子替换为 `None of its allowed hosts is available.`，并且不提示下一步操作，第四段文本以 `available hosts: none` 结尾。

##### switch 风格下所选执行主机不在列表中时的原文

```markdown
Tool calls of this session cannot run on host "<host>". Allowed hosts: <quoted names>. Select one with change_host.
```

##### parameter 风格下省略主机参数时的原文

```markdown
Tool calls of this session cannot run on the local machine, host "<local alias>". Allowed hosts: <quoted names>. Name one in the "<parameter>" parameter.
```

##### prefix 风格下调用不带前缀的工具时的原文

```markdown
Tool calls of this session cannot run on the local machine, host "<local alias>". Allowed hosts: <quoted names>. Call the tool under the name that starts with an allowed host.
```

##### 主机名不在列表中时的原文

```markdown
unknown host "<name>"; available hosts: <quoted names>
```

#### Token 影响

普通工具结果的 token；上述每条拒绝文本约 30 个 token。

#### KV Cache 影响

只追加：结果像其他工具结果一样加入对话记录。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **只有支持执行主机的工具能在其他主机上运行**——选中其他主机时，普通工具以 `HOST_UNSUPPORTED` 失败；`'explicit'` 工具 `change_host`，以及 `list_host`、`web_fetch` 和 `todo_write` 这类 `'independent'` 工具，无论在哪个 Session 中都在各自原本的运行位置运行。该错误会给出所选主机，并建议切换回本地主机，模型无法切换主机时也是如此。
- **`list_host` 和 `change_host` 只对已注册的 Agent 隐藏**——这两个工具为整个作用域注册，对 Session 只能使用一台机器的每个 Agent，由一项限制把它们隐藏。不带 Agent 的工具视图会列出二者；此时 `change_host` 因缺少 Agent 而失败，`list_host` 只给出本机。
- **随附的入口都不会给 Session 多台机器**——执行主机 bundle 通过 `ctx.execHostPolicy` 为一个工作区的 Session 记录唯一的一台主机，因此它们的模型永远看不到 `change_host`；需要由模型切换的 Host 插件记录更长的列表。
- **列表限制的是工具调用，而不是 Host 插件**——Host 进程中的插件通过 `ctx.execHosts` 到达每一台已注册的执行主机，并从 Session 日志所选的主机读取项目指令和 skill。如上文所述，列表的长度会改变模型上下文，但构建上下文的插件不必查阅列表。
- **没有列表记录的日志只允许本机**——列表是实验包的 `plugin:` 记录，格式迁移以尽力而为的方式保留这类记录，读取方也可能跳过它。这样的 Session（包括原先被限制在某台执行主机上的 Session）可以使用本机，而不能使用任何执行主机，直到 Host 插件再次记录它的列表。
- **列表不经检查就被记录**——它可以指向未注册的主机或不存在的目录，在那里的调用会在运行时失败。执行主机的 `id` 为空时会被拒绝，因为 `workspace-root/change` 携带它。列表去掉 Session 的调用所在的机器时，选择仍留在那台机器上，调用会被拒绝，直到 `setCurrentHost` 或 `change_host` 选择列表中的一台机器。
- **列表不作用于程序自身的代码**——程序的工具调用在其 `run_code` 调用所在的机器上运行，该机器已获 Session 的列表允许，但发起这些调用的代码在本机的 PTC 运行时中运行，在那里，Node 代码在 Session 沙箱模式的约束下可以访问本机的文件、网络和子进程。因此，可以使用某台执行主机但不得使用本机的 Session 能够运行调用到达该主机的程序，而程序本身在本机上运行。[PTC 运行时](../../ptc-runtime/ptc-runtime-node/README.zh.md)用 `disableNodeApi` 限制这一 API 面，本插件不设置该选项。
- **不以任何机器为目标的工具在 Host 进程中运行**——列表不限制声明 `host: 'independent'` 的工具，例如 `web_fetch`、`todo_write` 或 `skill`，因为这类工具本身不访问任何机器。因此，不得使用本机的 Session 可以调用这类工具，而该工具在本机上读取或写入的任何内容都不在列表的范围之内。
- **工具调用在执行主机上运行的 Session 无法创建或进入 worktree**——checkout 是本机上的目录，因此 worktree 插件在运行 Git 命令或分配目录之前就以 `WORKTREE_HOST_UNSUPPORTED` 拒绝。通过 `change_host` 或 `setCurrentHost` 选择本机可以解除这项拒绝。worktree 插件不读取列表：列表不包含本机、而调用尚未在执行主机上运行的 Session，改为在目录移动时被拒绝，错误为 `HOST_NOT_ALLOWED`，此时 checkout 和分支已经存在，该错误会报告二者被保留。
- **在 `parameter` 和 `prefix` 风格下，项目上下文只跟随所选主机**——每次调用都指定自己的主机，但模型上下文中的指令链、skill 目录、`workspace-write` 根目录和连接器路径来自 `ctx.workingDirectory.host(session)` 给出的那台机器。这两种风格不注册任何能改变它的工具，因此列表包含多台机器的 Session 读到的是其中一台主机（即所选主机）的项目规则和 skill，而它的调用可以在列表中的任何一台机器上运行；Host 插件通过 `setCurrentHost` 改变这一选择。
- **列表变更不会阻止已解析主机的调用**——等待审批的调用，以及正在运行的 `run_code` 程序中的调用，都保留它们在列表变更之前解析出的机器。
- **列表中只有一台机器而选择在它之外时，模型无法把选择改回来**——`canSwitchHosts(session)` 只根据列表的长度作答，因此列表只有一台机器的 Session 既看不到 `list_host` 也看不到 `change_host`，而在选择指向另一台机器期间，跟随该选择的调用会被拒绝；`setAllowedHosts` 替换掉一份更长的列表之后就可能出现这种情况。只有选择列表中那台机器的 Host 操作（例如 `setCurrentHost`）或新的 Session 才能改变这一点。
- **包含多台机器却不包含本机的列表仍会让上下文给出本机**——构建模型上下文的插件读取 `canSwitchHosts(session)`，此时它为 true，因此[工作目录上下文](../../context/working-directory-context/README.zh.md)、[沙箱根目录](../../sandbox/sandbox-policy/README.zh.md)、[连接器路径](../../connector/cli-account/README.zh.md)、[指令链](../../context/agent-instructions/README.zh.md)、[skill 目录](../../skill/tool-skill/README.zh.md)以及 Harness checkout 和 Web GUI URL 都像对任何可以切换的 Session 那样给出本机的目录和文件，尽管该 Session 的每次调用都在列表中的某台执行主机上运行。
- **位于已记录 worktree 中的 Session 无法选择执行主机**——Session 的目录位于 [worktree 插件](../worktree/README.zh.md#known-limitations-and-deferred-work)记录的 worktree 中期间，该插件拒绝这一选择。在 `parameter` 或 `prefix` 风格下指定自己主机的调用不记录选择，也不会被拒绝。
- **本地目录移动会让工具调用回到本机**——Session 的调用在执行主机上运行期间，进入或创建 worktree 会改为被拒绝，而其他任何不指明执行主机的宿主移动（例如不带执行主机的 `ctx.workingDirectory.set()`）会记录不带 `host` 的 `workspace-root/change`，并选择本机；之后需要再次调用 `change_host`。
- **卸载插件或在没有插件时恢复会让工具调用回到本机**——没有该插件时，没有风格绑定调用，即使 Session 最后一个 `workspace-root/change` 指向其他主机，调用也在本地运行；较旧的 dsh 或不含该插件的组合只读取其 `cwd`。选中主机的上下文随插件一起消失。
- **只有本地子 Agent 继承主机**——subagent 运行时在本进程中启动的子级，在委派开始时复制父级允许的主机和当前主机，父级之后的变化不会传到子级。外部 subagent 后端在本机上运行自己的进程；由定时任务或其他 Session 工具创建的 Session 一开始只有本机。
- **其他主机上的 Session 的子级在父级所在的位置启动**——Host 插件传给 subagent 服务的 `SubagentActivationSpec` 中的 `cwd` 指的是本机上的目录，因此无法把子级放到该主机的另一个目录中。在父级的执行主机上启动的本地子级，其 `cwd` 指向的目录不同于父级的目录时，以 `EXEC_HOST_CWD_UNSUPPORTED` 启动失败，因此在这样的 Session 中根据[创建建议](../../extensions/creation-recommendations/README.zh.md)创建页面会失败。`subagent` 工具不接收目录。
- **选择主机会通知目录观察方**——`workspace-root/change` 的读取方（例如变更请求面板）会把每次选择当作 `cwd` 不变的事件接收，并可能重新检查本地 checkout；每个 `working-directory/access` 监听器也会像对目录移动那样为一次选择运行。
- **结果路径不标明主机**——结果中的 `path` 值是所选主机上的路径，没有标明是哪台主机。
- **远程约束只有命令需要 runner**——其他主机上的调用按其解析出的模式运行，或按有人在本机批准的更宽模式运行。守护进程的文件围栏在任何平台上都约束 `write`、`edit` 和 `apply_patch` 在该主机上的写入，而 `read-only` 或 `workspace-write` 下的 `bash` 命令需要该主机上有可用的沙箱 runner（Linux 上是 `bwrap`），否则以 `SANDBOX_UNAVAILABLE` 失败，而不是不受约束地运行。不会发送额外的可写根目录。
- **本插件不请求审批**——在其他主机上的调用不会弹出审批提示，策略是唯一的关卡。
- **skill 菜单列出本机的 skill**——Web UI 的 `/` 菜单读取 Session 在本机上的本地目录，因此选中其他主机期间，它可能提供 agent 的 skill 目录中没有的 skill，选择这样的 skill 会把其名称作为纯文本发送。
- **未覆盖 Windows**——组合测试启动的执行主机守护进程只在 POSIX 上测试。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

提示上下文使用工作目录的顺序加一，因为系统提示的顺序表中没有 exec-host-policy 的条目。

</details>
