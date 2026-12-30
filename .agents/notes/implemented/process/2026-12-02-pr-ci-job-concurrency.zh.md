# Agent Note: PR CI 作业并发上限

Status: implemented

[English](2026-12-02-pr-ci-job-concurrency.md) | 中文

## 问题

PR 检查把相互独立的作业排在为资源规划而非数据依赖引入的串行关系之后。`node-compat` 矩阵一次只允许一条腿，并等待 `publisher-isolated`；两个 publisher smoke 被 `max-parallel: 1` 串行化；`windows-build` 等待 `windows-publisher`。这些依赖都没有向下游作业传递 artifact 或结果。Windows coverage 拆分在该布局下新增第二条分片通道，把计划峰值提高到十七个并增加了排队延迟。[ci-workflow.spec.ts](../../../../scripts/ci-workflow.spec.ts) 拥有计划中的 worker job 峰值，但该守卫不是 GitHub Actions 调度器；GitHub 与 Blacksmith 运行器可用性仍不受仓库控制。

## 决策

[工作流测试](../../../../scripts/ci-workflow.spec.ts)为三个必需的 PR 工作流设置并发作业上限。Linux 使用 Blacksmith 时上限为 23 个，其他 Linux 池为 22 个。Blacksmith 上三个 8 vCPU 的覆盖率作业共使用 24 个 vCPU，原先两个 16 vCPU 的作业共使用 32 个。多用一个作业可以让报表的完成时间接近原先的水平。在两轮配对实验（运行编号 52507425642）中，与两个 8 vCPU 的作业相比，三个作业让报表平均提前 145 秒完成，每份报表的估算费用增加了 0.04 美元。[备用池](2026-07-26-ci-failover-runbook.zh.md)的并发数不变。

第三个基准作业在标准托管运行器上检查[对话样式重算基准](../testing/2026-12-26-transcript-restyle-counts.zh.md)的 macOS 和 Windows 布局。它在构建释放运行器后才启动，使最长的 Linux 作业缩短这两种布局所需的 200 秒。

从 [ci.yml](../../../../.github/workflows/ci.yml) 与 [ci-windows.yml](../../../../.github/workflows/ci-windows.yml) 中移除仅为并发而设的串行关系：

- `publisher-isolated` 设置 `max-parallel: 2`，使 Linux 与 macOS smoke 同时启动。
- `node-compat` 设置 `max-parallel: 2` 且不再依赖 `publisher-isolated`，使两个受支持 Node 版本与其他通道同时启动。
- `windows-build` 不再依赖 `windows-publisher`；必需的 `windows checks passed` 判定仍同时依赖两者。

保留传递产物或决定最终结果的依赖。Linux 消费方需要[构建产物](../../../../docs/development.zh.md#typescript-project-layout)，Python 构建需要计划与 SDK wheel 包，覆盖率报告需要各分片。Windows 最终检查等待发布验证、构建、覆盖率分片、覆盖率报告与原生测试。[编译器决策](2026-11-28-typescript-7-native-compiler.zh.md)说明第二次类型检查的成本。[基准测试要求](../../../../benchmarks/AGENTS.md)独立于并发作业上限。

并发上限按完整验证计算。[草稿拉取请求](../../../../docs/development.zh.md)推迟覆盖率检查、Web 快照测试和 Windows 诊断，减少重复执行的工作。基准测试和 Python 检查仍能及早发现性能和运行时打包问题。GitHub 可能将跳过的作业视为成功，因此草稿的汇总检查不使用 Linux 或 Windows 必需检查的名称。重跑可能只包含失败作业及依赖它们的作业。尝试次数可以允许执行推迟的作业，但不能证明所有作业都已运行。因此，即使草稿重跑过，标记为可供评审仍会触发两个完整工作流。转回草稿时不打断当前运行，以免重复执行未变的工作。

## 考虑过的替代方案

**保留串行依赖，只提高守卫。** 不采用，因为该守卫在运行时不起作用；排队的作业仍会等待独立作业结束。

**删除所有 `needs` 依赖。** 不采用，因为 artifact 与 plan 依赖会传递必需输入；因此只删除了没有数据传递的依赖。

**提高 GitHub 或 Blacksmith 的运行器并发额度。** 这并非仓库状态，也不能消除掩盖独立工作的依赖；运行器池饱和仍需单独由运维处理。

**取消上限守卫。** 不采用，因为该守卫限制共享运行器负载并使工作流拓扑可审查。

## 影响

[会话升级报告](../../../../.github/workflows/session-upgrades.yml)在修改样本集或读取端的 PR 中最多增加一个 Linux 作业。计入该作业后，Linux 使用 Blacksmith 时计划峰值为 24 个，其他 Linux 池为 23 个。一个运行器构建提交的代码并同时回放四个独立用例，报告可以发布失败的升级结果，发布检查无需依赖它。

相互独立的发布、兼容性、构建与 Windows 作业同时启动，检查列表不再等待仅为并发而设的依赖。后续新增作业时必须更新测试中的计算方式与共享资源理由。artifact 消费者、Python plan 与 wheel 阶段、覆盖率报表及必需判定仍保留必要排队。实际运行器可用性造成的排队不会因仓库工作流改动而消失。
