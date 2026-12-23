---
description: "按照调用 Session 的文件策略创建、进入并离开保留的 Git 工作树。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-worktree

[English](README.md) | 中文

## 概述

从本地提交创建隔离的检出目录，并在其中继续同一个 Session。每次操作创建新的具名分支，源检出目录保持不变。除归档清理外，所有写入均受现有沙箱约束。离开检出目录会保留文件与分支。服务还负责新 Session 要求起始的工作树：请求、在第一个轮次之前的创建，以及已删除工作树的恢复。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [深入探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

将服务与 `workingDirectory`、`fs`、`subprocess`、`sandbox`、`sandboxPolicy` 和 `sessionProjections` 提供方一起挂载。归档清理还需要 `workspaceRegistry` 与 `sessionQuery`，并在挂载了 `sessionProjectionCache` 时使用它；缺少前两者时服务只创建与恢复。服务会挂载[链接工作树授权](../sandbox-policy-git/README.zh.md)，它在 macOS 和 Linux 上让在链接工作树中工作的 Session 能在 `workspace-write` 下写入其仓库的 Git 目录。模型需要此操作时，再添加工具包。

```yaml
- name: '@deepseek-ai/dsh-experimental-worktree'
- name: '@deepseek-ai/dsh-experimental-tool-worktree'
```

`ctx.worktrees.create(agent, { name?, from?, fetch? }, signal?, onPhase?)` 创建新分支与检出目录，再通过 `ctx.workingDirectory.set` 进入规范化的检出目录。检出目录是本机上的目录，因此 Session 的工具调用在执行主机上运行时，`create` 与 `enter` 会在执行任何 Git 命令或分配目录之前以 `WORKTREE_HOST_UNSUPPORTED` 拒绝。`from` 在创建前解析为本地提交，默认是 `HEAD`。`fetch: true` 时，`from` 必须是某个已配置远程的远程跟踪分支完整引用名 `refs/remotes/<remote>/<branch>`，远程名相互嵌套时取最长的；创建前先运行 `git fetch --no-tags --no-recurse-submodules --no-write-fetch-head --no-auto-maintenance <remote> +refs/heads/<branch>:<from>`，只获取这一个分支，再解析获取到的提交。获取在 Session 的沙箱策略与命令期限下运行，不会提示输入，获取失败时不创建任何东西；暂存、未暂存、未跟踪以及被忽略的源文件均不复制。`baseCommit` 报告解析出的提交对象名称；仓库本地的替换引用仍作用于检出的内容。检出操作禁用已配置的 Git clean、smudge 和 process 过滤器，不修改仓库配置。分支或检出路径已存在时会报错。返回记录包含 `path`、`branch`、`baseCommit` 和 `repositoryRoot`。可选的第四个参数 `onPhase` 在请求要求获取时先收到 `fetch`，在校验、分配目录与创建分支之前收到 `prepare`，在写入文件并进入检出之前收到 `checkout`；它不得抛出异常。

`ctx.worktrees.enter(agent, { name }, signal?)` 通过 `ctx.workingDirectory.set` 把 Session 移入它所在检出的池中已有的工作树。与 `create` 一样，Session 的工具调用在执行主机上运行期间，它以 `WORKTREE_HOST_UNSUPPORTED` 拒绝。`name` 是相对该池的目录，即 `create` 给工作树的名称。该目录必须解析到池内，并且是仓库已登记的工作树；否则调用以 `WORKTREE_NOT_FOUND` 拒绝，Session 留在原处。进入不执行任何会写入的 Git 命令，返回检出目录的 `path`、HEAD 未分离时的 `branch`，以及 Session 进入前所在的 `repositoryRoot`。

`ctx.worktrees.exit(agent, signal?)` 找到包含 Session 当前目录的已记录工作树，通过 `ctx.workingDirectory.set` 把 Session 送回该工作树的 `repositoryRoot`，并返回所离开工作树的记录：日志中有创建记录时返回创建记录，否则返回进入记录。记录可以是 Session 自己的，也可以是 fork 继承的；嵌套的工作树每次调用退出一层。检出目录与分支保留。没有已记录的工作树包含当前目录时，调用以 `WORKTREE_NOT_ENTERED` 拒绝；源检出已不存在时，以工作目录服务的错误拒绝。

Session 的目录位于其日志（它自己的部分或 fork 继承的前缀）记录为已创建或已进入的工作树之内期间，服务拒绝为该 Session 的工具调用选择执行主机，因为工作树的文件在本机上。加上执行主机上对 `create` 与 `enter` 的拒绝，这使 Session 的工作树和它的工具调用保持在同一台机器上。服务的 `working-directory/access` 监听器以 `WORKTREE_HOST_UNSUPPORTED` 拒绝在这种情况下选择执行主机的每一次访问，这样的访问不记录任何内容：包括 `ctx.workingDirectory.setHost(agent, host)`、指明主机且指向已记录工作树内某个目录的 `ctx.workingDirectory.set`，以及经由 `setHost` 的 `ctx.execHostPolicy.setCurrentHost` 和 [exec-host-policy 插件](../exec-host-policy/README.zh.md)中供模型调用的 `change_host`。错误消息给出主机（写法与 `change_host` 接收的一致）和工作树的目录：

```text
Tool calls of this session cannot run on host "<host>" while its working directory is in the worktree "<path>", whose files are on the local machine. Leave the worktree first, then select the host.
```

选择本机不会被拒绝，指明执行主机且目录位于所有已记录工作树之外的移动也不会被拒绝，`exit` 之后 Session 可以再次选择执行主机。无法解析的请求路径留给工作目录服务报告。

`ctx.worktrees.restore(agent, { path, branch, baseCommit, repositoryRoot }, signal?, onPhase?)` 在记录的目录重新检出被删除的 worktree。它在修改前校验记录中的仓库根目录、完整提交对象名、分支和配置池内的规范目标路径。它只通过 `git worktree remove` 移除缺失目标的未锁定登记；其他 worktree 与锁定登记保持不变。其命令在 Session 的策略下运行，边界是记录中的源检出目录，它包含目标目录，因此自身根就是被删除 worktree 的 Session 也能恢复它。随后在分支仍存在时检出该分支，否则在 `baseCommit` 重新创建同名分支，并通过 `branchRecreated` 报告是哪种情况。目录已存在时会报错。调用方 Session 的工作目录不变，从未提交的修改无法恢复。检出与创建时一样禁用过滤器。`onPhase` 在检查目录、清理登记与创建分支之前收到 `prepare`，在写入文件之前收到 `checkout`；它不能抛出异常。

每次创建都会在目录切换之后向 Session 日志追加一条 `plugin:worktree/created` 事件，因此 `worktree` 投影列出该 Session 的检出目录，位于 fork 继承前缀内的条目 `owned` 为 false。每次进入都会追加一条 `plugin:worktree/entered` 记录，`exit` 和对执行主机的拒绝都读取它：归档 Session 从不移除它只是进入过的检出目录，进入记录也不会让 Session 已离开的检出目录保留下来。Workspace 归档某个 Session 时，服务为该 Session 自己创建的第一个检出目录登记一条 `scheduled` 清理并立即返回；检查在后台进行。`retainOnArchive` 开启时，归档不登记任何清理，所有检出目录都保留；该字段是 volatile 字段，每次归档时读取，[工作树界面](../client-ui-worktree/README.zh.md)在插件页该套件的 worktree 行上以开关编辑它。只要任一未归档 Session 仍引用该目录——通过记录的创建，或通过位于其中的工作目录（祖先子代理已归档的 Session 视为已归档；冷 Session 从投影缓存或其日志读取）——目录就保留。冷创建者经 `sessionQuery.observeSession` 观察，不会被挂载或恢复运行。归档即用户授权删除该目录，因此清理不读取任何沙箱策略，其 Git 命令不经沙箱执行；只有下述检查约束它。符合条件的目录在路径锁内再做一次使用检查后，在记录中的源检出目录（它包含目标目录）执行不带 force 的 `git worktree remove`；路径锁同时通过 `working-directory/access` 阻塞针对该路径的 `ensure`、`set` 与 `setHost`；分支及其提交保留。跟踪文件改动、未跟踪文件、已初始化的子模块（仓库位于检出目录管理目录的 `modules` 中）、锁、分离 HEAD、分支不匹配以及位于配置池之外的目标都会保留目录。被忽略的文件以及对 skip-worktree 或 assume-unchanged 文件的改动不会：`git status` 不报告这两类内容，Git 删除目录时一并丢弃它们。检查不识别已提交的内嵌仓库；Git 会拒绝这类删除，本次尝试以 `failed` 结束。检查读到 `git status` 的第一条记录即停止，并以流式读取工作树列表，查找该检出目录期间在内存中保留其条目；两者的输出都不受 `maxOutputBytes` 限制。不检查进程：仍在写入的进程会让 Git 拒绝删除，空闲进程的下一条命令会失败。取消归档会取消尚未获准的删除，并等待已获准的删除结束。`cleanupOf(session, revision)` 读取本次尝试，或等待指定修订号结束，状态为 `scheduled`、`retained`、`removed` 或 `failed`；失败时 Session 仍保持归档并记录警告。此事件存在之前创建的检出目录，以及更早归档的 Session，不会被扫描。

Session 可以在第一个轮次之前要求在工作树中开始。`ctx.worktrees.request(session, from, name, signal)` 追加一条 `plugin:worktree/request` 记录，其中包含基准（本地分支或远程跟踪分支的完整引用名，或表示 HEAD 的 null）以及可选的分支名；分支名必须符合 Git 的分支名规则，并且在检出中尚未使用。`cancel(session)` 撤回请求。`sessionState(session)` 报告请求、已创建的工作树、正在进行的创建或恢复、最近一次失败的尝试、`checkMissing(session, signal)` 最近一次发现的已不存在的工作树，以及消息在等待什么；每个 `worktree/session-changed` 事件表示结果可能已变化。`inspectSource(session, signal)` 读取新工作树将从中开始的分支与提交，以及 Session 的沙箱会拒绝创建的原因：`read-only` 下总是拒绝，`danger-full-access` 下从不拒绝，`workspace-write` 下只有检出目录位于 Session 沙箱策略的规范工作区根内，且公共 Git 目录位于该根或策略的某个额外可写目录内时才不拒绝；`baseBranches(session, query, signal)` 列出当前检出的分支、各远程的默认分支、其他本地分支，以及各远程的其他分支和该远程对应的仓库名，每组最多 `maxBaseBranches` 个。服务在 Session 的第一个步骤提议时创建所请求的工作树。消费方在自己的 `agent/inbox/inserted` 监听器中调用 `holdTurn(agent, message, signal)` 时，消息改为等待：工作树创建完成后才开始它的这一轮，`stopCreation(session)` 停止正在进行的尝试，`retry(session, fetch)` 再做一次尝试，撤回请求则让消息在当前检出中继续。对在起始工作树中工作的 Session，工作树已不存在时同样的暂留会等待，直到 `restoreMissing(agent, signal)` 重新检出它、`continueInProject(agent, signal)` 把 Session 移到源检出目录，或之后的某次 `checkMissing` 发现工作树又可用（例如它在 Session 之外被放回原处）。在 forge 组合包中，[工作树界面](../client-ui-worktree/README.zh.md)就是这个消费方。这些调用的失败 code 为：不在检出中时 `WORKTREE_NOT_A_CHECKOUT`；第一个轮次已开始或工作树已创建之后请求或撤回时 `WORKTREE_SESSION_STARTED`；创建正在进行或 Session 的 Agent 有其他任务时 `WORKTREE_SESSION_BUSY`；没有消息等待或已有尝试进行时重试为 `WORKTREE_NOT_WAITING`；Session 没有已创建的工作树时 `WORKTREE_NO_SESSION_WORKTREE`。

永久删除回收时不登记清理尝试。收到 `workspace/session-stop` 时，服务趁日志仍在读取每个被停止会话自己创建的第一个 checkout，并保存在内存中；归档的停止只读取。收到 `workspace/session-deleted` 时，对已删除成员的 checkout 应用归档规则：`retainOnArchive` 开启时什么都不读也不删，所有已删除成员都视为已离开，同一次停止中未被删除的成员保留自己的 checkout 并丢弃记录。已删除成员尚未结束的归档尝试先结算再被遗忘。删除不等待回收，停止与通告之间的进程重启会丢失这些记录，服务停止后才通告的删除不回收任何东西，失败记为 warning；不发出 `worktree/cleanup` 事件。

预期失败抛出 `WorktreeError`，其 `code` 为：名称被 Git 或池规则拒绝、起始修订为空或恢复记录违反文档约束时为 `WORKTREE_INVALID_ARGUMENT`，Git 无法解析的起始修订或基础提交则以 `WORKTREE_COMMAND_FAILED` 失败；分支或路径已存在时为 `WORKTREE_ALREADY_EXISTS`；登记被锁定时为 `WORKTREE_LOCKED`；进入时名称在池中选不到已登记的工作树为 `WORKTREE_NOT_FOUND`；Session 的目录不在任何已记录工作树内却调用退出时为 `WORKTREE_NOT_ENTERED`；Session 的工具调用在执行主机上运行期间调用 `create` 或 `enter` 时为 `WORKTREE_HOST_UNSUPPORTED`，这类调用在执行任何命令之前即被拒绝，Session 的目录位于已记录工作树内期间选择执行主机时也是这个错误码；命令以失败状态退出、超过 `maxOutputBytes` 或超过 `timeoutMs` 时分别为 `WORKTREE_COMMAND_FAILED`、`WORKTREE_OUTPUT_TOO_LARGE` 和 `WORKTREE_TIMEOUT`；服务释放后为 `WORKTREE_UNAVAILABLE`。目录分配之后的失败会在消息中加入保留产物的说明，并保留原错误的 `name` 与 `code`；调用方取消仍是 `AbortError`。

默认检出目录是 `<current checkout root>/.agents/worktrees/<name>`。返回的 `repositoryRoot` 是调用方当前检出目录的顶层目录；如果它是链接检出目录，工作树父目录就嵌套在其中。省略名称时，名称由前缀 `dsh-`、Session id 中 UUID 的前 8 位十六进制数、一个连字符和 4 位随机十六进制数组成，例如 `dsh-6b1f02c4-9a3e`；Session id 不含 UUID 时，前缀后接 8 位随机十六进制数。仅当服务的分配操作创建了父目录时，服务才会写入内容为 `*` 加换行符的 `.gitignore`；已有文件与忽略规则保持不变。每条 Git 和 Node 命令各自受 `timeoutMs` 时限约束，默认 5 分钟，使大仓库在较慢的文件系统上也能完成检出；取消仍会终止正在运行的命令。相对路径 `directory`、生成名称使用的 `namePrefix`、可执行程序、进程限制与 `retainOnArchive` 可在[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-experimental-worktree)中查阅。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

Git 与目录分配通过挂载的子进程及沙箱提供方执行，沿用调用 Session 的文件策略；归档清理不经沙箱执行。创建操作本身不会扩大目标目录或共享 Git 管理目录的写权限；在链接工作树中工作的 Session 通过链接工作树授权持有后者的写权限。目录创建独占申请目标路径；取消或初始化失败可能留下已有产物，错误会包含其路径。服务销毁会中止待完成操作，并等待它们结束。

请求是一条 `plugin:worktree/request` 记录，由 `sessionWorktree` 投影与此前版本写入的 `plugin:client-ui-forge/worktree` 记录一起折叠：请求与撤回在第一个 `turn/start` 或创建之前生效；在第一个 `step/start` 之前，未完成请求的第一次创建生效，它读取自 `plugin:worktree/created` 记录或此前版本写入的 `created` 记录。该投影还从 Session 头部与每个 `workspace-root/change` 记录 Session 的目录；它的客户端视图随 Session 摘要下发，在该目录就是所创建的工作树或位于其下时为该工作树，否则为 null。请求用本地分支或远程跟踪分支的完整引用名指定基准（此前版本记录的本地短名称仍可解析），并可指定分支名。`holdTurn` 在这次投递唤醒 Agent 之前启动 Session 所属 Agent 的维护任务，因此 Agent 会暂存唤醒，等这次暂留结束后才开始这条消息的这一轮。排给下一步的消息（例如其他插件注入的通知）不开启一轮，也不启动暂留。暂留用请求的分支名或新的自动名称进行一次尝试，基准是远程跟踪分支时先获取它；它发布正在进行的阶段，设置 `held`，`waiting` 为 `creation`。尝试失败（其分支、基准、是否获取、失败步骤、原因以及分支或目录是否已存在以 `failure` 留在状态中）或经 `stopCreation` 停止后，暂留继续等待：`retry` 再做一次尝试，`fetch` 参数为 false 时不获取；用另一个名称调用 `request` 会改变下一次尝试；撤回请求则让消息在当前检出中继续。Agent 空闲且 Session 在所创建工作树中工作时，进入下一轮队列的每条消息都会启动一次暂留，检查该工作树是否缺失；缺失期间暂留以 `waiting` 为 `restoration` 等待，`restoreMissing` 或 `continueInProject` 在暂留内运行，之后放行消息，发现工作树可用的 `checkMissing` 同样放行消息；检查无法给出结果时立即放行。Agent 的取消与调用方的 signal 都会结束暂留；Agent 正在运行一轮或其他维护任务时进入的消息不会被暂留。新目录的工作目录通知排进队列，由第一步认领。一个 `agent/pre-step` 监听器在请求仍未完成的 Session 的第 1 步创建工作树，覆盖没有被暂留的消息；它把通知移入本步提议的消息，失败时这一轮结束、请求保留。没有消息等待时，`restoreMissing` 与 `continueInProject` 以各自的维护任务运行；`restoreMissing` 以 `restoration` 发布正在进行的步骤。

恢复在修改前记录 `restoring`，仅在成功后记录 `restored`，投影在重载后保留未完成的恢复。目录存在本身不能放行等待中的消息：检出根目录与共享 Git 目录必须与记录的工作树一致。服务释放时先取消并等待所有创建、恢复与等待任务结束，再释放投影。

`checkMissing` 在以下情况判定工作树缺失：Session 的目录位于所创建的工作树内，并且 `ctx.fs.lstat` 在那里找不到目录，或该目录不是所记录仓库的检出；再由源仓库中的 `show-ref` 判断分支是否还在。源仓库中的命令在 Session 的策略下运行，边界是该仓库，因为 Session 自身的根就是那个缺失的目录。`baseBranches` 在 `maxBaseListBytes` 以内对 `refs/heads/` 与 `refs/remotes/` 运行 `for-each-ref --sort=-committerdate`，从 `refs/remotes/<remote>/HEAD` 取每个远程的默认分支，略过其他符号引用与未配置远程的分支，按当前分支跟踪的远程、`origin`、其余远程的顺序排列，并用获取地址（没有获取地址的远程用推送地址）的路径命名各远程的仓库，不含用户、主机与 http 查询串，因此列表中只有路径，没有远程 URL：本地路径按 Git 的配置给出，没有路径的地址，以及包裹的不是 `scheme://` URL 的远程助手地址，不给出仓库名；带名称的 `request` 按 Git 的分支名规则检查名称，并在检出中运行 `show-ref`。这些查询各自在 `queryTimeoutMs` 后结束。

| 源码 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 解析源提交、创建检出目录并发布新的工作目录 |
| [`src/process.ts`](src/process.ts) | 约束字面参数、限制输出并等待进程终止 |
| [`src/directory.ts`](src/directory.ts) | 申请目标目录并初始化新建工作树父目录的忽略文件 |
| [`src/session-worktree.ts`](src/session-worktree.ts) | 请求记录、投影、等待中的消息，以及在第一步创建 |
| [`src/checkout.ts`](src/checkout.ts) | 只读 Git 查询：源检出、沙箱限制、缺失的工作树与基准分支 |

本包不发布运行时不变量伴随入口：Git 拥有工作树注册信息，工作目录服务拥有 Session 目录；本包不保留二者的独立投影。

</details>

-----

<a id="further-exploration"></a>
## 深入探索

- [工作树子系统](../../../docs/subsystems/worktrees.zh.md)——请求、结果与服务参考。
- [工作目录](../../session/working-directory/README.zh.md) — 记录的 Session 目录与目录切换。
- [工作树工具](../tool-worktree/README.zh.md) — 面向模型的创建操作。
- [子进程](../../subprocess/subprocess/README.zh.md) — 进程所有权与执行环境。

-----

<a id="model-experience"></a>
## 模型体验

通过工作树工具的创建结果、工作目录服务记录的 Session 上下文，以及 Session 的目录位于已记录工作树内期间选择执行主机的工具的失败，间接影响模型；Session 在所请求的工作树中开始时，工作目录服务关于新目录的通知排在用户消息之后，进入第一次请求的消息。

#### KV Cache 影响

本包不贡献提示文本。其消费方负责追加工具结果与记录的目录上下文。所请求工作树的通知属于 Session 的第一次请求，此时还没有已缓存的前缀。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **按池内名称进入**——`enter` 只能到达 Session 所在检出的配置池中已登记的工作树。位于另一个检出的池中的工作树要从那个检出进入，位于所有池之外的工作树无法到达。
- **保留的产物**——离开工作树时保留其分支和文件，归档清理也从不删除分支。安装失败同样可能保留部分产物；删除失败可能留下部分目录，可在保留的分支上恢复覆盖。
- **拒绝执行主机**——`create` 与 `enter` 需要本机，因为检出目录是本地目录，Session 的工具调用必须能够访问它。Session 的工具调用在执行主机上运行期间，二者都会在运行 Git 命令或分配目录之前以 `WORKTREE_HOST_UNSUPPORTED` 拒绝；选择本机可以解除这项拒绝。`exit` 与 `restore` 不会被拒绝。
- **只对已记录的工作树和已记录的选择拒绝执行主机**——Session 的目录位于其日志记录为已创建或已进入的工作树之内期间，选择执行主机会以同一个错误码被拒绝；离开所有已记录的工作树即可解除这项拒绝。目录位于没有这种记录的工作树中的 Session（例如 Session 创建时其目录已经位于其中的工作树，或其他 Host 操作把它移入的工作树）可以选择执行主机，不加载本插件的组合中的每个 Session 也是如此。在 [exec-host-policy](../exec-host-policy/README.zh.md) 的 `parameter` 或 `prefix` 风格下指定自己的执行主机的调用不记录选择，也不会被拒绝。
- **默认仅限本地提交**——创建操作只获取请求指定的那一个远程分支，不会获取其他远端提交或部分克隆中缺失的对象、初始化子模块、安装依赖或复制未提交文件。Git 满足执行要求时，本地对象缺失会导致创建失败。
- **过滤器处理前的内容**——检出时跳过已配置的过滤器，以避免执行仓库配置的程序或隐式下载。Git LFS 指针与加密 blob 保持存储时的形式；拉取实体内容或解密由用户另行执行。
- **执行要求**——子进程提供方必须在与文件系统提供方相同的执行环境中提供 Git 与 Node。Git 必须识别 `GIT_NO_LAZY_FETCH`：Git 2.45 及 2.39.4、2.40.2、2.41.1、2.42.2、2.43.4、2.44.1 维护版本均支持；更早的版本会忽略该变量并继续执行而不报错，因此创建操作可能从 promisor 远程获取缺失的部分克隆对象。`git --no-lazy-fetch` 选项会拒绝这些版本，但它仅在 Git 2.45 及以后存在，也会拒绝上述已修补的维护版本。现有沙箱必须允许写入检出目录与共享 Git 元数据。
- **在工作树内提交**——仓库的 Git 目录位于链接工作树之外，因此在 `workspace-write` 下，在其中工作的 Session 只有在授权覆盖该目录时才能运行 `git add` 和 `git commit`，或从中再创建工作树。本服务挂载的[链接工作树授权](../sandbox-policy-git/README.zh.md)在 macOS 和 Linux 上注册该目录。在 Windows 上它不注册任何目录，那里的进程也忽略通过 `additionalWritableRoots` 或 `registerWritableRoot` 做出的授权。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

沙箱内的 Node 子进程提供[文件系统服务](../../fs/fs/src/index.ts)未公开的独占目录创建能力，并确定父目录是否由本服务创建。文件系统契约允许 [fs-local](../../fs/fs-local/src/index.ts) 等普通提供方在写入时忽略 `sandboxPolicy`；`createIfAbsent` 保护文件，但既不执行权限约束，也不确定目录由谁创建。将目录分配和忽略文件创建放在与 Git 相同的进程沙箱内，可保留对已有检出路径的拒绝行为，并落实创建 `.gitignore` 的条件。

</details>
