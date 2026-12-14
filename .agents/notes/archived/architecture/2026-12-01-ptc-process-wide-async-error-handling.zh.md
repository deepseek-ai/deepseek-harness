# Agent Note: 进程级 PTC 异步错误处理

Status: implemented
Archived: 2026-12-13

[English](2026-12-01-ptc-process-wide-async-error-handling.md) | 中文

## 问题

Node.js 在遇到未处理的 `unhandledRejection` 和 `uncaughtException` 事件时会终止进程。在保留状态的 PTC 子进程中，`vm-script` 模式下未等待的 rejected Promise 或定时器回调里的未捕获异常（以及 REPL 模式下脱离执行域的 Promise）都会杀死子进程并清空所有保留变量，而子进程本身就是专门用来隔离模型代码的。[保留状态的 PTC scoped REPL](2026-11-09-retained-ptc-scoped-repl.zh.md) 中各求值器独立的 Node domain 只能捕获活跃 REPL domain 内发起的同步回调，无法拦截 `unhandledRejection` 或 `vm-script` 的定时器回调。

## 决策

在[子进程运行器](../../../../packages/ptc-runtime/ptc-runtime-node/src/process.ts)的 PTC 子进程循环中统一订阅 `process.on('unhandledRejection')` 与 `process.on('uncaughtException')`，取代[保留状态的 PTC scoped REPL](2026-11-09-retained-ptc-scoped-repl.zh.md) 中早先对进程级处理器的否决：

1. 当存在活跃求值时（已由自身活跃 `node:domain` 拦截的 REPL 求值器除外），以 `exception` 结果结算当前求值，并保持子进程及其保留状态存活。
2. 当没有活跃求值，或 `reusable: true` 的求值（`vm-script`）已经完成时，将格式化后的错误（按 `connection.log` 线缆字节预算截断）写入缓冲，并在下一次 `run()` 开始时作为 `[background async error]` 日志输出。
3. 当非可复用（`retainsState: false`）的求值已经完成时（`scoped-repl` 和 `repl`），忽略该迟到错误，避免上一轮已结束调用的后台定时器污染后续独立轮次。

## 考虑过的替代方案

**允许未处理的异步错误直接崩溃子进程。** 这能对子进程自身运行时代码保持严格的快速失败，但只要模型代码漏掉 `await` 或在 `setTimeout` 回调中抛错，就会销毁所有保留状态。

**仅依赖每次求值的 `node:domain`。** `node:domain` 无法拦截 `unhandledRejection` 事件，且 `vm-script` 求值不使用 domain。

## 影响

模型代码引发的未捕获异步错误不再终止保留状态的 PTC 子进程或清空保留变量。其代价是：子进程运行器自身代码产生的异步错误同样会被进程级处理器拦截，并作为调用异常或后台异步错误报告给模型，而不再直接使 worker 进程崩溃。
