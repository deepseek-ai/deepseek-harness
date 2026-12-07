# Agent Note: Workspace 注册表启动的文件系统工作

Status: implemented

[English](2026-12-01-workspace-startup-io.md) | 中文

## 问题

`dsh web` 只有在 `ctx.workspaceRegistry` 启动后才能提供 Session 列表，因为 Session 和 Workspace 控制器都注入它。注册表启动时通过 `sessionPersistence.list()` 列出每个已存 Session 的 header，并规范化每个 header 的 cwd。一份在约 730 个项目目录中保存 5,300 个 Session 的本地 DSH home 暴露了两处重复开销。在新建的 JSONL 后端上，根目录编码检查和首次列表各自读取一遍根目录、每个项目目录和每个 Session 目录。随后注册表对每个 header 依次等待 `realpath` 和 `stat`，而 Session 数量约为其目录数量的七倍。

## 决定

### 首次列表只遍历一次

根目录编码检查就是列表自身的 generation 选择。为一个 Session 目录选择 generation 时，已经会拒绝另一种编码的产物，并指出该编码中最高的 generation，因此对每个目录的选择都通过即检查通过。启动检查的那次列表直接返回检查的选择结果。如果列表发现检查已由其他操作启动，它会等待检查完成后再遍历一次，因为在列表的待定 Session 快照之前开始的遍历，可能漏掉在这期间实体化的 Session。检查结果在后端生命周期内缓存，失败顺序遵循 `mapSessionDirectories` 先项目后目录的顺序。

### 历史归组中每个不同 cwd 只解析一次

一次性的历史归组通过注册表持有的限流器，以 `indexConcurrency` 个并发调用（默认 4，即 libuv 线程池的默认大小）对每个不同的 cwd 解析一次（先 `realpath`，再对结果 `stat`），再按得到的目录把已存储的 Session 分组。除此之外没有任何一轮解析 cwd：注册表[按 id 记账 Session](../architecture/2026-12-07-session-environment-profiles.zh.md) 之后，已初始化注册表的启动、每次 `sessionKnown` 重新索引和每次 `readSessionHeader` 重新索引都只按 Session id 记录 header，所以无论 Session 的目录发生什么，它都留在 `sessionIds` 中。

### 门禁

[workspace-startup.bench.ts](../../../../benchmarks/session-corpus/workspace-startup.bench.ts) 在 760 个项目目录上写入 5,300 个只有 header 的 Zstandard Session，各目录的 Session 数按 1/rank 权重分配且至少为一个；随后通过一次注册表启动完成分组，再删除其中 30 个目录。各用一个新的已构建 worker 进程计时冷 `sessionPersistence.list()` 和在已初始化注册表上的注册表启动。worker 通过 `module.syncBuiltinESMExports()` 在 `node:fs/promises` 处统计持久化根目录下的 `readdir` 调用和项目目录下的 `realpath` 调用，这会作用于已构建包的实时绑定，无需生产代码钩子。门禁要求每个目录至多读取一次（6,061 次）；对完成分组的那次启动，要求每个 cwd 至多一次 `realpath`（760 次），并且同时进行的多于一个；对已初始化注册表上的启动，要求不对任何项目目录调用 `realpath`。计时和峰值 RSS 只记录，不设预算。

## 考虑过的替代方案

**墙钟预算。** 不采用：此通道的预算按托管 CI 的中位数校准，而在空闲 runner 上节省的时间处于整次启动的波动范围内；调用次数是确定的，并且在未修复的代码上失败。

**跨轮次保留的缓存。** 在每一轮索引都解析 cwd 的时候不采用：cwd 可能在启动后被创建、删除或重新指向，正确的失效需要文件系统监视。持久化检查同样不保留其目录列表，只保留通过或失败的结果。

**按顺序解析不同的 cwd。** 不采用：在测量机器上、负载均值高于 40 时，按顺序解析 760 个不同 cwd 的中位数为 255 ms，四个并发调用为 83 ms，而对 5,300 个 header 逐个顺序解析为 3.2 s。

**复用由其他操作启动的检查。** 不采用：该遍历可能早于列表的待定 Session 快照，从而重新打开 `list()` 所关闭的创建到列表可见性缺口。

**去掉 Session 列表用例中的桩。** 不采用：该语料的 cwd 位于不存在的 `/bench` 下，每次解析都在 `stat` 之前失败，而且该文件已经运行在五分钟上限附近。

## 后果

在 Apple M5 Pro 和 Node 26.5 上、负载均值为 17 到 40 的共享机器中，对门禁语料交替运行的五轮新进程测量显示：冷 `sessionPersistence.list()` 的中位数从 1,488 ms 降到 1,051 ms，注册表启动从 1,549 ms 降到 1,018 ms，启动进程 CPU 时间的中位数从 2,367 ms 降到 1,700 ms，峰值 RSS 的中位数在修复前后分别为 242.9 MB 和 242.4 MB。按整个进程统计，目录读取从 12,122 次降到 6,061 次，`realpath` 调用从 5,300 次降到 760 次，`stat` 调用从 10,570 次降到 6,030 次。端到端测量在一个合成 DSH home 上进行，其中 760 个 cwd 下有 5,300 个单轮 Session，30 个 cwd 已不存在；`dsh web` 从进程启动到浏览器首次收到返回全部 Session 的 `session.list` 响应，在 25 组交替样本中，中位数从 9,117 ms 降到 7,287 ms，修复后的构建在 17 组中更快，配对差值中位数为 1,978 ms。样本范围为 4.2 s 到 26.3 s，因此阶段计时和调用次数是更有力的证据。

这些测量早于按 Session id 归属：它们比较的是每次启动时按 header 解析与按 cwd 解析，而已初始化的注册表现在完全不解析 cwd，门禁检查这一点，没有新的计时。注册表新增一个配置字段 `indexConcurrency`。排除项：文件系统缓存是热的，因此“冷”指新进程；Session 只有 header；不索引活动 Session；门禁约束调用次数和并发，不约束耗时。
