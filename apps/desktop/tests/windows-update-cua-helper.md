# Windows Desktop 自动更新时的 CUA helper 验证

从同一份已安装的 A 快照更新到 B，比较 helper 未启动与正在执行 CUA 操作两种情况。每组回答三个问题：安装器是否成功，自动重启后的 Desktop 和磁盘 helper 是否属于 B，第一次 CUA 请求由哪一个 helper 进程执行。

| A → B 场景 | 实验状态 | 安装器退出 | 重启后的 Desktop / 磁盘 helper | 首次 CUA 的服务路径 / SHA-256 |
| --- | --- | --- | --- | --- |
| helper 未启动（A 关闭 CUA，B 重启后启用） | 未运行 | — | — | — |
| CUA 已启用，未主动调用（A 自动启动了 helper） | 未运行 | — | — | — |
| 正在执行 CUA 操作 | 未运行 | — | — | — |

A 的 helper 必须由 Host 进程持有共享服务的 Job 句柄，这样 A 的 Host 一退出，内核就结束 A 的共享服务。A 的 helper 不含这一逻辑时，共享服务在 Host 退出后继续空闲存活，默认 600000 ms，其间安装器无法备份目录；这种 A 只用于[失败对照](#old-helper-control)。安装器不检查也不结束 helper。

## 已从源码核对的行为

| 环节 | 实现与取证点 |
| --- | --- |
| 左下角账户行 | 更新按钮经 `updates.open()`、`updatesOpen` IPC 进入主进程的 `openUpdatePrompt()`。选择可用版本开始下载，准备就绪后另行确认重启。分别记录两次点击。[按钮](../../../packages/client/ui-settings-general/src/client/DesktopUpdateIndicator.tsx) · [更新入口](../../../packages/client/ui-settings-general/src/client/desktop-update-source.ts) · [preload](../src/preload-app.ts) · [主进程](../src/main.ts) |
| 安装交接 | 确认前 Host 检查活动任务，确认后锁定并复查。安装要求 Host 在 10 秒优雅关闭期限内退出、退出码为 0，并已发送 `shutdown-complete`。准备完成后调用 `quitAndInstall(true, true)` 请求静默安装并重启。[Host 退出](../src/host-process.ts) · [更新协调器](../src/update-coordinator.ts) |
| 文件替换 | NSIS 按完整路径检查 Desktop 主程序，同路径更新先把 B 解到同卷的 `<安装目录>.new-*`，再将现有目录移到 `.old-*` 并将 B 提升到正式路径。目录操作对 Windows 错误 5、32、33 有限重试，提升失败会尝试恢复旧目录。安装器不检查也不结束 helper 进程。[安装器](../scripts/installer.nsh) · [目录替换与恢复](../scripts/installer-directories.nsh) |
| helper 的身份 | 内置 x64 helper 在下方 PowerShell 的 `$relativeHelper` 路径。Host 对实际 exe 计算 SHA-256，以该摘要作为 `--runtime-key` 启动 `--serve` 连接器，在原生 Windows 下同时用 `--host-pid` 传入 Host 自身的 PID。连接器打开或创建以用户、会话和摘要区分的命名 kill-on-close Job，把一个句柄复制到 Host 进程，再复用或通过显式 breakaway 在连接器子进程 Job 之外启动 `--shared-server`；服务启动时加入同一命名 Job，由它执行 CUA 请求。管道按用户、Windows 会话和摘要区分，连接器会核对服务端 PID 和映像文件摘要。[打包路径](../scripts/verify-windows-cua-helper.ts) · [ASAR 拆包](../scripts/windows-asar-unpack.mjs) · [路径解析](../../../packages/computer-use/cua-windows/src/native-build.ts) · [服务身份](../../../packages/computer-use/cua-windows/native/entry/SharedRuntime.cs) |
| helper 的退出 | provider 释放 Agent 连接、关闭连接器 stdin，必要时终止并等待其进程范围退出。共享服务不属于 Host 的执行 Job，而属于上述命名 Job。Host 进程持有的句柄在它退出或被终止时由内核关闭；最后一个句柄关闭时，内核结束服务并释放其 exe 文件流，包括服务卡在原生清理中的情况。Host 仍在运行时，连接清空的服务按空闲倒计时退出，`connectTimeoutMs` 默认 600000 ms。需分别观察 Host、连接器和服务何时退出。[连接器清理](../../../packages/computer-use/cua-windows/src/native-runtime.ts) · [服务生命周期](../../../packages/computer-use/cua-windows/native/entry/NativeServer.cs) · [Job 生命周期](../../../packages/computer-use/cua-windows/native/entry/SharedJob.cs) · [provider 配置](../../../packages/computer-use/cua-windows/src/index.ts) |

## 准备可还原的 A 安装

1. 使用已解锁、可还原的 Windows x64 或 ARM64 VM、专用账户或获准用于测试的开发机。复用已有 Desktop 的账户时，先退出应用，保存可还原的安装目录、HKCU 安装和协议登记、快捷方式、Electron userData、DSH_HOME 与更新缓存。记录 Windows build、会话 ID、实际路径和更新渠道。测试结束后还原并核对原版本。[已安装升级测试惯例](README.zh.md#verification-installed)
2. 取两个与测试机架构一致、完整且签名有效的 Windows NSIS 包，使用相同应用身份、测试发布者和渠道，且 Desktop 版本 B > A。分别在干净参考安装中记录 Desktop 版本、构建 ID、安装器 SHA-256 和正式 helper 的 SHA-256。将 A 和 B 的 helper 摘要分别记为 HA 和 HB。必须满足 HA ≠ HB。需要构造样本时可在 B 的签名前改变 helper 的程序集版本资源，再按正常流程打包，取最终随包交付的字节计算摘要。[Windows 打包](../packaging/README.zh.md) · [签名要求](../windows-signing/README.zh.md)
3. 准备来宾私有 feed，例如绑定在来宾 `127.0.0.1` 的静态服务器，先提供 A，再切换到 B。按实际渠道提供元数据和真实 B 安装器，核对文件大小、SHA-512 和发布者校验；保留 HTTP 请求日志。若改写测试 A 的 `resources\app-update.yml`，在首次检查前完成并记录变更。两组均走普通更新流程。
4. 在 A 启用内置 Computer Use，保持 `helperPath` 未设置。准备普通权限的测试窗口和一段可识别文字，建立标记 Session 并记录一项设置。完全关闭来宾后保存 A 快照；使用开发机时，退出 A，保存测试数据和缓存，每轮重新安装 A 并还原这份基线。若工作区启动时已出现 helper，记录自然空闲组，并单列在 A 关闭 CUA 的零进程对照。

## 启动采集后再打开 A

每组使用安装目录外的新证据目录。在来宾中启动独立的 Process Monitor 采集，启用进程和文件系统事件，设置磁盘 backing file。先保留完整 PML，事后按 PID、路径和时间筛选。仅采 Desktop 子进程树会漏掉以显式 breakaway 启动的共享服务。记录工具时区，统一以 UTC 对齐事件。

在来宾 PowerShell 中将 `$arch` 设为安装包的目标架构（`x64` 或 `arm64`），将 `$desktopExe` 设为登记的 A 主程序绝对路径，`$caseDir` 设为本组证据目录绝对路径。用同一个 shell 启动 A，使每次主进程启动都有机会写入独立的 [update journal](../src/update-journal.ts)。先核对正式 helper 的起始哈希为 HA。

```powershell
$installRoot = Split-Path -Parent $desktopExe
if ($arch -cnotin 'x64','arm64') { throw 'Expected x64 or arm64' }
$relativeHelper = "resources\app.asar.unpacked\dsh\node_modules\@deepseek-ai\dsh-cua-windows\native\bin\win-$arch\dsh-cua-windows.exe"
$diskHelper = Join-Path $installRoot $relativeHelper
$env:DSH_DESKTOP_UPDATE_JOURNAL_DIR = Join-Path $caseDir 'journal'
Get-FileHash -Algorithm SHA256 -LiteralPath $diskHelper
Start-Process -FilePath $desktopExe
```

在**点击左下角前、最终确认前、B 启动后、首次 CUA 调用期间**分别保存以下快照。进程创建事件另行连续采集。每个 PID 首次出现时即保存其创建时间、路径、命令行 key 和路径对应的文件哈希；路径或哈希读取失败时记录原因。目录提升后同一路径可能已经指向新文件，旧 PID 的映像摘要不能用此时的磁盘哈希回填。

```powershell
$observed = [DateTime]::UtcNow.ToString('o')
$helpers = @(Get-CimInstance Win32_Process -Filter "Name='dsh-cua-windows.exe'" -ErrorAction Stop)
[pscustomobject]@{ UTC = $observed; Count = $helpers.Count }
foreach ($helper in $helpers) {
    $helper | Select-Object ProcessId, ParentProcessId, CreationDate, SessionId, ExecutablePath, CommandLine
    if ($helper.ExecutablePath) {
        Get-FileHash -Algorithm SHA256 -LiteralPath $helper.ExecutablePath
    }
}
```

## 从左下角执行 A → B

| 时点 | 对照组 | CUA 活动组 |
| --- | --- | --- |
| A 工作区就绪 | 确认 A 和 HA。保持 CUA 已启用，直到安装确认前均不调用，也不打开会主动探测 helper 的页面。 | 同样确认 A 和 HA。通过已安装 Desktop 的 CUA 授权并读取测试记事本，先取得标记文字。随后用一个有界的 `cua_run_code` 程序对已选窗口连续执行 `await win.getAccessibilityTree()`，保留工具记录。 |
| 点击左下角 | 向两组提供同一个 B。待左下角出现可用更新，保存两种 helper 角色计数为零的快照，记录点击 UTC。 | 在读取进行时，由测试者点击同一更新项。点击前立即记录 A 的 `--serve` 和 `--shared-server` 两个 PID、各自的路径、key 及哈希。 |
| 确认安装 | 在 ready 状态再次确认零进程并点击“安装并重启”。用连续进程轨迹检查两个快照间是否有短暂启动。 | 在最终确认前再次核对两个角色与工具调用，选择“中断会话并更新”。用 Session 调用时段和对应管道上的读写事件核对两个点击时段均有实际工作。若读取已结束或只在等授权，本轮记“时序未命中”，从 A 快照重做。 |
| 安装交接 | 持续观察至 NSIS 退出、Desktop 自动重启和首次 CUA 完成。 | 另记 A 最后一笔读取何时完成或中断，A 的 Host、连接器和共享服务分别何时退出，共享服务是否在 Host 退出后、目录备份前结束，以及哪一个进程跨过了目录备份、提升或 B 启动。保留原始现场，期间不手工停止 helper 或补跑安装器。 |

收集两版按 PID 区分的 JSONL journal，包括 `download-requested`、目标版本和状态变化、`install-confirmed`、`quit-requested`、`started` 记录的 `version` 字段及 `workspace-ready` 或失败事件。若 B 由 Explorer 启动，在交互测试账户设置用户级 journal 目录并广播环境变更，测后还原。保留 feed 请求、UI 时间和错误详情。用 PML 的 Process Create 和 Process Exit 对齐旧 Desktop、Host、两个 helper、实际启动的 NSIS 及其 worker 的 PID、路径、命令行、时间和 Exit Status。也可在点击前启动独立观察程序，发现来自本轮 updater cache 的目标安装器时立即持有其进程句柄，等待退出并读取 ExitCode。若准备阶段已报错且没有安装器创建事件，记录“未启动”；若漏采，记录“未知”。

收集本轮在 `%LOCALAPPDATA%\<本包 updater cache>\installer-logs\` 生成的 `directory-failure-*.log`、`extract-failure-*.log`，以及 helper 旁的 `dsh-cua-windows.log`（如有）。将失败操作、源路径、目标、系统返回值与恢复结果对应到同一条时间线。要归因于 helper，需把被占用的具体文件或句柄关联到当时存活的 A 服务；只看到安装器退出码 2 或一次 sharing violation 不足以归因。

## 核对重启及第一次实际 CUA 调用

1. 记录自动启动的 Desktop 新 PID、创建时间、正式映像路径、exe ProductVersion、关于面板版本及新 PID 的 journal 版本。检查 `workspace-ready`，打开标记 Session，核对设置。确认后 15 分钟仍未自动重启时，保留最后事件、实际等待时长和存活进程。手动启动的诊断结果单列。
2. 在主动发起首次 CUA 前，对正式 `$diskHelper` 重新运行 `Get-FileHash` 并与 HB 比较。另行枚举本次 `.old-*`、`.new-*` 中的残留副本，记录各自路径、哈希和尚存的 A PID。
3. 从重启后的 Desktop 发起第一次真实 CUA 读取，要求返回记事本的标记文字。从 B 进程启动起保留所有 helper 事件，覆盖提前探测或复用。用本次调用时间和带 runtime key 的命名管道连接、读写事件，找到实际处理该请求的 `--shared-server` PID。记录连接器及服务的完整映像路径、创建时间、启动时 SHA-256 和 key，逐项与正式 B 路径和 HB 核对。若 A、B 服务并存，分别列出；若失败，保留调用错误及最后一次成功关联的步骤。
4. 若 A 服务仍在，观察到它退出，或到最后一个连接释放后超过配置的空闲超时加 60 秒，记录实际时长及路径。若 B 服务已处理首次请求，旧服务和目录残留单列。分别导出两组的 PML、筛选 CSV、journal、截图和 Session 证据后还原 VM。

## 依据证据判定

| 判定 | 证据 |
| --- | --- |
| 更新失败 | Host 准备阶段明确拒绝交接，或安装器报错且 B 未成功安装。记录首个失败步骤、退出结果、正式目录与回滚状态。若 B 已落盘但未自动重启或工作区无法启动，单列“安装已完成，重启或启动失败”。 |
| 部分更新 | 新 Desktop 已确认为 B，但正式 helper 缺失、为 HA 或其他非预期摘要；或磁盘为 HB，首次请求却关联到旧路径或 A 服务。若路径和摘要均为 B、CUA 本身报错，记“B 已替换，CUA 功能失败”。 |
| 完整更新 | 实际安装器退出 0，自动重启到 B 且工作区可用，正式 helper 为 HB，首次真实读取成功并关联到来自 B 路径、哈希和 key 均为 HB 的连接器和服务。另报空闲 A 服务或目录残留。 |
| 证据不足 | HA/HB 无法区分、关键时点无真实 CUA、安装器退出漏采、无法关联服务 PID 或证据互相冲突。保留已确认的分项，其余填未知。 |

只有对照成功且活动组命中两个观测时点，才比较两组差异。

<a id="old-helper-control"></a>
## 失败对照：A 的 helper 不含 Job 生命周期

Windows 11 x64 build 26300 上，在临时安装目录使用生产 NSIS 目录替换代码和两份哈希不同的真实 helper，其中 A 的 helper 不含 Job 生命周期。活动组先用 A 读取测试窗口的标记文字，关闭 Agent 连接与连接器，再确认共享服务仍存活。备份目录连续十次返回 Windows 错误 5，安装器退出码为 2，磁盘保留 A。helper 未启动的对照组备份和提升成功。本实验由测试程序启动连接器。
