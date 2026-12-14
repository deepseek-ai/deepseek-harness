# Agent Note: 历史图片的 base64 解码及其性能门禁

Status: implemented
Archived: 2026-12-13

[English](2026-12-01-historical-image-base64-decoding.md) | 中文

## 问题

用户打开历史中含图片的会话时，Web GUI 通过 [api-session-controller](../../../../packages/api/session-controller/README.zh.md) 的 `Session.readAttachment()` 读取每张图片。Host 以 base64 文本返回已存储的字节。用 `atob` 和 `Uint8Array.from(binary, char => char.charCodeAt(0))` 解码这段文本时，后者经字符串迭代器对每个字节调用一次映射函数。Issue #9438 在浏览器中测得这种解码处理 1 MB 图片需 44 ms、4 MB 图片需 178 ms，而 `Uint8Array.fromBase64` 只需 0.15 ms。[ui-conversation](../../../../packages/client/ui-conversation/README.zh.md) 的历史图片缓存在构造 Blob 之前再复制一次字节，又多遍历一次。

## 决策

[dsh-util-crypto](../../../../packages/util/crypto/README.zh.md) 的 `base64ToBytes` 在运行时提供 `Uint8Array.fromBase64` 时使用它，否则用 `atob` 加按下标的循环填充预先分配的 `Uint8Array`。两条路径接受相同的宽松 base64 语法，遇到非法输入都抛出错误。单元测试用 `bytesToBase64` 往返和非法输入检查 `atob` 路径，并检查运行时提供 `fromBase64` 时使用它。逐字节比较两条路径（包括非法输入）的测试只在运行时提供 `fromBase64` 时运行，因此 Node 24 会跳过它。Client 的 TypeScript 库仍为 ES2024，因此由一个本地类型守卫只声明 `fromBase64`。`readAttachment` 返回 `Uint8Array<ArrayBuffer>`，缓存把这个视图直接传给 `Blob`，无需复制。

### 性能门禁

[benchmarks/historical-image](../../../../benchmarks/historical-image/README.zh.md) 在必需的基准测试流水线中运行。

| 项 | 内容 |
|---|---|
| 工作负载 | 一张 1 MiB 和一张 4 MiB 的图片，内容为 xorshift32 字节。每个样本推进种子，任意两个样本解码的字符串都不同。worker 用 `Buffer.toString('base64')` 编码这些字节，与 Host 的 `session.attachment` 处理函数一致。不使用录制的图片或用户材料 |
| 入口 | 编译后的 worker 通过私有适配器构造生产 Client `Session`，因为 `/client` 导出只把 `Session` 声明为类型。Remote 桩响应 `session.attachment`，这是 `readAttachment` 唯一的调用 |
| 计时 | 区间覆盖 `await session.readAttachment(ref)`：已完成的 Remote 结果、解码和结果对象。负载生成、编码、会话构造和释放都在区间外。两个预热样本之后是九个计时样本，每个样本使用新的会话和新的负载字符串。进程 CPU 时间覆盖同一区间。预算作用于最小值；日志列出全部样本、最小值和中位数，以及运行时提供的解码器 |
| 内存 | 整个进程的峰值 RSS 通过 `recordPeakMemory` 写入报告；不设内存预算 |
| 解码器 | 运行时提供 `fromBase64` 时使用它；CI 使用的 Node 24 走 `atob`。预算描述 `atob` 路径 |
| 排除 | 传输与 Host 读取、Blob 与对象 URL 的创建，以及浏览器中的图片解码、布局和绘制 |

## 校准

测量在一台 15 核 Apple M5 Pro（macOS）上进行，其他工作使负载均值保持在 44–55。每格是九个样本的最小值和中位数，单位为毫秒。标注“门禁”的行来自 Vitest 基准；`--no-js-base-64` 一行和第二个映射最小值来自直接运行构建后的 worker。映射各行构建 worker 时，`readAttachment` 用该映射代替 `base64ToBytes`。Node 24.23.0 是 CI 使用的主版本，没有 `fromBase64`。

| 解码器 | 运行时 | 1 MiB | 4 MiB |
|---|---|---:|---:|
| `base64ToBytes`，`fromBase64`（门禁） | Node 26.5.0 | 0.32 / 0.37 | 0.62 / 0.95 |
| `base64ToBytes`，`atob` | Node 26.5.0，`--no-js-base-64` | 1.34 / 1.49 | 4.99 / 17.58 |
| `base64ToBytes`，`atob`（门禁） | Node 24.23.0 | 1.58 / 2.18 | 5.67 / 7.58 |
| `Uint8Array.from` 映射，最小值 | Node 26.5.0 | 56.19（门禁），43.71 | 420.17（门禁），611.24 |
| `Uint8Array.from` 映射，最小值 | Node 24.23.0 | 45.64（门禁），178.41 | 346.60（门禁），682.51 |

映射的门禁样本处理每张 1 MiB 图片约耗 40–60 ms 进程 CPU 时间，每张 4 MiB 图片约 180–230 ms；在这样的负载下墙钟时间更长。`base64ToBytes` 在 Node 24 上的一次运行中有两个 4 MiB 样本分别为 139 ms 和 128 ms，而 CPU 时间各约 6 ms。这类调度延迟会改变中位数而不改变最小值，因此预算使用最小值。

4 ms 和 12 ms 的参考预期分别约为 Node 24 `atob` 最小值的 2.5× 和 2.1×。这一余量覆盖 M4 Pro 校准配置较低的 CPU 分数（4547，M5 配置为 6341），以及不同 Node 版本之间 `atob` 的差异。共享的 2× CI 倍率与 1.25× 余量得到 10 ms 和 30 ms。映射的门禁最小值分别是预算的 4.5× 和 11×，预算分别是 `base64ToBytes` 的 `atob` 最小值的 6.3× 和 5.3×。这些测量用于校准预算，不是托管 CI 的运行结果。

## 考虑过的替代方案

- **把 Client 库提升到 ESNext。** 否决：每个 Client 包都会看到全部 ESNext 声明，而 Node 24 和较旧的浏览器仍然没有 `fromBase64`。本地守卫让声明留在做运行时判断的位置。
- **始终使用按下标的循环。** Issue #9438 测得该循环在浏览器中约 1.2 ms/MB，而 `fromBase64` 处理 1 MB 只需 0.15 ms；循环只作为回退路径保留。
- **`Buffer.from(text, 'base64')`。** 只能在 Node 中使用；Client 运行在浏览器中。
- **Remote 调用改为发送字节而非 base64。** 这样可以省去解码，但会改变 `session.attachment` 的线上格式，而本决策保留该格式。
- **通过浏览器工作流脚手架测量。** 传输、Host 读取和渲染的耗时远大于几毫秒的解码，波动也更大；专用 worker 只对解码计时。
- **每个样本使用一个新进程。** 启动 worker 需要数百毫秒，而解码只需 1–6 ms，每种尺寸九个进程会增加数秒，计时区间却不变。进程内的样本已经使用新的会话和新的负载字符串。
- **按解码器分别设预算。** 使用哪个解码器取决于运行时而非源码。每种尺寸一个经审查的预算，并按较慢的 `atob` 路径校准，无论哪个解码器运行都适用，且仍然拒绝逐字符映射。

## 后果

- 解码不调用逐字节回调：提供 `fromBase64` 的运行时直接用原生解码，其他运行时支付一次 `atob` 和一次线性循环。
- CI 门禁测量 `atob` 路径。只发生在 `fromBase64` 分支的回归在 Node 24 上不会暴露，但重新引入逐字符映射会在两条路径上都失败。
- 该用例在串行基准阶段运行。它的预算为 10 ms 和 30 ms，同时运行的其他用例持续占用 CPU 会拖慢每个样本，而最小值无法吸收这种影响。它增加约一秒。
