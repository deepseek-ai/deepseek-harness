# 历史图片基准

[English](README.md) | 中文

[historical-image.bench.client.ts](historical-image.bench.client.ts) 测量生产 Client 的 `Session.readAttachment()` 把 Host 返回的 base64 文本转换为图片字节的耗时；用户打开历史中含图片的会话时，Web GUI 会对每张图片执行这一步。编译后的私有适配器构造 `Session`，其 Remote 桩只响应 `session.attachment`。负载是固定种子生成的 xorshift32 字节，按 Host 编码已存储图片的方式编码。每种尺寸由一个纯 Node worker 运行两个预热样本和九个计时样本，每个样本使用新的会话和新的负载字符串。预算作用于最小值，因为更慢的解码器会拖慢每个样本，而共享 runner 上的调度延迟只拖慢部分样本；日志报告全部样本、最小值和中位数、运行时提供的解码器以及峰值 RSS，报告页记录最小值及其进程 CPU 时间。

运行时提供 `Uint8Array.fromBase64` 时，`base64ToBytes` 使用它，否则使用 `atob` 加按下标的循环；CI 使用的 Node 24 没有 `fromBase64`。参考预期 1 MiB 为 4 ms、4 MiB 为 12 ms，描述的是 `atob` 路径；共享的 2× CI 时间倍率与 1.25× 余量得到 10 ms 和 30 ms。用 `Uint8Array.from` 逐字符映射 `atob` 结果的解码方式两个预算都不通过。

先运行 `pnpm run build:bench` 构建，再运行 `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/historical-image`。计时区间不包括传输、Host 读取、Blob URL，以及浏览器中的图片解码和绘制。[已归档的历史图片解码记录](../../.agents/notes/archived/testing/2026-12-01-historical-image-base64-decoding.md)记录了校准与替代方案。
