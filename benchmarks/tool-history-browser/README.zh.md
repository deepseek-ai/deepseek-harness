# 工具历史浏览器基准

[English](README.md) | 中文

[tool-history.bench.ts](tool-history.bench.ts) 中的必需 Chromium 用例打开一个包含 1,920 个工具结果的 120 轮合成会话，加载全部更早分页，并在此期间对 Cordis 产生的 JavaScript 堆分配进行采样。随产品发布的 Web 测试脚手架提供隔离的 home、持久化和回环监听；Chromium 加载已构建的 Web 产物。

## 运行

`pnpm run test:bench` 先构建库、worker 和 Web 产物，再运行串行基准清单。产物已构建时，可通过 `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/tool-history-browser` 只运行本目录。导出了 `NODE_USE_ENV_PROXY` 的 shell 需要先取消它，这是[测试代理设置](../../scripts/test-proxy-environment.ts)的要求。

## 测量

两个全新的浏览器进程和脚手架环境各产生一个样本。Chromium 的 sampling heap profiler 在以下三个区间内平均每 4 KiB 记录一次分配，其中包括在 profile 停止前已被垃圾回收释放的对象：

- **启动：** 从页面导航开始，到会话列表出现为止。
- **打开：** 从真实鼠标点击该会话开始，到其最后一轮和输入框可见为止，再加两个动画帧。
- **分页：** 从第一次点击 `Load earlier` 开始，到全部 120 轮都已挂载为止，每一页之后都再加两个动画帧。

某次采样分配的最近脚本帧如果经 Web shell bundle 的 source map 映射到 `vendor/cordis/`，该分配就计入 Cordis；Cordis 打包在 shell 中。`Error` 构造函数等内置帧归入调用它的脚本帧所属的类别。

- **预算：** 每个样本中，打开与分页两个区间在 Cordis 中的分配合计不得超过 64 MiB。健康样本分配约 38 MiB。每个工具行各注册一次 Cordis 监听器时，分配量约为 121 MiB；如果每次代理读取还会捕获栈，则约为 199 MiB。
- **负载检查：** 分页结束时，全部 1,920 个工具行都必须已渲染。
- **归因检查：** 启动区间归入 Cordis 的分配至少为 1 MiB。低于该值说明栈帧没有被映射，预算会在没有测到任何内容的情况下通过。
- **诊断：** 每个样本输出各区间的分配总量和 Cordis 分配量。不为任何墙钟终点设置预算。

每轮包含一条用户消息、四个步骤（每个步骤包含四个工具调用及其结果：bash、read、grep 和一个通用工具）和一条文本回答。内容不来自任何模型、工具、外部网络、录制会话或私有 Harness home。[决策记录](../../.agents/notes/implemented/testing/2026-12-01-tool-row-cordis-allocation-budget.zh.md)负责说明负载选择、校准、备选方案和排除项。
