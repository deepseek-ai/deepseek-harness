# Agent Note: worktree 插件拒绝为 checkout 中的 Session 选择执行主机

Status: implemented

[English](2026-12-16-worktree-owns-execution-host-refusal.md) | 中文

## 问题

[worktree 插件](../../../../packages/experimental/worktree/README.zh.md)创建或进入的 checkout 是本地目录，因此在其中工作的 Session 的工具调用应当在本机上运行。由 [exec-host-policy](../../../../packages/experimental/exec-host-policy/README.zh.md) 中的一条规则在 Session 的日志记录了 checkout 之后拒绝对该 Session 所选主机的每一次更改，比这一要求更宽，而且这条规则的所有者不合适：

- **它按名称匹配另一个插件的记录。** 它的投影把记录类型与字面量 `plugin:worktree/created` 和 `plugin:worktree/entered` 比较，这样该包在运行时就不依赖 worktree 插件。记录被重命名时只有它的测试会失败，也没有任何地方会发现 worktree 插件新增的记录类型。
- **它无法判断 Session 是否仍在 checkout 中。** 离开 checkout 不写入任何记录，因此 exec-host-policy 只知道存在一条记录，并在该 Session 此后的全部时间里拒绝。已经回到源 checkout 的 Session 仍然无法选择主机。
- **它只作用于三个写入方中的两个。** `workspace-root/change` 指明 Session 的工具调用所在的执行主机。`change_host` 和 `ctx.execHostPolicy.setCurrentHost()` 通过 exec-host-policy 写入该事件，并且会拒绝。`ctx.workingDirectory.set(agent, path, signal, host)` 按原样记录主机，因此使用它的 Host 操作不会被拒绝。
- **各写入方没有共同的顺序。** 同步追加该事件的插件，与在一个排队的异步操作结束时提交的 `set`，二者之间没有顺序：移动目录或指明主机的 `set`，如果在该插件选择主机时尚未完成，就会在提交时替换该选择。

## 决策

由拥有 checkout 的插件拒绝这一选择，拒绝发生在每次选择都要经过的那一个操作中。

- **一个写入方。** [工作目录服务](../../../../packages/session/working-directory/README.zh.md)记录每一个 `workspace-root/change`。`ctx.workingDirectory.setHost(agent, host)` 选择主机并保持目录不变：它与 `set` 和 `ensure` 在同一个按 Session 划分的队列中运行，经过 `working-directory/access`，不读取任何文件，也不排入通知。`change_host` 和 `ctx.execHostPolicy.setCurrentHost()` 调用它，自身不追加任何内容，因此 `setCurrentHost(agent, host)` 接收 Session 的 Agent 并返回 promise。
- **访问请求指明主机。** `working-directory/access` 的请求携带 `host`：它是这次访问将选择的执行主机，选择本机时为 `null`，这次访问不指明主机时没有这个字段。选择就是带 `host` 而不带路径的请求。
- **由 worktree 插件拒绝。** Session 将要工作的目录位于其日志记录为已创建或已进入的 worktree 之内时，worktree 插件的 `working-directory/access` 监听器以 `WorktreeError` `WORKTREE_HOST_UNSUPPORTED` 拒绝选择执行主机的请求。对选择而言，这个目录是当前目录；对移动而言，是所请求的目录。与该事件的每个监听器一样，拒绝会使记录的目录和选择保持不变。已离开其 worktree 的 Session 可以再次选择主机。
- **exec-host-policy 不含任何关于 worktree 的规则。** 它的投影折叠允许的主机和每个执行主机上次的目录。它不读取任何 worktree 记录，也不为这类记录定义任何错误。
- **模型读到 worktree 插件的错误。** `change_host` 报告这个错误。错误消息给出主机和 worktree 的目录，并告诉模型先离开 worktree。

工具调用在执行主机上运行期间创建或进入 worktree，会被 worktree 插件以同一个错误码拒绝，拒绝发生在请求校验、任何 Git 命令和任何目录分配之前，因为 checkout 是本机上的目录。这两项拒绝都放在 worktree 插件中，因为拥有 checkout 的插件决定它的目录需要什么；二者合在一起，使 Session 的 worktree 和它的工具调用保持在同一台机器上。Session 可以使用的机器列表是另一项决策，由 [Session 允许使用的执行主机](2026-12-10-session-allowed-execution-hosts.zh.md)记录。

## 考虑过的替代方案

**在文档中说明这个不经检查的写入方，并把规则留在 exec-host-policy 中。** 记录名称仍按字面量匹配，Session 离开 checkout 之后拒绝仍然持续，而且该事件的每个新写入方都必须重复这项检查。

**在 `ctx.workingDirectory.set()` 内部检查。** 工作目录服务是正式包，不依赖这两个实验插件中的任何一个。把关于 checkout 的规则放在那里，还会让记录目录的服务对某一个插件的目录做决定。

**把 worktree 插件的状态交给 exec-host-policy。** exec-host-policy 会读取 `worktree` 投影，而不再匹配名称。这样它就会依赖 worktree 插件，而此后每个目录是本地目录的插件都会再增加一个这样的依赖。

**用 `set(agent, current, signal, host)` 选择主机。** `set` 已经可以记录不带移动的选择。它会先解析并读取目录，因此本地目录缺失期间选择会失败。

**在 Session 此后的全部时间里拒绝。** 这种做法不需要比较目录。worktree 插件知道哪些目录是它的 checkout，而位于这些目录之外的 Session 没有任何内容要求使用本机。

## 影响

Session 的目录位于其日志记录的 worktree 之内期间，通过 `change_host`、`setCurrentHost` 或 `setHost` 选择执行主机会以 `WORKTREE_HOST_UNSUPPORTED` 失败，并且不记录任何内容；同一个 Session 在离开该 worktree 之后可以选择执行主机。无论 Session 当前位于哪个目录，指明执行主机且指向已记录 worktree 内某个目录的 `set` 都以同样的方式失败。[worktree 的测试](../../../../packages/experimental/worktree/tests/worktree.spec.ts)使用真实的工作目录服务，固定 `setHost` 和 `set` 在创建之后、进入之后以及继承了该记录的 fork 中的行为，以及路径经由符号链接或 `..` 路径段到达 worktree 时的行为，同时固定错误的文本，以及插件卸载时这项拒绝被撤销。[exec-host-policy 的测试](../../../../packages/experimental/exec-host-policy/tests/plugin.spec.ts)组合了 worktree 插件，固定 `change_host` 报告给模型和 `run_code` 程序的错误，以及 `setCurrentHost` 拒绝时带的错误。录制场景 [`worktree-change-host`](../../../../snapshots/session/worktree-change-host/session.v4.jsonl) 回放模型读到的拒绝，以及 Session 离开 worktree 之后的选择。

exec-host-policy 的源码和测试不引用任何 worktree 记录，它的源码也不 import worktree 插件。它的测试还固定了这一点：`setCurrentHost` 和 `change_host` 以任意 `working-directory/access` 监听器抛出的错误失败，并且不记录任何内容。`execHostPolicy` 投影的状态版本为 3，因此早期版本存储的行会重新从日志折叠。

工作目录服务是 `workspace-root/change` 唯一的写入方，同时发出的一次 `set` 和一次选择按调用顺序提交；[工作目录的测试](../../../../packages/session/working-directory/tests/working-directory.spec.ts)固定了这一顺序。一次选择就是一次访问：每个 `working-directory/access` 监听器都会为它运行，调用方不得在同一个 Session 的监听器中发起选择，因为在那里，这次调用会等待它自身所处的那次访问。

`setCurrentHost(agent, host)` 接收 Session 的 Agent 并返回 promise，因此调用它的 Host 插件要持有该 Agent 并 await 这次调用。[该包改名的升级指南](../../../../docs/upgrade-guide/v0.3.0-rc.3/exec-host-policy-rename/guide.zh.md)记录了这一签名。

拒绝在本应记录该选择的那次访问中抛出，因此被拒绝的 `change_host` 已经在主机上检查过目录。

没有 worktree 插件时，没有任何一方拒绝：读取含有 worktree 记录的日志但不加载该插件的组合，会为这份日志选择主机。有该插件时，目录位于其日志未记录的 worktree 中的 Session 可以选择执行主机。在 `parameter` 和 `prefix` 风格下，调用指定自己的主机而不记录选择，因此没有任何访问携带这台主机。
