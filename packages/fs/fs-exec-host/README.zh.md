---
description: "`ctx.fs` 的执行主机文件系统：面向在会话文件所在处而非本机宿主上运行文件工具的部署方与维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-fs-exec-host

[English](README.md) | 中文

## 概述

使用 `dsh-fs-exec-host` 可在已注册的执行主机上读取、列出、写入、编辑、打补丁、删除和移动文件。执行主机可能是本机宿主本身，也可能是另一台机器，因此调用方给出的是句柄而不是本地路径。这些操作在文件所在的机器上应用 `dsh-util-file-operations` 的文件规则，`dsh-fs-local` 也运行这些规则；因此两个提供方不会出现分歧。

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

在执行主机注册表之上构造 `ExecHostFiles`，再向它请求某个执行主机的操作。构造函数只为每个执行主机函数定义一次，不接触任何执行主机。

```ts ignore-check
import { ExecHostFiles } from '@deepseek-ai/dsh-fs-exec-host'

const files = new ExecHostFiles(ctx.execHosts).files(handle)
const target = await files.resolve('src/index.ts', { cwd: '/srv/app' })
const text = await files.readText(target)
// The policy names paths on the exec host's machine.
await files.writeText(target, `${text}\n`, undefined, signal, { mode: 'workspace-write', workspaceRoot: '/srv/app' })
```

`files(handle)` 返回的操作，其目标属于该执行主机。目标的 `targetKey` 是执行主机句柄与该执行主机的 realpath 以 NUL 分隔的组合，因此不同执行主机的目标与本地文件系统的目标绝不会共用同一个键；`processPath` 即该 realpath。相对路径先按 `cwd` 解析，再按守护进程的工作目录解析；`~` 不展开。

### 何时选择

当工具调用指定的执行主机不是承载该调用的进程时，选择本包：会话选中某个执行主机后，`dsh-tool-fs`、`dsh-tool-fs-search`、`dsh-tool-bash` 与 `dsh-skill-filesystem` 正是这样做的。需要该承载进程内的宿主文件系统时选择 [`fs-local`](../fs-local/README.zh.md)；会话的写入必须受到约束时选择 [`fs-sandbox`](../fs-sandbox/README.zh.md)。

### 沙箱策略

变更操作按调用接收沙箱策略，所用的是每个 `FileSystem` 变更操作都有的同一个 `sandboxPolicy` 参数；该操作的每次运行都把策略带到执行主机，由执行主机用自己的路径施加：守护进程的文件围栏在触碰文件之前就拒绝策略不允许的写入，该拒绝在此处表现为 `FS_SANDBOX_DENIED`。策略中的路径属于那台机器，因此调用方要先把自己的工作区根映射到该执行主机上，`@deepseek-ai/dsh-sandbox` 中的 `remoteSandboxPolicy` 就是这样做的；省略策略时，变更操作不加约束地运行。读取不携带策略，因为没有任何模式限制读取。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 设计理念

这些操作就是本地提供方运行的同一个函数。本包把 `@deepseek-ai/dsh-util-file-operations` 的 `fileOperation` 交给 `ctx.execHosts.define()`，因此执行主机的文件与本地提供方的文件不会出现分歧：为一方修正的规则即为双方修正的规则。本包负责的是执行主机那一半：每个操作一个运行器、每个变更操作的各次运行携带的沙箱策略、以 `maxTextUnits` 传入的结果大小上限，以及把运行的失败转换为 `FsError`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `ExecHostFiles`：每个操作一个运行器、`files(handle)`、每次变更的沙箱策略、目标键与 `processPath`、结果大小上限 |
| [`../../util/file-operations/src/index.ts`](../../util/file-operations/src/index.ts) | 本包运行的通用规则：`fileOperation` 及其请求与结果类型 |

### 一次操作如何运行

每个操作都是对该执行主机的一次运行，例外是补丁或移动：它先加载源文件，在调用方进程中应用 hunk，再以加载时的版本为防护存储。没有锁跨越两次运行，因此执行主机上的其他写入方在版本检查与发布之间写入时不会被发现。超过连接消息上限一半的结果以 `FS_TOO_LARGE` 失败，因为字符串每个 UTF-16 码元最多占两个字节；`streamText` 以单个块返回全部文本。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [文件系统子系统](../../../docs/subsystems/filesystem.zh.md)——`ctx.fs` 约定、提供方规则与错误分类体系。
- [util-file-operations](../../util/file-operations/README.zh.md)——本包运行的 `fileOperation`，本地提供方 [fs-local](../fs-local/README.zh.md) 也运行它。
- [exec-host](../../experimental/exec-host/README.zh.md)——注册表、它的运行器，以及为它们提供服务的守护进程。
- [exec-host-policy](../../experimental/exec-host-policy/README.zh.md)——会话如何选择执行主机。

-----

<a id="model-experience"></a>
## 模型体验

通过 `dsh-tool-fs` 间接产生影响；该消费方把本提供方带行窗口的 UTF-8 内容、变更确认与提供方消息原文渲染为有保留上限的结果，而版本、原子写入尝试与执行主机句柄仍属内部细节。

#### KV Cache 影响

不会直接使缓存失效；具名消费方负责请求前缀的任何变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本提供方何时不合适，或何时需要特别的运维注意。它们是当前包约束，不是通用文件系统对比或任务积压。

- **没有锁跨越两次运行**：补丁或移动在多次独立运行之间完成加载、应用与存储，因此执行主机上的并发写入方在版本检查与发布之间写入时不会被发现。版本令牌仍能发现加载之前发生的改动。
- **大结果失败而非流式返回**：单个结果超过连接消息上限的一半即以 `FS_TOO_LARGE` 失败，且 `streamText` 以单个块返回全部文本；读取超大文件的调用方必须自行分窗读取。
- **两个提供方一起变化**：规则位于 `dsh-util-file-operations`，因此为本地文件系统所做的改动会改变每个执行主机上运行的内容，包括发送到另一台机器的守护进程。
- **`~` 不展开**：相对路径先按 `cwd`、再按守护进程的工作目录解析；本地提供方的主目录处理在这里不适用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
