# 活跃 Assistant 重连基准

[English](README.md) | 中文

[reconnect.bench.client.ts](reconnect.bench.client.ts) 测量重连携带一个包含 100,000 个 delta、尚未完成的 reasoning 前缀时，生产 Client 的折叠成本。编译后的私有适配器调用 `ClientAssistantStream.replace()`，不增加产品导出。三个全新的纯 Node worker 在计时前合成紧凑基线；替换时间与强制 GC 后的保留堆分别执行中位数预算检查。下一个稠密序号的实时 frame 仍须被接受。50 ms 参考机器预期使用共享的 2× CI 时间倍率与 1.25× 余量，得到 125 ms 上限；保留 heap 预算仍为 30 MiB，不应用时间倍率。实测样本和合成回归对照使用与 worker 判定相同的时间断言。

通过 `pnpm run build:bench` 构建，再在 `vitest.bench.config.ts` 中选择 `benchmarks/active-stream-reconnect`。这项针对 Node 的工作负载既不构建也不测量浏览器渲染。[已归档的前端性能预算记录](../../.agents/notes/archived/testing/2026-09-06-frontend-performance-budgets.md)记录了校准与排除项。
