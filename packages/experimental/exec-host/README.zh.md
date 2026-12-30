---
description: "在提供方提供的执行主机上运行自包含函数，并通过类型化回调调用发起端。"
kind: "package-reference"
---

# @deepseek-ai/dsh-exec-host

[English](README.md) | 中文

## 概述

在选定的执行主机上运行工具的文件和进程操作，同时将状态和结果格式化保留在发起端 dsh 中。函数可使用文件系统和进程 API，以及调用发起端的类型化回调。一次运行可以携带沙箱策略。受信任的宿主插件也可向执行主机上传或从执行主机下载单个文件，无需运行函数。SSH、SSH 配置发现和本地提供方可分别使用。此能力为实验性功能，需要显式组合；现有工具继续使用各自当前的执行提供方。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

挂载注册表及一个或多个提供方，然后为每个函数定义一次，并以由提供方管理的句柄运行它。执行主机句柄是不透明标识符；显示名称是面向用户的标签，可以重复。

### 配置

```yaml
- name: '@deepseek-ai/dsh-exec-host'
- name: '@deepseek-ai/dsh-exec-host-ssh'
  config:
    handle: ssh-build
    displayName: Build machine
    host: build-box
```

无依赖的 `lib/daemon.js` 打包文件通过 `./daemon.js` 导出，需要 Node `^24.22.3 || >=26.13.1`。[单目标 SSH 提供方](../exec-host-ssh/README.zh.md)默认在远程 `~/.cache/dsh/daemon/daemon-<协议 major>.js` 安装缺失的守护进程，协议 major 为 2 时对应 `daemon-2.js`；可选的 `daemonPath` 可指定其他绝对路径。校验、复用和替换规则，以及它如何使用目标机器 `PATH` 上的 `rg` 或在守护进程旁安装固定版本的 ripgrep，见该提供方文档。[SSH 配置提供方](../exec-host-ssh-config/README.zh.md)和[本地提供方](../exec-host-local/README.zh.md)各自独立提供执行主机。在目标机器上安装二进制文件的提供方共用 `@deepseek-ai/dsh-exec-host/bootstrap-releases` 导出的 `BOOTSTRAP_RELEASES`，其中包含固定版本的 Node 和 ripgrep 发布，以及每个目标构建的产物和校验和。镜像和注册表的基础 URL 由各提供方的配置指定。

| 注册表字段 | 默认值 | 含义 |
|---|---|---|
| `maxFrameBytes` | 1 MiB | 单帧的大小上限；更大的消息分成多个帧传输，并与其他消息的帧交错 |
| `maxMessageBytes` | 64 MiB | 编码后单条消息的大小上限，消息可以是一次运行的源码、参数和方法名称，该运行的结果，或单次发起端调用或其结果；也决定 `exec` 保留的输出尾部大小 |
| `maxPending` | 64 | 每个连接中未完成运行和未完成发起端调用各自的数量上限；一个连接的运行最多占用这么多个守护进程 worker 线程 |
| `cancelGraceMs` | 10000 | 取消运行后等待应答的时限，超时则关闭连接；取消后超过该时长一半仍未停止的运行会被守护进程终止，其应答还会为该运行的 `exec` 进程组最多等待 `killGraceMs`；不大于 `killGraceMs` 时连接会先关闭，该运行的结果即为未知 |
| `killGraceMs` | 2000 | 对剩余执行进程组发送 SIGTERM 后，等待发送 SIGKILL 的时间 |
| `connectTimeoutMs` | 60000 | 连接和握手的时限，不计人工信任确认耗时 |

两个字节上限均不得小于 1024，且 `maxFrameBytes` 不得大于 `maxMessageBytes`。完整字段参考见生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-exec-host)。

<a id="registry-and-execution"></a>
### 注册表与执行

提供方通过 `ctx.effect(() => ctx.execHosts.register(info, transport))` 将 `{ handle, displayName }` 与 `ExecHostTransport` 一同注册。`ctx.execHosts.handle(value)` 接受非空标识符，不解析其格式。句柄重复会失败；显示名称无需唯一。`list()` 返回公开元数据的快照，`get(handle)` 返回当前注册项的元数据。连接细节由提供方保管。

不带载荷的 `exec-hosts/change` 事件在每次注册和每次实际生效的注销时各触发一次，触发时 `list()` 和 `get(handle)` 已反映该变化。展示执行主机的消费方（例如主机选择器）在该事件触发时重新读取 `list()`。监听器同步运行，可以注册或运行执行主机；监听器失败会被记录日志，且不会撤销该变化。

等待连接的调用可以观察这次打开过程：`capabilities(handle, { signal, progress })` 接受一个带 `stage(stage)` 和 `log(level, message)` 的报告器。注册表以 `ExecHostOpenContext.progress` 的形式把同一类报告器交给每个传输实现，并把每条报告送达等待这次打开的各个调用；在打开进行中加入的调用首先收到这次打开当前所处的阶段，加入时连接已经打开的调用收不到任何报告。阶段是 `connect`、`platform`、`node`、`daemon`、`ripgrep` 或 `start` 之一，在打开过程进入该阶段时报告：传输实现报告自身的阶段，可以省略某个阶段，注册表在认证守护进程之前报告 `start`。日志行的级别为 `info`、`warn` 或 `error`，会截断到 2000 个 UTF-16 码元，且不会拆开代理对；打开失败时，其错误消息作为最后一行报告。守护进程在握手之前挂断后重新连接的调用，也会报告第二次打开。抛出异常的报告器会被记录日志，且不影响这次打开。

`ctx.execHosts.define(fn, options)` 绑定函数、其结果校验和发起端处理函数，并返回 `ExecHostRunner`。发起端方法名称是定义时 `options.handlers` 的自有属性名；之后添加到该对象上的名称不会成为发起端方法，对这些名称的调用也不会得到处理，而每次发起端调用都在到达时从该对象上查找其处理函数。使用执行主机句柄、参数和 `{ signal }` 调用该运行器时，函数在该执行主机上最多运行一次。定义时不与任何执行主机通信，也不要求执行主机已注册，因此插件加载时创建的定义可用于之后在任意执行主机上的每次调用。注册表为每个注册项复用一个连接，并独立连接不同执行主机。注销提供方会移除其元数据并关闭连接。同一定义之后以同一句柄进行的调用会解析到该句柄的新注册项；已在进行的运行不会切换到替代注册项。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-exec-host'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

export const inject = ['execHosts', 'tools']

export function apply(ctx: Context): void {
  const readPaths = new Set<string>()
  const readFile = ctx.execHosts.define(async ({ path }: { path: string }, host) => {
    const text = await host.fs.readFile(path, 'utf8')
    const first = await host.origin.markRead(path)
    return { text, first }
  }, {
    result: z.object({ text: z.string(), first: z.boolean() }),
    handlers: {
      markRead: (path: string) => {
        const first = !readPaths.has(path)
        readPaths.add(path)
        return first
      },
    },
  })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'read_exec_host',
    description: 'Read a file on the build execution host.',
    parameters: { path: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true }, first: { type: 'boolean', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    execute: (args, exec) => readFile(ctx.execHosts.handle('ssh-build'), { path: args.path }, { signal: exec.signal }),
  })))
}
```

一次运行可以通过 `sandbox` 选项携带来自 `@deepseek-ai/dsh-sandbox` 的 `SandboxExecutionPolicy`，其中的路径是目标机器上的绝对路径；缺省表示 `danger-full-access`，而 `sessionId` 留在本机。`ctx.execHosts.capabilities(handle, { signal })` 打开或复用该执行主机的连接，并报告其守护进程提供什么：守护进程的 `platform`、其 `cwd`（未指名目录的调用应使用的 workspace 根目录）、其规范 `home` 目录，以及 `ExecHostSandboxCapability`——其 `runners` 按偏好顺序列出可用的 `bwrap` 或 `landlock` runner，并且仅当其中之一可用时其 `enforcement` 才是 `full`。报告 `none` 的守护进程仍会执行受限模式的运行：该次运行的写入受其文件围栏约束，而该次运行启动的每个命令都会以 `SANDBOX_UNAVAILABLE` 失败并指名模式和平台，而不是不加约束地运行。

注册表和处理函数在发起端 dsh 进程中运行。只有函数源码和处理函数名称（由 `define` 读取一次并计算哈希）以及每次调用的参数会传到执行进程。`ExecHostContext` 提供该进程的 `fs`、与 `FileSystem` 对齐的 `files`（`ExecHostContextFiles`，基于受围栏保护的 `host.fs` 与 `host.sandbox` 运行 `@deepseek-ai/dsh-util-file-operations`）、`path`、`cwd`、`platform`、`sandbox`、不经 shell 的 `exec`、`signal`、`limits` 和 `origin`，以及 `ripgrep`：守护进程启动时指定的 ripgrep 可执行文件的绝对路径，提供方未提供时不存在该字段。`host.sandbox` 以只读方式报告本次运行的策略——其 `mode`、`enforcement`、`workspaceRoot`、`additionalWritableRoots` 和 `canWrite(path)`——而 `host.fs` 以该策略围栏每一个写入类操作：围栏先解析目标的真实路径，因此即使路径通过 `..`、符号链接或硬链接逃逸，可写根目录之外的目标仍会以 `SANDBOX_DENIED` 被拒绝。读取不受限制，`danger-full-access` 跳过该检查。函数只能引用自身参数、`ExecHostContext` 和其 `node:vm` 上下文中的全局变量。每次运行都在 worker 线程中获得全新的上下文，其中没有 `require`、`import` 或 `process`；除 JavaScript 内置对象外，上下文还提供 `setTimeout`、`clearTimeout`、`setInterval`、`clearInterval`、`queueMicrotask`、`Buffer`、`TextEncoder`、`TextDecoder`、`URL`、`URLSearchParams`、`structuredClone`、`AbortController`、`AbortSignal`、`atob`、`btoa` 和 `performance`。这些实用 API、函数的参数和 `host` 返回的值都来自 worker 的 realm，因此用该上下文自身的内置对象（如 `Uint8Array`）对这些对象执行 `instanceof` 检查时，结果可能为 false。一个 worker 每次只执行一个运行，同一 worker 上的所有运行共享相同的 worker realm 对象，例如 `Buffer`、`URL`、`host.fs` 和 `host.path`；函数若修改这些对象（例如为其属性赋值），该修改会影响该 worker 之后的运行。运行通过 `setTimeout`、`setInterval` 或 `AbortSignal.timeout` 启动、且在运行结束时仍未触发的定时器不会再触发。上下文还为 esbuild 的 `keepNames` 提供空操作 `__name`；其他生成的辅助函数必须自包含。

函数第一个参数的类型决定每次调用接受的参数；接口与类型字面量同样适用，未标注类型的参数接受任意 `ExecHostValue`。`host.origin` 的自有方法来自所属定义的 `handlers`，这些处理函数供每次调用使用，并且只接收函数发送的参数。因此，属于单次调用的发起端状态（例如某次工具调用的后台任务）需要专为该次调用创建的定义；为每次调用分别定义时，定义操作只读取处理函数名称，并对函数源码连同这些名称计算哈希，源码和处理函数名称都相同且名称顺序一致的定义共用连接中的定义缓存。这些方法的参数类型和 `await` 后的结果类型会自动推导；方法可脱离对象调用，无需接收者。请为内联处理函数的每个参数标注类型，使用 `signal` 时也须标注 `signal: AbortSignal`，以便 TypeScript 在检查函数前推导处理函数类型。TypeScript 允许标注返回 `void` 的函数返回被丢弃的值，因此其调用结果类型为 `ExecHostValue`。接收不可信输入的处理函数应接受 `unknown` 并自行校验。

参数、结果、发起端参数和发起端结果都是 `ExecHostValue`，在连接上以及执行进程的线程之间通过结构化克隆复制。除普通对象、数组和非 symbol 的原始值外，它们还可以包含 `Uint8Array` 及其他类型化数组、`undefined`、`Date`、`RegExp`、`Map`、`Set`、`bigint` 和错误；错误只保留消息、堆栈、cause 以及 `TypeError` 之类的标准名称。类实例到达时变为普通对象，`Buffer` 到达时变为 `Uint8Array`。省略的参数和 `undefined` 结果保持为 `undefined`。结构化克隆无法复制的值（例如函数）会使其所在消息在发送任何内容之前失败：若是参数，调用以 `EXEC_HOST_REQUEST_REFUSED` 失败；若是结果，调用以 `EXEC_HOST_RUN_FAILED` 失败；若是发起端参数或处理函数结果，该发起端调用会在函数内被拒绝。

每条编码后的消息都必须在 `maxMessageBytes` 以内；更大的消息会在发送前被拒绝，失败方式与无法复制的值相同，连接保持打开。调用方把更大的数据拆分到多次运行或多次发起端调用中：`ctx.execHosts.limits.maxMessageBytes` 向调用方报告该上限，`host.limits.maxMessageBytes` 向函数报告该上限。二进制数据按字节长度计算；字符串每个 UTF-16 码元最多计两个字节。注册表会把大于 `maxFrameBytes` 的消息拆成多个帧发送，因此调用方无需处理帧。

`pnpm run verify-exec-host-functions` 静态检查仓库生产代码中的执行主机函数定义，不对回调求值。请直接调用 `define`，传入内联函数，或传入实现可由该检查定位的具名函数。不要捕获发起端的绑定；需要发起端的值时，通过运行参数传入，或通过 `env.origin` 处理函数获取。

### 取消与失败

中止某次调用的信号会立即中止该次调用中的发起端处理函数，并向执行进程发送取消请求，执行进程会中止函数的上下文信号，并终止其 `exec` 进程组。函数返回或抛出异常时，会中止其上下文信号、结束剩余发起端调用，并终止剩余的 `exec` 进程组。已完成的副作用不会回滚。如果被取消的函数在 `cancelGraceMs` 的一半时间内仍未停止，执行进程会终止其 worker 线程并应答该取消请求，因此连接及其上的其他运行可以继续。无论运行是否被取消，守护进程都只在该运行启动的每个 `exec` 进程组结束后才应答它；结束仍在运行的进程组时先发送 SIGTERM，`killGraceMs` 之后再发送 SIGKILL。未在 `cancelGraceMs` 内应答取消请求的守护进程会失去连接。

调用的信号一旦中止，调用就以中止原因拒绝。传入 `awaitStop: true` 的调用则改为等待守护进程的应答：运行启动的每个进程都结束后，它以 `EXEC_HOST_RUN_STOPPED` 拒绝；运行在取消送达之前已经完成时，它返回该结果；连接在守护进程应答之前结束时，它以 `EXEC_HOST_OUTCOME_UNKNOWN` 拒绝。这样的调用若在运行发送之前（连接期间或请求发出之前）被取消，会以 `EXEC_HOST_RUN_STOPPED` 拒绝，因为没有任何内容运行。

`exec` 返回退出码、信号、stdout 和 stderr，包括非零退出的情况。它会一直读取命令的输出，直到命令退出：每条流保留最后 `floor((maxMessageBytes - 4096) / 4)` 字节，因此同时返回两条流的结果能放进一条消息，`stdoutTruncated` 或 `stderrTruncated` 表示更早的字节已被丢弃。未提供 `input` 时，命令的标准输入为空设备。只有该次运行被取消或结束，或者连接关闭，才会提前结束命令。运行的结果也必须在 `maxMessageBytes` 以内。每次调用都通过所属定义的 `result` 校验返回值。`ExecHostError` 错误码区分执行主机不可达、断连后结果未知、取消后运行已停止、请求被拒绝、执行失败、结果无效和注册表已销毁等情况，`SANDBOX_UNAVAILABLE` 则报告此执行主机无法在该次运行的策略下约束的命令。本次运行的策略拒绝的文件操作会以 `EXEC_HOST_RUN_FAILED` 使运行失败，并将 `remote.code` 设为 `SANDBOX_DENIED`，同时指名操作、路径、模式以及本可允许它的可写根目录。发送前丢失的连接会重连一次；已发送的运行不会重放。提供方的 `HarnessError` 会原样传递。调用时传入的 `confirm` 选项允许等待中的调用方回答传输方式的信任确认问题；确认耗时不计入连接时限。

函数抛出异常时，运行以 `EXEC_HOST_RUN_FAILED` 失败，错误消息取自所抛出错误的消息，`remote` 保存该错误的 `name`、`message` 和字符串 `code`，例如 `ENOENT` 这类 errno 名称或某个 `HarnessError` 错误码。如果 worker 线程在运行期间失败或退出，或者守护进程无法发送结果，`remote` 改为报告这一失败。处理函数抛出异常的发起端调用会在函数内被拒绝，所带错误包含处理函数错误的 `name`、`message` 和 `code`。

<a id="copy-one-file"></a>
### 复制单个文件

在 dsh 宿主进程中运行的受信任插件可以调用 `ctx.execHosts.copy(handle, { direction, localPath, remotePath }, { signal, confirm?, maxBytesPerSecond?, compression?, onProgress? })`。`direction: 'upload'` 从宿主向执行主机复制文件，`direction: 'download'` 则反向复制。两侧均须使用各自机器的原生绝对路径。请在你拥有的目录中选择目标路径。确认源文件是普通文件且目标路径不存在；提供方可能不检查这些前提。文件复制不使用 `define`，不应用运行的沙箱策略，也不改变现有文件系统工具的行为。

复制失败或取消后，目标文件可能不存在、只写入了一部分或已完整写入。仅在复制成功后使用目标文件；此时 `copy()` 返回 `{ remotePath }`，即文件在执行主机上的绝对路径。注册表不会自动重试失败的复制。重试时请选择新的目标路径，或先移除失败复制留下的文件。注册表通过 `maxPending` 限制所有注册项并发复制的总数，与 RPC 请求限额分别计算。

通过 `signal` 取消传输或设置传输期限。复制可通过 `confirm` 询问传输信任问题。若设置 `maxBytesPerSecond`，它必须是以字节/秒计的正整数；省略时不要求限速。`compression: true` 允许提供方使用自己的压缩方式；回退到守护进程时使用 Zstandard。省略该选项或设为 `false` 时请求不压缩传输。`onProgress(bytesTransferred)` 接收到目前为止已传输的文件字节累计数，按压缩前的大小计。进度报告不保证送达，提供方可能一次也不发送，因此只应在 `copy()` 成功后使用目标文件。该回调不得抛出异常。

提供方可实现 `copy` 方法，注册表优先使用该方法。成功时返回 `'copied'`，只有在尚未尝试传输时才能返回 `'unsupported'`。如果没有该方法或方法返回 `'unsupported'`，注册表为该执行主机使用执行连接之外的第二条守护进程连接。第一次这样的复制会像运行打开执行连接那样打开并认证这条连接，之后的复制复用它，直到它关闭；打开失败时报告 `EXEC_HOST_UNREACHABLE`。每次复制以一个 `copy` 帧开始。文件数据不经过执行连接，也不计入 `maxMessageBytes`；复制失败或取消后，执行连接仍可使用。

### 执行守护进程

独立构建产物以 `// dsh-exec-host-daemon ` 开头，后接包含 `version`、`protocol`、`capabilities` 和 `node` 字段的 JSON，分别取自执行主机包版本、协议版本（`{ major, minor }`）、守护进程实现的能力以及仓库的 Node 引擎版本范围。协议 `major` 变化会改变已有消息的含义，两端必须一致；`minor` 变化只追加能力名称，因此对端会忽略自己不认识的名称。本版本使用协议 2.0，不列出任何能力。提供方无需执行守护进程即可检查首行；SSH 提供方还会校验整个打包文件的 SHA-256 摘要。

`node daemon.js serve --stdio` 通过标准输入输出服务一个连接。入口仅接受 `serve --stdio`，可选参数为 `--auth-timeout-ms` 和 `--ripgrep <绝对路径>`，后者指定运行通过 `host.ripgrep` 读取的可执行文件。SSH 和本地提供方均为每个新连接启动全新的守护进程；复用活跃通道时保留同一进程。守护进程没有常驻监听器，也不在连接之间共享状态。

守护进程在 worker 线程池上运行每个连接的函数。一次运行占用一个 worker，并在运行结束时归还，线程池因而增长到该连接的峰值并发数，该并发数受 `maxPending` 限制；被终止的 worker 在退出之前仍计入线程池，这可能使线程池短暂地超出这一上限。关闭连接会结束所有 worker。因此，阻塞自身线程的函数不会延迟其他运行。没有任何代码捕获的异常（例如在定时器回调中抛出的异常）会使其 worker 正在执行的运行失败，如果已结束的运行在该 worker 上留下了待执行的代码，失败的可能是之后的某次运行；在两次运行之间，worker 会把这类异常报告到守护进程的标准错误，并继续服务。在运行期间失败或退出的 worker 只会使该运行失败，随后被停用；找不到空闲 worker 的运行会启动新的 worker。`exec`、其进程组清理和发起端调用都留在守护进程的主线程上。守护进程会丢弃 worker 写入 `process.stdout` 的内容，因为守护进程的标准输出承载协议；直接写入文件描述符 1 的代码（例如通过 `/dev/stdout`）会破坏连接。

每次运行都以 `[source, methods]` 经 JSON 编码后的 SHA-256 哈希指明其定义，定义由函数源码及其发起端方法名称组成；因此，源码相同但处理函数名称不同时，定义也不同。注册表在一个连接的运行中附带定义，直到守护进程应答其中一次运行；守护进程校验收到的每个定义的哈希，将定义保留到连接关闭，并拒绝指明未知哈希的运行。每个 worker 对一个定义的源码只编译一次，并在每次运行时于全新的上下文中对其求值。新连接（包括守护进程退出后打开的连接）会重新接收每个定义。

`auth` 请求开启每个连接。在它成功之前，守护进程只接受该请求（完整发送或分段发送）及其取消；其他任何帧都会关闭连接。该请求给出 host 的协议 `{ major, minor }`、host 对守护进程要求的能力（本版本没有）、host 自身的包版本（供拒绝消息使用），以及该连接的机制与限制。应答给出守护进程的协议与能力清单、它的身份——包版本、Node 版本、平台和产物路径——以及它能强制执行什么。两个方向都会丢弃自己不认识的字段，因此追加字段的发布仍能连接。判定结果对该连接固定：两端都要求协议 `major` 相同且所要求的能力齐备，能力清单读取自握手而不再次询问。无法完成握手的守护进程会以 `EXEC_HOST_PROTOCOL_UNSUPPORTED` 拒绝；注册表以该错误码报告双方的版本与协议、缺失的能力、守护进程的绝对路径以及应采取的动作。

应答还会报告守护进程的 `platform`、其工作目录、其规范主目录以及它能强制执行什么，注册表为连接的整个生命周期缓存这些事实。一次运行的策略在其 worker 存在之前就在守护进程上解析完成；无论那里是否有可用的 runner，在 `read-only` 和 `workspace-write` 下该次运行的每次写入都受其文件围栏约束。受限运行的每个 `exec` 调用由被选中的 runner 包装——Linux 上是 `bwrap`，profile 由 `@deepseek-ai/dsh-util-bwrap` 构建，`dsh-sandbox-local` 也使用它——因此命令在该机器上的受限方式与本机完全一致。每个 `exec` 结果报告 `sandbox`：运行的 `mode`、runner 包装该命令时的 `enforcement`，以及 `denied`——当该命令自身的失败是 runner 拒绝的文件效果时为真。在没有可用 runner 的守护进程上，以及 runner 无法启动命令时，该次 `exec` 会以 `SANDBOX_UNAVAILABLE` 拒绝，绝不退化为不加约束地运行命令。

`transport` 认证机制信任提供方提供的通道。SSH 验证用户和目标机器；本地提供方管理子进程及其管道。调用方必须信任提供方、守护进程文件和执行机器。网络传输必须先认证其通道，才能使用此机制。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

提供方负责发现执行主机、启动和停止守护进程，以及任何维持执行进程存活的机制。注册表负责元数据、连接缓存和通用的对称请求通信端。每个连接均在接受运行前完成认证。每次运行发送定义哈希、定义（仅在连接尚未持有时）和参数；定义包含函数源码及其发起端方法名称，执行进程将这些方法构造为 RPC 调用。在执行进程内部，值通过 `postMessage` 结构化克隆在主线程与 worker 之间传递，错误则以其 `name`、`message` 和字符串 `code` 传递。发起端处理函数同时受其运行及该运行所属连接的作用域约束。

每个帧由 4 字节大端长度和其后的 `node:v8` 编码组成。解码前，接收端读取该编码的 V8 序列化格式版本；若对方版本高于自身支持的版本，接收端会列出两端版本并关闭连接；随后再校验解码出的帧。编码超过 `maxFrameBytes` 的请求、`copy`、结果或错误以多个 `part` 帧传输，每帧携带其请求 id、方向、总大小和一段切片。除消息的最后一段外，每一段携带的数据至少为 1024 字节减去 `part` 帧自身字段所占的字节数。发送方在前一段写出后才将下一段排入队列，因此其他消息的帧会与之交错；接收方按 `maxMessageBytes` 检查总大小，并解码重组后的消息。通信端同时分段发送的消息，大小之和不超过 `maxMessageBytes`；更多的消息按顺序等待，直到之前的消息腾出额度，而单帧即可容纳的消息从不因额度而等待，只排在每条正在传输的消息的一个分段之后。接收方保留的仅部分接收的消息总计不超过 `maxMessageBytes`，对端若同时发送更多，接收方会关闭连接。错误帧携带所抛出错误的 `name`、`message` 和字符串 `code`。

相同格式的 `copy` 帧作为请求发起一次文件复制，携带请求 id、`direction`（`upload` 或 `download`）、远程路径 `path` 和传输选项 `options`；其他帧都不指明复制方向。随后文件字节以 `stream` 帧传输，每帧携带其请求 id、`reply` 标志（标记提供服务的对端发回的字节）和 `data`。发送端使 `data` 不超过 64 KiB，并使编码后的整帧不超过 `maxFrameBytes`；接收端在每一帧到达时即处理该帧，因此文件大小可以超过 `maxMessageBytes`。空的 `data` 结束数据流。在接收端以 `credit` 帧返还额度前，发送端最多可发送 32 帧。属于已结束复制的 `stream` 帧或 `credit` 帧会被忽略。复制使用普通 `result`、`error` 和 `cancel` 帧。当数据流已结束、提供服务的对端已以 `result` 应答，且请求方的文件 I/O 已完成时，复制成功。

请求使用各通信端独立的标识符和取消计数。在任何帧发出之前被取消的请求会立即拒绝并释放其名额。取消已发送的请求会停止发送其剩余分段，并保留其待处理名额直到对端应答。收到取消的对端会丢弃仅部分接收的请求并以错误应答，或者停止发送其应答的剩余分段并改为报告取消。请求方会丢弃该应答的分段，除非该请求像带 `awaitStop` 的运行那样，在取消后仍等待其应答；此时由该应答完成该请求。关闭连接会丢弃所有仅部分接收的消息。无效帧、待处理数量超限或流断连会关闭通信端，并拒绝其待处理工作。无法编码或超过 `maxMessageBytes` 的结果会使对应请求明确失败。新连接启动独立的守护进程；注册表不会重放已发送的运行。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 注册表元数据、定义、连接和发起端调用分发 |
| [`src/types.ts`](src/types.ts) | 执行上下文与传输接口 |
| [`src/handle.ts`](src/handle.ts) | 由提供方管理的品牌类型句柄 |
| [`src/protocol.ts`](src/protocol.ts) | 对称请求通信端、帧拆分和校验 |
| [`src/daemon.ts`](src/daemon.ts) | worker 线程池、定义缓存、`exec` 和进程清理 |
| [`src/sandbox.ts`](src/sandbox.ts) | runner 选择、运行策略解析、`exec` 包装及其拒绝分类 |
| [`src/worker-loop.ts`](src/worker-loop.ts) | worker 线程内的运行求值、定时器和基础实用 API |
| [`src/worker-entry.ts`](src/worker-entry.ts) | TypeScript 源码运行时的 worker 线程入口 |
| [`src/daemon-entry.ts`](src/daemon-entry.ts) | 单个 stdio 连接与守护进程选项 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [执行主机子系统](../../../docs/subsystems/exec-host.zh.md) — 公共服务参考。
- [SSH 提供方](../exec-host-ssh/README.zh.md) — 单个配置的目标机器。
- [SSH 配置提供方](../exec-host-ssh-config/README.zh.md) — 具体的 OpenSSH 别名。
- [本地提供方](../exec-host-local/README.zh.md) — 受管理的本地执行进程。
- [SSH 文件系统与进程提供方](../../ssh/README.zh.md) — 替换整个 Session 的执行提供方。

-----

<a id="model-experience"></a>
## 模型体验

通过调用已定义函数的工具间接影响模型；这些工具负责模型 schema、渲染输出和日志结果。本包产生的拒绝——执行主机无法约束的命令所对应的 `SANDBOX_UNAVAILABLE`，或指名路径、模式和可写根目录的 `SANDBOX_DENIED` 写入——只作为工具为该次调用渲染的失败文本到达模型。本包不增加提示词段落、模型工具或 Session 事件。

#### KV 缓存影响

无；本包不组装或发送模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **`node:vm` 隔离的是全局对象，不是权限。** 函数只能通过 `host.fs` 和 `host.exec` 抵达目标机器，而运行策略恰好围栏这两个面；若代码找到了进入守护进程的其他通道，该通道不受围栏约束。
- **强制执行需要目标机器上有可用的 runner。** 守护进程产物只携带“一个程序加 argv”形式的 runner，因此在 Linux 上用 `bwrap` 约束命令，无法携带 Landlock launcher、macOS profile 或 Windows ACL runner。在其他平台上，或在其 bubblewrap 无法创建 profile 的 Linux 主机上，受限模式下的文件操作仍在文件围栏约束下运行，但每个命令都会以 `SANDBOX_UNAVAILABLE` 失败；`danger-full-access` 在这些机器上正常运行。
- **文件围栏与运行的命令授予的临时区域不同。** 在 `workspace-write` 下，`host.fs` 只能写入策略的 workspace 根目录与额外可写根目录，而受限命令还会得到 bwrap profile 提供的临时 `/tmp`。该围栏是针对运行所指名路径的策略检查，而不是内核边界：命令自身的写入由内核拒绝，读取永不受围栏限制。
- **受限策略在运行时无法放宽。** 升权留给拥有审批的工具：运行的 `host.sandbox` 是只读的，放宽后的重试是以更宽策略发起的新运行。
- **尚无随产品交付的工具或配置使用此能力。** 现有工具继续使用各自当前的文件系统和子进程服务。
- **没有远程进程监管器。** 守护进程使用 Node 标准库 API，只有在观察到连接关闭后才会结束其 worker 和 `exec` 进程组。如果 SSH 没有把网络故障报告给远程守护进程，它们会继续运行；被 `SIGKILL` 终止的守护进程会留下仍在运行的 `exec` 进程组。
- **帧使用 `node:v8` 序列化格式，其版本随 V8 运行时而非 Node.js 版本变化。** 当前 Node 24 和 26 写入格式版本 15，Node 27 与 Electron 43 及更高版本写入 16，版本不同的两端无法连接。每一端在解码前检查版本，并以列出两端格式版本的错误关闭连接。
- **分段消息按顺序发送。** 大小接近 `maxMessageBytes` 的消息会使同一方向上之后所有单帧容纳不下的消息等待，直到该消息发送完毕。
- **定义按连接缓存。** 每个新连接都会重新接收每个定义，其守护进程会保留收到的每个定义，直到连接关闭。没有连接心跳。调用方为停滞的工作提供取消信号；已完成的副作用不会回滚。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

协议测试在标准输入输出上启动守护进程的 TypeScript 源码：`daemonLaunchArgv` 通过绑定到本仓库 tsconfig 的 tsx 钩子启动它，因为纯 Node 子进程会把工作区导入按包 `exports` 解析到尚未构建的 `lib/`。构建产物 `lib/daemon.js` 则在纯 Node 下启动，不带钩子。发布路径冒烟测试启动构建后的独立 `lib/daemon.js` 包。Vitest 覆盖率统计观察不到 worker 线程，因此 `tests/worker-loop.spec.ts` 在测试进程中通过 `MessageChannel` 运行 `runWorker`，守护进程测试和组合测试则使用真实的 worker。

</details>
