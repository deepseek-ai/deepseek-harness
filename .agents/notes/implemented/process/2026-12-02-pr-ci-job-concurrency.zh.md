# Agent Note: PR CI 作业并发上限

Status: implemented

[English](2026-12-02-pr-ci-job-concurrency.md) | 中文

## 问题

PR 检查把相互独立的作业排在为资源规划而非数据依赖引入的串行关系之后。`node-compat` 矩阵一次只允许一条腿，并等待 `publisher-isolated`；两个 publisher smoke 被 `max-parallel: 1` 串行化；`windows-build` 等待 `windows-publisher`。这些依赖都没有向下游作业传递 artifact 或结果。Windows coverage 拆分在该布局下新增第二条分片通道，把计划峰值提高到十七个并增加了排队延迟。[ci-workflow.spec.ts](../../../../scripts/ci-workflow.spec.ts) 拥有计划中的 worker job 峰值，但该守卫不是 GitHub Actions 调度器；GitHub 与 Blacksmith 运行器可用性仍不受仓库控制。

## 决策

[ci-workflow.spec.ts](../../../../scripts/ci-workflow.spec.ts) 中的计划峰值从十七个 worker job 提高到二十一个。该上限按现有阶段模型计入两个 publisher smoke、两条 compatibility 腿，以及和 Windows publisher smoke 并行的 Windows build。

从 [ci.yml](../../../../.github/workflows/ci.yml) 与 [ci-windows.yml](../../../../.github/workflows/ci-windows.yml) 中移除仅为并发而设的串行关系：

- `publisher-isolated` 设置 `max-parallel: 2`，使 Linux 与 macOS smoke 同时启动。
- `node-compat` 设置 `max-parallel: 2` 且不再依赖 `publisher-isolated`，使两个受支持 Node 版本与其他通道同时启动。
- `windows-build` 不再依赖 `windows-publisher`；必需的 `windows checks passed` 判定仍同时依赖两者。

数据依赖保留：Linux artifact 消费者等待 `build`；Python runtime 构建等待 `plan` 与 `sdk-wheel`；覆盖率报表等待其分片；Windows 判定等待 publisher、build 与原生测试。必需判定仍要求 publisher 与 compatibility 作业。本 note 负责当前 worker job 上限；[PR artifact typechecks note](2026-10-05-pr-artifact-typechecks.zh.md)记录早先上限，并继续为其 artifact 构建决策生效；[TypeScript 7 compiler note](2026-11-28-typescript-7-native-compiler.zh.md)记录中间的十六个作业峰值；[内存受限基准测试 note](../testing/2026-10-07-memory-limited-benchmarks.zh.md)改为引用本上限，而不是过期数字。

## 考虑过的替代方案

**保留串行依赖，只提高守卫。** 不采用，因为该守卫在运行时不起作用；排队的作业仍会等待独立作业结束。

**删除所有 `needs` 依赖。** 不采用，因为 artifact 与 plan 依赖会传递必需输入；因此只删除了没有数据传递的依赖。

**提高 GitHub 或 Blacksmith 的运行器并发额度。** 这并非仓库状态，也不能消除掩盖独立工作的依赖；运行器池饱和仍需单独由运维处理。

**取消上限守卫。** 不采用，因为该守卫限制共享运行器负载并使工作流拓扑可审查；新的计划最大值为二十一。

## 影响

相互独立的发布、兼容性、构建与 Windows 作业同时启动，检查列表不再等待仅为并发而设的依赖。声明的最大活跃 worker job 提高到二十一个，后续新增必须更新 spec 公式与共享资源理由。artifact 消费者、Python plan 与 wheel 阶段、覆盖率报表及必需判定仍保留必要排队。实际运行器可用性造成的排队不会因仓库工作流改动而消失。
