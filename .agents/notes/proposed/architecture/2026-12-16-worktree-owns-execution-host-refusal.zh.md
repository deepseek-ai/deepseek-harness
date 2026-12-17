# Agent Note: worktree 插件拒绝为 checkout 中的 Session 选择执行主机

Status: proposed

[English](2026-12-16-worktree-owns-execution-host-refusal.md) | 中文

## 问题

[worktree 插件](../../../../packages/experimental/worktree/README.zh.md)创建或进入的 checkout 是本地目录，因此在其中工作的 Session 的工具调用应当在本机上运行。[exec-host-policy](../../../../packages/experimental/exec-host-policy/README.zh.md) 代之以执行一条更宽的规则：一旦 Session 的日志记录了 checkout，它就拒绝对该 Session 所选主机的每一次更改。这条规则的所有者不合适：

- **它按名称匹配另一个插件的记录。** 它的投影把记录类型与字面量 `plugin:worktree/created` 和 `plugin:worktree/entered` 比较，这样该包在运行时就不依赖 worktree 插件。记录被重命名时只有它的测试会失败，也没有任何地方会发现 worktree 插件新增的记录类型。
- **它无法判断 Session 是否仍在 checkout 中。** 离开 checkout 不写入任何记录，因此 exec-host-policy 只知道存在一条记录，并在该 Session 此后的全部时间里拒绝。已经回到源 checkout 的 Session 仍然无法选择主机。
- **它只作用于三个写入方中的两个。** `workspace-root/change` 指明 Session 的工具调用所在的执行主机。`change_host` 和 `ctx.execHostPolicy.setCurrentHost()` 通过 exec-host-policy 写入该事件，并且会拒绝。`ctx.workingDirectory.set(agent, path, signal, host)` 按原样记录主机，因此使用它的 Host 操作不会被拒绝。
- **各写入方没有共同的顺序。** exec-host-policy 同步追加该事件，而 `set` 在一个排队的异步操作结束时提交。移动目录或指明主机的 `set`，如果在 exec-host-policy 选择主机时尚未完成，就会在提交时替换该选择。

## 提案

由拥有 checkout 的插件拒绝这一选择，拒绝发生在每次选择都要经过的那一个操作中。

- **一个写入方。** [工作目录服务](../../../../packages/session/working-directory/README.zh.md)记录每一个 `workspace-root/change`。新增的 `ctx.workingDirectory.setHost(agent, host)` 选择主机并保持目录不变：它与 `set` 和 `ensure` 在同一个按 Session 划分的队列中运行，经过 `working-directory/access`，不读取任何文件，也不排入通知。`change_host` 和 `setCurrentHost` 调用它，不再追加该事件，因此 `setCurrentHost` 接收 Session 的 Agent 并返回 promise。
- **访问请求指明主机（已交付）。** `working-directory/access` 的请求已经携带 `host`：它是这次访问将选择的执行主机，选择本机时为 `null`，这次访问不指明主机时为 undefined。尚未完成的是 worktree 插件中读取 `request.host` 的监听器。
- **由 worktree 插件拒绝。** Session 将要工作的目录位于其日志记录为已创建或已进入的 worktree 之内时，worktree 插件的 `working-directory/access` 监听器拒绝选择执行主机的请求。与该事件的每个监听器一样，拒绝会使记录的目录和选择保持不变。已离开其 worktree 的 Session 可以再次选择主机。
- **exec-host-policy 去掉这条规则。** 删除 `WorktreeSessionError`、其投影的 `worktreeUsed` 状态以及这两个记录名称。
- **这项拒绝的读取方随之修改。** `change_host` 把 worktree 插件的错误报告给模型，执行主机 bundle 的新建会话选项把该错误映射为它的 `sessionLocked` 拒绝。二者都告诉读者离开 worktree，而当前的消息告诉读者开启新的 Session。

工具调用在执行主机上运行期间创建或进入 worktree，会被 worktree 插件以 `WORKTREE_HOST_UNSUPPORTED` 拒绝，拒绝发生在请求校验、任何 Git 命令和任何目录分配之前，因为 checkout 是本机上的目录。这项拒绝放在 worktree 插件中，因为拥有 checkout 的插件决定它的目录需要什么。Session 可以使用的机器列表不变，该列表由 [Session 允许使用的执行主机](../../implemented/architecture/2026-12-10-session-allowed-execution-hosts.zh.md)记录。

## 考虑过的替代方案

**在文档中说明这个不经检查的写入方，并把规则留在 exec-host-policy 中。** 这是当前状态。记录名称仍按字面量匹配，Session 离开 checkout 之后拒绝仍然持续，而且该事件的每个新写入方都必须重复这项检查。

**在 `ctx.workingDirectory.set()` 内部检查。** 工作目录服务是正式包，不依赖这两个实验插件中的任何一个。把关于 checkout 的规则放在那里，还会让记录目录的服务对某一个插件的目录做决定。

**把 worktree 插件的状态交给 exec-host-policy。** exec-host-policy 会读取 `worktree` 投影，而不再匹配名称。这样它就会依赖 worktree 插件，而此后每个目录是本地目录的插件都会再增加一个这样的依赖。

**用 `set(agent, current, signal, host)` 选择主机。** `set` 已经可以记录不带移动的选择。它会先解析并读取目录，因此本地目录缺失期间选择会失败，而且以非规范写法记录的目录会被再次记录，并附带一条目录通知。

**在 Session 此后的全部时间里拒绝。** 这种做法不需要比较目录。worktree 插件知道哪些目录是它的 checkout，而位于这些目录之外的 Session 没有任何内容要求使用本机。

## 验收标准

- Session 的目录位于其日志记录的 worktree 之内期间，`change_host`、`setCurrentHost`、`setHost` 以及指明执行主机的 `set` 都以 worktree 错误失败，并且不记录任何内容。
- 同一个 Session 在离开该 worktree 之后可以选择执行主机。
- `change_host` 和新建会话选项用 worktree 插件的错误报告这项拒绝，该错误告诉读者离开 worktree。
- exec-host-policy 的源码和测试不引用任何 worktree 记录。
- 工作目录服务是 `workspace-root/change` 唯一的写入方，同时发出的一次 `set` 和一次选择按调用顺序提交。

## 风险

- `setCurrentHost` 的签名发生变化，每个调用它的 Host 插件都要随之修改。exec-host-policy 的 README 和[其改名的升级指南](../../../../docs/upgrade-guide/v0.3.0-rc.3/exec-host-policy-rename/guide.zh.md)把该操作描述为同步操作，也要随之修改。
- 拒绝在选择提交时抛出，因此被拒绝的 `change_host` 已经在主机上检查过目录。
- 没有 worktree 插件时，没有任何一方拒绝。读取含有 worktree 记录的日志但不加载该插件的组合，会为这份日志选择主机。
