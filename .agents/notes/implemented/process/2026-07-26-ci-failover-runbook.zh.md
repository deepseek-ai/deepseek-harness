# Agent Note: CI 故障切换手册 — 托管池 → 自有池

Status: implemented

[English](2026-07-26-ci-failover-runbook.md) | 中文

## 问题

[CI](../../../../.github/workflows/ci.yml) 中必需的 Linux 工作作业（`node 24 / static`、`node 24 / coverage` 的各个分片、`node 24 / coverage report`、`node 24 / build`、`node 24 / typecheck (other TypeScript major)`、`node 24 / snapshots and artifacts`、`node 24 / web snapshots 1/2` 与 `2/2`）运行在托管的企业级池上；聚合它们的必需判定作业（`all checks passed`）运行在标准 `ubuntu-latest` 上；[原生 Windows 作业](../../../../.github/workflows/ci-windows.yml)（位于 [CI Windows](../../../../.github/workflows/ci-windows.yml)）运行在托管的 Windows 大型运行器上（发布器、构建、覆盖率分片和原生测试使用 16 核，覆盖率报表使用 8 核）。当企业池发生故障——作业无限排队或企业标签消失——所有开启的拉取请求都无法合并，而"合并一个修复"这一常规恢复手段本身正被那些无法运行的必需检查死锁。**适用范围：两个独立开关，每个平台一个。**`DSH_CI_FAILOVER_LINUX` 恢复企业级 Linux 池故障（必需的 Linux 工作作业加 `all checks passed`、`windows checks passed` 与 `python checks passed` 判定作业）；`DSH_CI_FAILOVER_WINDOWS` 恢复托管 Windows 池故障（原生 Windows 作业）。Linux 池故障无需重定向 Windows 作业，反之亦然。[Node 兼容性作业](../../../../.github/workflows/ci.yml)也通过隔离设置跟随 Linux 开关；判定作业的 `node-24-bench`、`python-sdk` 和 `python-runtime` 依赖仍留在标准托管运行器上，CI Python 的 `python-runtime` 也是如此；若更大范围的 GitHub 托管容量故障连标准池一并击倒，这些依赖仍会阻塞要求它们的判定。因此故障需要一个任何具备仓库写权限的响应者都能在不合并任何代码的情况下触发的开关。

## 决策

主要 Linux 作业（`node-24`、`node-24-coverage` 分片矩阵及合并它们的 `node-24-coverage-report`、`node-24-build`、在它之后开始的 `node-24-typecheck-cross-check`、恢复 `node-24-build` 产物的 `node-24-consumers`，以及 `node-24-web-snapshot` 分片矩阵的两个条目）、两个 `node-compat` 矩阵条目，以及 `all-checks-passed`、`windows-checks-passed`、`python-checks-passed` 三个判定作业通过 `DSH_CI_FAILOVER_LINUX` 解析；原生 Windows 作业通过 `DSH_CI_FAILOVER_WINDOWS` 解析。一个平台的开关不会重定向另一个平台。仓库写者将变量设为 `selfhosted` 时，适用的可信作业选择 `vm-backup` 或 `dsh-win-ci`；`blacksmith` 取值按 [Blacksmith 运行器选择规则](../../../../.github/workflows/ci.yml) 路由参与切换的作业；未设置或任何其它值保留工作流定义的托管回退。Node 兼容性作业接受 master 推送或来自同仓库、非 fork 且作者不是 Dependabot 的 PR，使用隔离运行时设置，并在未设置与非特殊值下保留 `ubuntu-latest` 回退；blacksmith 分支不带上述任何条件。在 `selfhosted` 取值下，Linux 故障切换会限制快照并发，并跳过托管软件包缓存恢复。三个判定作业跟随 Linux 开关，避免继续在不可用的托管池排队。每个开关都是写者可管理的仓库状态而非一次合并，因此在检查失败时仍然有效。

设置 `DSH_CI_FAILOVER_LINUX=blacksmith` 时，[Linux 覆盖率检查](../../../../.github/workflows/ci.yml) 使用三个 8 vCPU 运行器。默认托管池保留两个 16 核运行器，`vm-backup` 保留两个分片。Linux 报表只下载与生成产物时的分片数匹配的产物。在两个分片与三个分片之间切换时，选择 **Re-run all jobs** 以生成一套完整的产物。分片数不变时，重跑失败的分片只会替换该分片的产物。

设置 `DSH_CI_FAILOVER_WINDOWS=blacksmith` 时，两个 [Windows 覆盖率分片](../../../../.github/workflows/ci-windows.yml) 各使用 8 个 vCPU。默认托管的 Windows 分片使用 16 核。

[CI standby](../../../../.github/workflows/ci-standby.yml) 每天在 UTC 07:00 和 19:00 对 master 运行演练，独立于 [CI master](../../../../.github/workflows/ci-master.yml)。演练只运行 `check:ci:linux-primary` 和 `check:ci:windows-complete` 两个未分片的聚合检查，不覆盖拉取请求的全部检查。每个池各用一个作业串行执行门禁，覆盖率检查内部并行运行四个分区。新演练不会中断正在执行的演练。切换前请核实最近一次已完成演练的提交、时间和结果。

### 发布演练共用 Linux 开关

对于符合条件的同仓库 PR 和 master 推送，`DSH_CI_FAILOVER_LINUX=selfhosted` 还会将不带凭据的依赖布局检查和 dsh/vendor 两个打包作业分配给 `vm-backup`。这些演练有意共用 Linux 开关：为了节省发布所用的托管运行器分钟数而保持开关开启时，符合条件的 Linux CI 作业也会继续使用自托管池。清除变量后，两类作业的后续运行都回到各自的托管池。手动演练和发布始终使用托管运行器。

### 自有池是什么

`vm-backup`：一台共享虚拟机，运行多个常驻 systemd 管理的运行器实例。注册实例共享 CPU、内存和磁盘；实例数量不代表独立机器数量。其镜像必须预装 Playwright Chromium 和 WebKit 所需的 Linux 系统软件包；CI 会下载锁文件选定的浏览器，但绝不在这台持久化共享主机上运行 `apt`。切换前先看 `serial / linux (self-hosted standby)` 最近一次运行：其聚合流程包含浏览器回放，因此绿色热备同时验证常规容量和这项浏览器先决条件。

#### Windows 池

`dsh-win-ci`：公司内部 Windows CI 服务器（一台 96 核 / 580 GB 机器）上 32 个常驻运行器实例（计划任务 `GH-Runner-01`…`GH-Runner-32`）。标签：`[self-hosted, dsh-win-ci, windows]`。镜像必须预装 Node 24、pnpm、Git（Git Bash 在 `PATH` 上，即 `C:\Program Files\Git\bin`——`bash` 工具按名称 spawn `bash`）、PowerShell 7，并为符号链接支持启用开发人员模式。通用 Windows 通道的工作区与 pnpm store 必须都位于 ReFS 卷（`F:`）上：这些安装步骤在 ReFS 上传递 `--package-import-method=clone`，这需要该卷布局以及系统 corepack pnpm 携带的 `@reflink/reflink` 原生模块（见 [Windows ReFS store note](../../archived/process/2026-08-30-windows-refs-store-block-clone-install.md)）；没有此布局的重建运行器会在 Windows 构建门禁阶段以 TS6231 失败。切换前先看 `serial / windows (self-hosted standby)` 最近一次运行：绿色热备验证该池能端到端执行 `check:ci:windows-complete`。

### 切换步骤（任何具备写权限的协作者，约 1 分钟，无需合并）

两个开关相互独立：只切换发生故障的那个平台。

1. 仓库 **Settings → Secrets and variables → Actions → Variables → New repository variable**：名称 `DSH_CI_FAILOVER_LINUX`（Linux 池故障）或 `DSH_CI_FAILOVER_WINDOWS`（Windows 池故障），值 `selfhosted`。
2. 重新触发必需作业，让它们选择新的运行器池。已经在托管池**排队**的作业不能原地切换运行器池。取消卡住的运行，再重新运行全部作业。推送新提交可以替换拉取请求的旧运行，但推送到 master 不会清除先前排队的运行。只有作业已经失败时，才使用「Re-run failed jobs」。
3. 切换到此完成。在 `selfhosted` 的 Linux 故障切换取值下，工作流还会把 `DSH_SNAPSHOT_MAX_CONCURRENCY` 降为 12，以限制共享虚拟机上的争抢，并跳过托管路径的 pnpm 缓存恢复，因为虚拟机的持久 store 会直接提供热安装。自托管 Linux 覆盖率分两条分片车道，每条 4 个单 worker 插桩分区，第一片另用 2 个 worker 运行豁免套件；独占的托管运行器根据可用 CPU 计算默认 worker 数。Windows 开关选择原生 Windows 运行器池；Windows 覆盖率同样在两个独立运行器上运行两个文件分片并保留显式 worker 限制，再由覆盖率报表合并其 blob。

**Dependabot 例外。**两个开关的 `selfhosted` 腿都刻意排除 `dependabot[bot]`：自托管故障切换期间，Dependabot 拉取请求继续在托管池排队，而不是把依赖项提供的代码放到持久化虚拟机上执行。故障期间 Dependabot PR 持续排队是预期行为而非切换失败；托管池恢复后它会自行完成。`blacksmith` 取值下的分支不带此类排除，因为 Blacksmith 运行器是临时的（见 [Blacksmith 运行器选择规则](../../../../.github/workflows/ci.yml)）。

**谁能扳动这个变量。**GitHub 的 API 允许任何具有写权限的协作者管理仓库变量，因此每个开关实际是写者级而非严格的管理员级。在本仓库的信任模型下这并不构成升权：runner group 接纳本私有、禁 fork 仓库的全部工作流（这是让 PR 引用的故障切换得以成立的刻意取舍），因此任何写者本就可以通过推送分支工作流触达这台虚拟机。抵御不可信代码的边界是仓库成员资格；变量只是为成员路由工作。

## 切换期间的容量

为匹配的 PR 的[会话升级报告](../../../../.github/workflows/session-upgrades.yml)额外预留一个 Linux 运行器。构建使用与必需作业相同的 Linux 运行器池选择规则，四个并发回放共用该运行器。

启用 `DSH_CI_FAILOVER_LINUX=selfhosted` 时，除定时演练外，还需为每个符合条件的 PR 或 master 推送预留主 CI 和三个发布演练作业的容量。估算时要计入两个 Node 兼容性作业。每个作业一次只运行一个门禁，并将运行时下载到临时目录；Node 24.22.3 作业还要构建工作区。

连续推送到 master 时，各次推送触发的 [dsh](../../../../.github/workflows/release.yml) 和 [vendor](../../../../.github/workflows/release-vendor.yml) 发布演练可以并行构建、打包和安装。后续推送或手动运行不会替换排队中的推送检查，也不会取消正在执行的推送检查。更新 PR 会取消该 PR 的旧运行。延长自托管运行前，检查当前 CPU、内存、磁盘和队列压力。不能仅凭演练成功就推断还有空闲容量。

主机资源允许增加注册实例时，使用组织级注册 token（组织 Settings → Actions → Runners → New runner）。复制现有 runner 目录时**必须排除身份文件**——`rsync -a --exclude '.runner*' --exclude '.credentials*' --exclude '_diag' --exclude '_work' <src>/ <dst>/`（通配同时排除 `.runner_migrated`/`.credentials_migrated`——GitHub 会在迁移过的运行器上写入这些文件，它们同样会触发 already-configured 拒绝）——再跑 `config.sh`（原样拷贝 `.runner`/`.credentials` 会使其以 "already configured" 拒绝），然后**启动监听器**：`sudo ./svc.sh install ubuntu && sudo ./svc.sh start`。仅注册不会上线；启动服务增加的是调度槽位，而非 CPU 或内存。


### 切回

删除 `DSH_CI_FAILOVER_LINUX` 或 `DSH_CI_FAILOVER_WINDOWS` 变量（或改为 `selfhosted` 与 `blacksmith` 之外的任何值），新的运行即解析回各自的托管池。设为 `blacksmith` 会让作业留在 Blacksmith，直到该值改变。若故障期间追加注册过实例，将其移除。

### 信任边界

这些变量是写者可管理的仓库状态；`pull_request` 事件本身既不能设置它们，也不能让不同的值生效，选择器表达式存在于工作流定义中。需要注意：故障切换期间，`pull_request` 运行执行的是 PR merge 引用自带的工作流定义——抵御不可信代码的边界是仓库成员资格（私有、禁 fork、Dependabot 由 `selfhosted` 腿排除；`blacksmith` 腿不带排除），而非该变量。关于 runner group 策略的说明：把 runner group 绑定到 master 引用的工作流与本故障切换机制**不兼容**——包括 Node 兼容性矩阵在内的故障切换作业是从 PR merge 引用求值的 `pull_request` 运行，master 绑定的组会让它们持续排队（2026-07-27 实际故障中亲历；当时将组放宽为本仓库全部工作流才疏通了切换）。更严格的运行器侧策略以牺牲 PR 故障切换为代价；当前采用的形态是仓库范围、全工作流的组访问。

## 曾考虑的替代方案

**通过合并一次工作流改动来切换池。** 否决，因为触发切换的故障状态恰恰是任何 PR 都无法合并的状态：必需检查正是失败的那些。仓库变量是写者可管理的状态，重跑即生效，无需合并。

**让自托管池长期处于必需路径中。** 否决，因为这是拿托管池的可用性去换自有虚拟机的可用性，只是搬移了单点故障而非增加回退。未设置变量时默认保留托管目标，开关提供由运维人员选择、可逆的自托管路径；按平台拆分意味着一个平台的故障不会重定向另一个平台。

## 后果

从托管池故障中恢复只需切换受影响平台的变量（任何写者可设）加一次重跑，关键路径上没有合并。代价是每个平台都要维护第二套运行器拓扑：演练只验证各自的聚合检查；而 `ci.yml` 中的快照并发与缓存恢复分支带有一条 `selfhosted` 支路（仅 Linux），必须与托管支路保持同步。按平台拆分开关多了一个需要管理的变量，但把每个开关的影响范围限定在单个平台的作业上。
