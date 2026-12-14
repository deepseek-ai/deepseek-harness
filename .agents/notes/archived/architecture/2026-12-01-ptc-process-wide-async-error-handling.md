# Agent Note: Process-wide PTC async error handling

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-ptc-process-wide-async-error-handling.zh.md)

## Problem

Node.js terminates the process on unhandled `unhandledRejection` and `uncaughtException` events. In a retained PTC child process, an unawaited rejected Promise or an uncaught timer callback exception in `vm-script` mode (or on a detached Promise in REPL modes) kills the child process and discards all retained variables, even though the child process exists solely to isolate model code. Per-evaluator Node domains in [retained PTC scoped REPL](2026-11-09-retained-ptc-scoped-repl.md) only cover synchronous-originated callbacks inside an active REPL domain and do not catch `unhandledRejection` or `vm-script` timer callbacks.

## Decision

Subscribe to `process.on('unhandledRejection')` and `process.on('uncaughtException')` inside the PTC child loop in [the child process runner](../../../../packages/ptc-runtime/ptc-runtime-node/src/process.ts), superseding the earlier rejection of process-wide handlers in [retained PTC scoped REPL](2026-11-09-retained-ptc-scoped-repl.md):

1. When an evaluation is active (excluding REPL evaluators whose active `node:domain` already intercepts the error), settle the active evaluation with an `exception` result and keep the child process and its retained state alive.
2. When no evaluation is active, or when a `reusable: true` evaluation (`vm-script`) has already completed, buffer the formatted error (bounded to the `connection.log` wire byte budget) and emit it as `[background async error]` logs at the start of the next `run()`.
3. When a non-reusable (`retainsState: false`) evaluation has already completed (`scoped-repl` and `repl`), ignore the late error so an independent later turn is not polluted by an earlier completed turn's background timer.

## Alternatives considered

**Letting unhandled async errors crash the child process.** This preserves strict fail-fast behavior for child runtime code, but destroys retained user state whenever model code forgets to `await` a Promise or throws in a `setTimeout` callback.

**Relying solely on `node:domain` per evaluation.** `node:domain` does not intercept `unhandledRejection` events and is not used by `vm-script` evaluations.

## Consequences

Uncaught asynchronous errors from model code no longer terminate retained PTC child processes or discard retained variables. The tradeoff is that asynchronous errors originating in the child runner's own code are also intercepted by the process-wide handlers and reported to the model as call exceptions or background async errors instead of crashing the worker process.
