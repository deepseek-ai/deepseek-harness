---
description: "Bubblewrap（bwrap）参数与 stderr 诊断，在 read-only 或 workspace-write 沙箱策略下限制 Linux 命令的文件写入；由 dsh-sandbox-local 与 dsh-exec-host 守护进程使用。"
kind: "package-library"
---

# @deepseek-ai/dsh-util-bwrap

[English](README.md) | 中文

## 概述

使用 `dsh-util-bwrap` 在 Bubblewrap（`bwrap`）下运行 Linux 命令，使其只能写入沙箱策略允许的位置。`bwrapRunnerArgv` 返回位于 `--` 与命令之前的 `bwrap` 程序和 profile 参数；`bwrapProfileArgs` 只返回 profile 参数。`BWRAP_DENIAL_SIGNATURES` 与 `BWRAP_RUNNER_FAILURE_RULES` 让调用方区分被 profile 拒绝的写入与导致命令未能运行的 Bubblewrap 失败。[`dsh-sandbox-local`](../../sandbox/sandbox-local/README.zh.md) 为其 Linux `bwrap` runner 导入本库，[`dsh-exec-host`](../../experimental/exec-host/README.zh.md) 的守护进程为受限运行的命令导入本库；本库不注册任何服务。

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

自行构造 Bubblewrap 调用时导入这些构建函数。若命令需要按当前平台选择 runner、功能探测与失败即关闭（fail-closed）行为，请改为挂载 [`dsh-sandbox-local`](../../sandbox/sandbox-local/README.zh.md)。

### 何时使用

`dsh-sandbox-local` 在三处调用本库：其 Linux runner 链中的 `bwrap` 档、判断该档是否可用的探测，以及追加到操作方配置的 `runnerCommand` 之后的 profile 参数。`dsh-exec-host` 守护进程在两处调用本库：受限运行中每条命令的包装（携带两个诊断常量），以及其握手所报告 runner 背后的探测。Bubblewrap 端到端测试套件运行同一个只读 profile，以判断主机能否运行 `bwrap`。

### 入口

```ts
import { spawnSync } from 'node:child_process'
import { matchesSignature } from '@deepseek-ai/dsh-sandbox'
import { BWRAP_DENIAL_SIGNATURES, bwrapProfileArgs } from '@deepseek-ai/dsh-util-bwrap'

const policy = { mode: 'read-only', workspaceRoot: '/home/me/project' } as const
const command = ['bash', '-c', 'echo hi > /home/me/project/denied.txt']
const result = spawnSync('bwrap', [...bwrapProfileArgs(policy), '--', ...command], { encoding: 'utf8' })
const denied = matchesSignature(result.status, result.stderr, BWRAP_DENIAL_SIGNATURES)
```

命令可以读取整个主机目录树，但写入会以 `Read-only file system` 失败，因此 `denied` 为 `true`。在 `workspace-write` 下，同一命令可以写入工作区根目录、每个显式额外目录以及私有的 `/tmp`。`bwrapRunnerArgv(policy)` 以单个数组返回同一调用，即 `['bwrap', ...bwrapProfileArgs(policy)]`。

### 失败

在 `workspace-write` 下，若某个额外目录不存在、不是目录或经由符号链接访问，构建函数会在任何进程启动前抛出 `SandboxInvalidRootError`（`SANDBOX_INVALID_ROOT`）。`read-only` 忽略额外目录。当 Bubblewrap 无法建立沙箱时（例如主机不允许非特权用户命名空间），它会在 stderr 上打印一行以 `bwrap: ` 开头的内容，且命令不会运行；`BWRAP_RUNNER_FAILURE_RULES` 在任意非零退出时匹配该行。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

profile 限制文件写入与进程可见性；主机文件树的其余部分仍可读取。

### profile 参数

`--ro-bind / /` 使主机目录树可读且只读。`--dev /dev` 挂载全新的 `/dev`。`--unshare-pid` 配合 `--proc /proc` 为命令提供私有 PID 命名空间：命令可以管理自己的后代进程，但看不到主机进程，因此 `/proc/1/root` 等 procfs 链接无法绕过只读挂载。`--die-with-parent` 在启动 `bwrap` 的进程终止时杀死沙箱内的进程。[历史私有 PID 笔记](../../../.agents/notes/archived/bug-fix/2026-08-06-bwrap-private-pid-namespace.md)记录了 PID 命名空间为何私有。

在 `workspace-write` 下，`--tmpfs /tmp` 把 `/tmp` 替换为命令退出时即消失的空文件系统，每个根目录各一个 `--bind`，使工作区根目录与每个显式额外目录可写。[`dsh-sandbox`](../../sandbox/sandbox/README.zh.md) 的 `workspaceWritableRoots` 提供经过规范化与去重的这些根目录，并对不可用的额外目录抛出 `SandboxInvalidRootError`。如果正在运行的可执行文件与已加载的 Bubblewrap 模块在 `/tmp` 下共有一个目录——例如在 `/tmp` 下挂载或解压的 AppImage——profile 会在私有 `/tmp` 之后、工作区挂载之前将该共享应用目录以只读方式挂回，使工作进程可以启动随包可执行文件并加载依赖库，同时其余临时文件仍不可见。

### 诊断

`BWRAP_DENIAL_SIGNATURES` 保存写入只读绑定挂载时产生的 `EROFS` 文本。`BWRAP_RUNNER_FAILURE_RULES` 匹配 Bubblewrap 的 `bwrap: ` 诊断前缀，不设退出码限制，因为 Bubblewrap 没有为自身失败保留退出状态。[`dsh-sandbox`](../../sandbox/sandbox/src/index.ts) 中 `RunnerFailureRule` 的 JSDoc 定义了消费方如何应用规则。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `bwrapProfileArgs`、`bwrapRunnerArgv`、`BWRAP_DENIAL_SIGNATURES` 与 `BWRAP_RUNNER_FAILURE_RULES` |
| [`src/runtime.ts`](src/runtime.ts) | `temporaryRuntimeMount`：定位私有临时挂载遮住的、位于 `/tmp` 下的共享应用目录 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

先读提供方，再读它实现的沙箱约定。

- [本地沙箱提供方](../../sandbox/sandbox-local/README.zh.md)——选择并探测 `bwrap` runner，并在每条被包装的命令上携带这些诊断。
- [执行宿主](../../experimental/exec-host/README.zh.md)——在另一台机器上用 `bwrapRunnerArgv` 包装受限运行的每条命令的守护进程。
- [沙箱 seam 包](../../sandbox/sandbox/README.zh.md)——`SandboxPolicy`、`RunnerFailureRule` 与可写根目录的推导。
- [进程沙箱子系统](../../../docs/subsystems/sandbox.zh.md)——模式、逐调用策略，以及拒绝与 runner 失败的分类。

-----

<a id="model-experience"></a>
## 模型体验

通过 [`dsh-sandbox-local`](../../sandbox/sandbox-local/README.zh.md) 和 [`dsh-bash-sandbox`](../../shell/bash-sandbox/README.zh.md) 间接影响；前者在每条被包装的命令上携带这些拒绝与 runner 失败签名，后者渲染由此得出的事实；profile 参数不进入上下文。

#### KV Cache 影响

不会直接导致失效；请求前缀的任何变更由上述消费方负责。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明 profile 及其诊断不覆盖什么。它们是当前包约束，不是任务积压。

- **不检查可用性**——构建函数假定 `bwrap` 位于 `PATH` 上，且主机允许 Bubblewrap 所需的命名空间。`dsh-sandbox-local` 会在选择 `bwrap` runner 之前探测主机。
- **读取与网络不受限**——profile 限制文件写入并隐藏主机进程；文件读取、网络访问与其他主机资源不受限。
- **runner 失败规则只依赖签名**——该规则不设退出码限制，因此以非零状态退出、且 stderr 某行包含 `bwrap: ` 的被包装命令（例如失败的嵌套 `bwrap`）会被归类为 Bubblewrap 失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
