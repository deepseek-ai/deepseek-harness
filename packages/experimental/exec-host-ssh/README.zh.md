---
description: "通过严格检查主机密钥的 OpenSSH 连接贡献一个执行主机。"
kind: "package-reference"
---

# @deepseek-ai/dsh-exec-host-ssh

[English](README.md) | 中文

## 概述

在可通过 OpenSSH 访问的机器上运行执行主机函数，或向该机器上传、从该机器下载文件。用户、密钥、代理和跳板主机沿用你的 SSH 配置。提供方会安装缺失的执行守护进程，也会替换缺少所需能力的旧版守护进程。未知主机密钥需要固定指纹或人工确认；密钥变化时连接失败。本包属于实验性能力，需要显式组合。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在本地安装 `ssh` 和 `ssh-keygen`，将本提供方与注册表一起挂载。目标机器需要 SSH 服务端，无需预装 Node：提供方使用目标机器 `PATH` 上已有的兼容 Node 和 `rg`，只安装缺失的部分。Linux 和 macOS 使用 POSIX shell；原生 Windows 通过 OpenSSH 使用 Windows PowerShell。提供方在首次使用时准备守护进程，默认路径为 SSH 用户主目录下的 `~/.cache/dsh/daemon/daemon-1.js`。可将 `daemonPath` 设为目标系统原生格式的绝对路径来覆盖默认值。

```yaml
- name: '@deepseek-ai/dsh-exec-host'
- name: '@deepseek-ai/dsh-exec-host-ssh'
  config:
    handle: ssh-build
    displayName: Build machine
    host: build-box
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `handle` | `ssh-` 后接 `host` | 注册表中不透明且稳定的标识符 |
| `displayName` | `host` | 面向用户的展示名称，允许重复 |
| `host` | 必填 | OpenSSH 目标或别名 |
| `daemonPath` | 远程 `~/.cache/dsh/daemon/daemon-<协议 major>.js` | 可选的绝对目标路径；守护进程缺失或早于所需能力时自动安装 |
| `node` | 未设置 | 指定目标机器上已安装的 Node 可执行文件；未设置时，提供方使用目标机器 `PATH` 上兼容的 Node，若没有则使用受管理的 Node |
| `bootstrap.node.version` | `24.22.3` | 受管理的 Node 的确切版本，也适用于本地提供的可执行文件 |
| `bootstrap.node.sources` | `https://nodejs.org/dist`, `https://npmmirror.com/mirrors/node` | HTTPS 分发源的基础 URL；第一个源提供非默认版本的校验值 |
| `bootstrap.node.file` | 未设置 | 适用于目标机器的可信、已解包的 Node 可执行文件的本地路径；不要与 `node` 同时配置 |
| `bootstrap.node.downloadTimeoutMs` | 12000 | 目标机器与本宿主分别使用此下载时限 |
| `configFile` | OpenSSH 搜索规则 | 通过 `-F` 传给每次 SSH 操作的配置文件 |
| `connectTimeoutMs` | 10000 | 每次 OpenSSH 连接尝试的毫秒时限，作为 OpenSSH 的 `ConnectTimeout` 传入；向上取整到整秒 |
| `hostKeys` | `[]` | 对未知主机接受的已核实 `SHA256:` 指纹 |
| `knownHostsFile` | `$DSH_HOME/state/exec-host-ssh/known_hosts` | 写入显式信任密钥的文件 |
| `ssh`, `sshKeygen` | `ssh`, `ssh-keygen` | 不含选项的可执行文件 argv 前缀 |
| `scp` | `[]` | 不含选项的 `scp` argv 前缀，例如 `['scp']`，此时用 OpenSSH `scp` 复制文件；为空时通过守护进程复制 |
| `killGraceMs` | 2000 | 强制终止 SSH 进程前的宽限时间 |
| `maxOutputBytes` | 64 KiB | 保留的 helper 输出和 SSH stderr |
| `bootstrap.ripgrep.sources` | `['https://registry.npmjs.org']` | npm 注册表的 HTTP(S) 基础 URL，按顺序尝试从各地址下载固定版本的 ripgrep tarball |
| `bootstrap.ripgrep.file` | 未设置 | 已解包的本地 ripgrep 可执行文件路径；文件须匹配目标机器对应的固定构建 |
| `bootstrap.ripgrep.downloadTimeoutMs` | 10000 | 一次 ripgrep tarball 下载允许的总时长 |
| `bootstrap.ripgrep.setupTimeoutMs` | 20000 | 整个 ripgrep 准备过程允许的时长，涵盖每次下载尝试、校验、上传和安装；须小于注册表的 `connectTimeoutMs` |
| `bootstrap.downloadStallTimeoutMs` | 5000 | 探测 Node 分发源或校验文件的时限、目标机器 `PATH` 上的 `rg` 报告版本的时限，以及下载 ripgrep 时连续未收到数据的时限 |

[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-exec-host-ssh)提供完整字段参考。不同注册项可能冲突时，应设置不同的 handle。展示名称不用于选择执行主机。

### 连接进度

打开连接期间，提供方通过[这次打开的进度报告器](../exec-host/README.zh.md#registry-and-execution)报告自己进入了 `connect`、`platform`、`node`、`daemon` 和 `ripgrep` 阶段，并报告诊断日志行。注册表补充 `start` 阶段。日志会写明解析后的 SSH 目标、平台与版本、所使用的目标机器 `PATH` 上的 Node 和 `rg`、缓存命中或下载与上传路径、安装的路径以及失败原因；日志不包含凭据。取消打开连接的调用后，一旦没有其他调用等待同一次打开，正在运行的 SSH 命令即被中止。非致命的 ripgrep 失败会记录一条警告，而连接仍然成功；同一提供方之后的打开会记录它跳过 ripgrep 准备，并省略该阶段。

每次 SSH 连接尝试，包括对未知主机的主机密钥获取和 SCP 复制，都受 `connectTimeoutMs` 限制，默认为 10 秒。提供方将该值作为 `ConnectTimeout` 传给 OpenSSH，并将不足一秒的部分向上取整；OpenSSH 文档说明该选项涵盖建立连接以及初始协议握手和密钥交换。提供方的选项优先于 SSH 配置文件中的 `ConnectTimeout`。该时限适用于建立连接：注册表的 `connectTimeoutMs` 另行限制整个打开过程，包括准备阶段的传输，两个时限都不包括等待人工确认未知主机密钥的时间。已打开连接上的命令没有此类时限。

### 主机密钥

每次打开连接时，都通过 `ssh -G` 读取目标的有效设置。配置的 known-hosts 文件中已有的密钥通过 `StrictHostKeyChecking=yes` 检查。变化的密钥不会被自动重新信任。

对于未知主机，OpenSSH 通过用户配置的代理或跳板主机获取对端提供的密钥，在 `accept-new` 下将其记录到临时文件，并在认证前停止。只有当指纹固定在 `hostKeys` 中，或运行的 `confirm` 回调在用户于目标机器上核对指纹后取得同意时，提供方才接受该密钥。确认问题包含供客户端渲染的主机名、端口以及每个密钥的类型和指纹，还包含 `detail`，即相同信息的英文文本。接受的密钥追加到 `knownHostsFile`，用户自己的 known-hosts 文件保持不变。否则，`SshHostKeyUntrustedError` 会报告 `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED` 和待核对的指纹。

### 通过 SSH 复制文件

默认情况下，[宿主文件复制 API](../exec-host/README.zh.md#copy-one-file) 通过执行守护进程复制，所用连接由注册表保留，供后续复制使用。设置 `scp: ['scp']` 后，改用 SFTP 模式的 OpenSSH `scp` 复制，无需启动守护进程。这要求本机的 `scp` 支持 SFTP 模式，且 SSH 服务端提供 SFTP。提供方沿用执行函数时的 SSH 目标和严格的主机密钥检查，并为每次复制打开新的 SSH 连接。对于未知主机，请固定其指纹，或在调用复制 API 时传入 `confirm` 回调。

设置了 `scp` 时，如果找不到 `scp` 可执行文件、`ssh` 前缀包含额外参数、直接复制不支持所用的主机或路径语法，或请求的限速低于每秒 128 字节，复制仍通过守护进程进行。`scp` 尝试失败后不会通过守护进程重试。调用方传入 `onProgress` 时，提供方运行 `scp -vvv`，并根据其调试输出统计上传时的 SFTP 写入确认，或下载时已接收的字节范围。这些调试输出的措辞可能因 OpenSSH 版本而异：无法识别的行不产生进度报告，复制继续进行，其结果仅由 `scp` 的退出状态决定。直接复制在调用方请求时使用 SSH 压缩，限速向下取整到每秒 1024 比特的整数倍。提供方准备二进制文件时不使用此复制 API。

<a id="binary-bootstrap"></a>
### 二进制文件准备

只有目标机器的 `PATH` 上没有可用的可执行文件时，提供方才安装该可执行文件：可用的 `node` 指版本符合守护进程要求的 Node 版本范围的 `node`，可用的 `rg` 指报告 ripgrep 14.0.0 或更高版本的 `rg`。提供方在原位置使用找到的可执行文件，且不应用该可执行文件对应的任何 `bootstrap` 设置，包括 `file`；不在守护进程要求的 Node 版本范围内的 `bootstrap.node.version` 仍会导致连接失败。该 `PATH` 是非交互式 SSH 命令获得的 `PATH`，其中通常没有仅由交互式 shell 的启动文件添加的目录；请用 `node` 指定该 `PATH` 之外的 Node 可执行文件。

在 `bootstrap.node` 和 `bootstrap.ripgrep` 下分别配置受管理的 Node 和 ripgrep。离线安装时，为要提供的每个可执行文件设置 `file`，使用本地绝对路径或以 `~/` 开头的路径。没有匹配的缓存时，提供方直接上传已提供的文件，不访问下载源。如果既没有匹配的缓存，也未提供文件，提供方先尝试在目标机器上下载。若目标机器下载失败且 SSH 连接仍可用，则改由本宿主下载，再通过 SSH 的标准输入上传。上传无需守护进程或 SFTP。

<a id="node-runtime"></a>
### Node 运行时

验证 SSH 主机密钥后，提供方检测目标机器的操作系统和架构，并查询目标机器 `PATH` 上的 `node` 的版本。该版本符合守护进程要求的 Node 版本范围（`^24.22.3 || >=26.13.1`）时，提供方用该可执行文件启动守护进程，既不下载也不安装 Node。否则，提供方复用 SSH 用户的 `~/.cache/dsh/daemon/node/` 中已校验的可执行文件。如果没有可用的缓存，提供方先在目标机器上探测配置的分发源并下载。若这个过程失败，本宿主会探测分发源并下载同一目标平台的构建，校验其 SHA-256 摘要，再通过 SSH 的标准输入发送文件内容。下载停滞时，只要该阶段还有剩余时间，提供方就会尝试下一个分发源。目标机器通过 curl 的低速检查判断是否停滞，本宿主则根据距上次收到响应体数据的时间判断。持续收到数据的下载可以使用该阶段的全部剩余时间。此过程无需已安装的守护进程或 SFTP。两种方式都在运行前校验下载内容，且只发布完整的可执行文件。

提供方为默认 Node 版本的以下构建固定 SHA-256 校验值：macOS x64 和 ARM64、Windows x64 和 ARM64，以及 Linux x64（glibc 或 musl）、ARM64（glibc）、ppc64le 和 s390x。对于非默认版本，请指定与守护进程兼容的确切版本（`^24.22.3 || >=26.13.1`）。提供方信任配置中第一个 HTTPS 分发源提供的 `SHASUMS256.txt`；其他分发源只提供与校验值相符的文件。如果提供方能识别目标平台，但没有发布兼容的归档，请将 `bootstrap.node.file` 设为适用于该平台和所选版本的可信、已解包的本地 Node 可执行文件路径。如果目标平台（例如其他 Unix）没有受管理的构建，但目标机器能运行 POSIX shell 命令或 Windows PowerShell，则使用目标机器 `PATH` 上兼容的 Node 连接；否则请用 `node` 指定目标机器上已安装的 Node 可执行文件。不要同时配置 `bootstrap.node.file` 和 `node`。

在 macOS 和 Linux 上，远程下载使用 `curl`，安装程序需要 `tar` 解包，并用 `sha256sum` 或 `shasum` 校验。原生 Windows 需要 Windows PowerShell；远程下载还需要 `curl.exe` 8.4 或更高版本，以限制下载大小。注册表的 `connectTimeoutMs` 默认为 60 秒，获取 Node、通过 SSH 上传、安装守护进程以及可选的 ripgrep 安装共用这一时限。传输较慢或调大 `bootstrap.node.downloadTimeoutMs` 时，请延长这一时限；连接建立则使用提供方的 `connectTimeoutMs`。

### 守护进程准备

提供方检查所选的 Node 可执行文件是否符合守护进程要求的 Node 版本范围，以及是否提供所需的内置模块。它从已安装的 `@deepseek-ai/dsh-exec-host/daemon.js` 导出读取独立打包文件。守护进程文件的首行写明包版本、协议 `{ major, minor }`、能力名称和 Node 版本范围。提供方在复用前读取首行并校验文件的 SHA-256 摘要，不执行该文件。

当已有守护进程的协议 major 与打包文件相同，且其能力覆盖打包文件要求的全部能力时，提供方直接复用该文件而不重写，无论它来自哪个发布版本。patch 版本不同、minor 更新以及版本完全相同的文件都保持原样，因此同一目标机器可服务同一 major 的多个 Harness 发布，回退后的 Harness 也能继续工作。版本相同但字节不同的文件会被替换，因为本地构建不同。缺少所需能力的守护进程只有在来自更早的发布版本时才会被替换。

如果守护进程不存在，或需要替换较早的守护进程，提供方会通过 SSH stdin 将打包文件发送给远程 Node。Node 在私有的随机临时文件中校验上传内容的摘要，并在发布前取得目录锁。随后重新检查目标，通过排他硬链接创建尚不存在的文件，或原子替换它检查过的文件。目标若已变化，必须与请求的打包文件完全匹配，否则安装失败。锁被占用时会报告错误，需在另一安装进程结束后重试。准备过程不需要 `scp`、SFTP、`cat` 或 `mv`。

如果远程安装进程被强制终止，可能遗留私有的随机 `<daemonPath>.upload-*` 文件或 `<daemonPath>.install-lock` 目录。安装进程绝不会在最终路径发布尚未写完的守护进程。检查遗留文件和目录，并且只在没有安装进程使用它们时手动移除。

提供方绝不会替换其他协议 major 的守护进程，也不会替换缺少所需能力的较新守护进程。它会报告 `EXEC_HOST_DAEMON_UPGRADE_REQUIRED`，写明双方的版本与协议、缺失的能力、守护进程的绝对路径以及应升级哪一侧；此后在该提供方重新加载之前，不再为该执行主机打开连接，后续运行直接以同一报告失败，不再重复 SSH 往返。这两种情况都不会降级文件，也不会有连接混用协议。首行写明单一整数协议的守护进程，例如 0.2.3-alpha.3 发布安装在 `~/.cache/dsh/environment/daemon.js` 的协议 3 守护进程，也以同样方式被拒绝，并写明其版本与协议；默认路径从不指向这样的文件，因此只有与该发布共用的 `daemonPath` 才会遇到它。非普通文件、符号链接、无法读取或无法识别的首行，以及无法与打包文件排序的版本，都会触发 `EXEC_HOST_SSH_DAEMON_INCOMPATIBLE`，文件保持不变。`SshExecHostError` 还会报告 `EXEC_HOST_SSH_NODE_NOT_FOUND`、`EXEC_HOST_SSH_NODE_UNSUPPORTED`、`EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED`、`EXEC_HOST_SSH_DEPENDENCY_MISSING` 或 `EXEC_HOST_SSH_BOOTSTRAP_FAILED`，并说明缺少的前置条件或修正方法。

### ripgrep

`glob` 和 `grep` 工具在目标机器上运行 ripgrep。提供方在检查守护进程文件的同时，以 `--version` 运行目标机器 `PATH` 中第一个可执行的 `rg`，时限为 `bootstrap.downloadStallTimeoutMs`。它报告 ripgrep 14.0.0 或更高版本时，提供方以指向该可执行文件的 `--ripgrep` 启动守护进程，不安装任何内容；更早的发布版本在使用 `--sort` 时输出的 `--files` 结果未排序，而 `glob` 按 ripgrep 输出的顺序返回路径。否则，守护进程就绪后，提供方从本地搜索所用的 `@vscode/ripgrep` 发布版本安装 ripgrep，放在守护进程旁的 `rg-<版本>-<平台>-<架构>`，其中平台和架构取自目标机器的 Node，并以指向该文件的 `--ripgrep` 启动守护进程。源码为该发布版本中每个 Linux 与 macOS 包固定版本、tarball 完整性值以及其 `package/bin/rg` 的 SHA-256 摘要。该路径上摘要相符的普通文件会被复用，因此后续连接不再下载；摘要不同的文件会被替换。

没有匹配的缓存时，提供方按配置顺序尝试从各 npm 注册表下载，并校验 tarball 的 `sha512` 完整性值和解包后可执行文件的 SHA-256 摘要。每个 tarball 的大小上限为 64 MiB。离线安装时，`bootstrap.ripgrep.file` 指向的可执行文件也必须与固定摘要相符，否则安装失败，且不会尝试联网。远程安装程序在发布前校验摘要，然后将权限为 0755 的私有 `rg-*.upload-*` 文件重命名到目标路径。这样会替换目标路径上的符号链接，而不会跟随链接。如果安装进程在发布前被强制终止，最多只会留下该私有临时文件。

如果未能在 `bootstrap.ripgrep.setupTimeoutMs` 内完成 ripgrep 准备，或安装因其他原因失败，守护进程不带 `--ripgrep` 启动。提供方记录失败原因，`glob` 和 `grep` 在该执行主机上以 `SEARCH_FAILED` 失败。在提供方重新加载之前，后续连接会跳过 ripgrep 的查找和安装。

### 独立执行主机

每个新通道启动各自的远程守护进程，即使目标机器相同也是如此。注册表为同一注册项复用活跃通道。句柄标识注册项，不选择远程常驻实例。移除提供方会撤销其注册表贡献并关闭通道。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

提供方贡献元数据和传输实现，不实现函数执行协议。完成信任检查并准备好守护进程后，SSH 在目标机器上以模块模式启动打包后的守护进程，并传入 `serve --stdio`，已安装 ripgrep 时还传入 `--ripgrep`。注册表认证该通道后，才通过通用请求通信端运行函数。传输实现管理 SSH 进程，并在注册表释放通道时关闭该进程。标准输入和输出传送帧；退出状态和保留的 stderr 说明连接终止的原因。SSH 配置发现为每个选中的别名组合这个相同的插件。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置、注册表贡献、信任决策和 SSH 连接 |
| [`src/bootstrap/daemon.ts`](src/bootstrap/daemon.ts) | 远程前置条件、守护进程协议与能力比对、`PATH` 上 `rg` 的查找，以及守护进程与 ripgrep 的原子安装 |
| [`src/bootstrap/ripgrep.ts`](src/bootstrap/ripgrep.ts) | 目标机器与本宿主共用的 ripgrep tarball 下载、校验与解包 |
| [`src/openssh.ts`](src/openssh.ts) | 有效设置、主机密钥验证与命令启动 |
| [`src/bootstrap/node-runtime.ts`](src/bootstrap/node-runtime.ts), [`src/bootstrap/runtime-platform.ts`](src/bootstrap/runtime-platform.ts), [`src/bootstrap/node-installer-posix.ts`](src/bootstrap/node-installer-posix.ts), [`src/bootstrap/node-installer-windows.ts`](src/bootstrap/node-installer-windows.ts) | 选择发布版本和分发源，限制每次镜像尝试的时长，检测目标机器及其 `PATH` 上的 Node，并将每个操作以参数形式传给静态的 POSIX 或 PowerShell 安装程序 |
| [`src/bootstrap/binary-install.ts`](src/bootstrap/binary-install.ts) | 在目标机器上安装，失败时改由本宿主下载并上传，以及两个安装程序共用的本地文件限量读取 |
| [`src/progress.ts`](src/progress.ts) | 丢弃进度的报告器；在打开连接的过程之外运行的准备阶段默认使用它，文件复制的准备阶段即是如此 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [执行主机注册表](../exec-host/README.zh.md)——执行与生命周期语义。
- [SSH 配置提供方](../exec-host-ssh-config/README.zh.md)——通过本提供方使用多个别名。
- [本地提供方](../exec-host-local/README.zh.md)——受管理的本地执行。
- [SSH 提供方系列](../../ssh/README.zh.md)——Session 范围的文件系统与子进程服务。

-----

<a id="model-experience"></a>
## 模型体验

通过工具发起的执行主机运行间接影响模型；schema 和渲染结果由这些工具负责。本提供方不增加提示词段、模型工具或 Session 事件。

#### KV 缓存影响

无；本包既不组装也不发送模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- SSH 用户需要对自己的缓存目录和配置的守护进程目录有写权限。其他协议 major 的守护进程、缺少所需能力的较新守护进程以及无法识别的文件都需要人工检查，绝不会被自动替换。
- 在原生 Windows 上，OpenSSH 登录 shell 为 Windows `cmd.exe` 或 PowerShell 时，可以运行守护进程。这不增加对 Windows 上远程 Bash、ripgrep 或受限命令执行的支持。
- 每次打开连接都会启动一个 SSH 进程和全新的远程守护进程。底层连接共享由 OpenSSH 的 `ControlMaster` 设置决定。关闭 SSH 后，只有当远程守护进程观察到其输入已关闭时，远程函数才会结束；本提供方不提供远程进程监管器。
- 远程登录向 stdout 输出内容会破坏协议信道。
- 信任记录通过 `knownHostsFile` 管理，尚无专用的信任设置页面。
- 目标机器的 `PATH` 上有可用的 Node 或 `rg` 时，没有任何设置能让提供方在该目标机器上安装相应的受管理的 Node 或固定版本的 ripgrep；`node` 指定该目标机器上的其他 Node 可执行文件。
- 除非 Node 以 `NODE_USE_ENV_PROXY` 启动，否则目标机器下载 ripgrep 时会忽略代理环境变量。只能经代理访问 npm 注册表的目标机器可以改用本宿主下载 ripgrep。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

组合测试使用 `tests/fixtures/fake-openssh.ts` 替代 OpenSSH 工具，同时运行真实的 stdio 执行守护进程。测试验证信任决策、配置和连接复用，不连接用户主机。

</details>
