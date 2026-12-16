# Agent Note: PTC 提权继承与内层沙箱参数省略

Status: implemented

[English](2026-12-16-ptc-escalation-inheritance.md) | 中文

## Problem

在[初版 PTC 决策](2026-06-15-ptc.zh.md)中，`run_code` 的沙箱提权仅作用于外层 Node 程序，程序内的嵌套工具调用保留各自的注册表策略与逐次审批路径。在受限运行时（`runtime.sandboxMode !== undefined`）下，为每个内层 SDK 工具重复声明 `sandbox_permissions` 与 `justification` 会膨胀 `tools:sdk` schema，并导致模型在已提权的程序内重复触发逐次审批。

## Decision

1. **受限运行时下省略规范的内层提权字段。** `packages/core/tool-registry-ptc/src/ts-types.ts` 中的 `omitSandboxParameters` 仅当内层工具的 `sandbox_permissions` 与 `justification` 与 `@deepseek-ai/dsh-sandbox` 的 `ESCALATION_SCHEMA_FIELDS` 深度匹配时，在 `renderSdk` 与运行期绑定投影中省略这两个字段；外部工具的同名业务字段保持原样，且 `runtime.sandboxMode === undefined` 时保留内层字段。
2. **通过 `exec.parent.token` 传播外层提权。** `SandboxPolicyService.registerExecutionMode(token, mode)` 在 `run_code` 执行期间为 `exec.token` 登记临时、不持久化的执行期模式覆盖。继承父级提权的叶子工具（`tool-bash`、`tool-pwsh`、`tool-fs`、`tool-str-replace-editor`）与嵌套 `createRunCodeTransport` 入口在 `sandboxPolicy.resolve()` 中转发 `exec.parent.token`，不继承权限的工具与未受限嵌套运行时保留各自策略。
3. **远程 `exec.host` 提权保持本地运行时隔离。** 当 `exec.host` 绑定远程执行主机时，`approveEscalation` 在审批与审计中写明目标主机及目录，本地 `PtcRuntime` 仍保持不含 `parent` 的会话常驻 `sessionPolicy`（并保留 `stateOwner`），仅绑定的远端嵌套工具继承提权模式。
4. **后台任务保留启动时策略。** 嵌套 `bash`/`pwsh` 的 `run_in_background` 或超时晋升后台任务保留启动时解析的策略，直到任务退出或被停止，与 `sandbox-policy` 及 `tool-bash` 既有语义一致。

## Alternatives considered

- **在 `run_code` 内继续保留独立的逐次工具审批。** 否决，因为这会导致模型在已提权程序内重复触发审批弹窗并膨胀 `tools:sdk` schema。
- **在 `ToolDefinition` 上新增字段或引入全局 `WeakSet` 注册表。** 否决，因为直接匹配规范的 `ESCALATION_SCHEMA_FIELDS` 即可在不修改 `ToolDefinition`、不引入隐式全局状态的前提下精确识别沙箱参数。

## Consequences

- 取代[初版 PTC 决策](2026-06-15-ptc.zh.md)中关于嵌套工具策略独立与信任姿态的相关规则。
- 四个沙箱化叶子工具包在解析策略时需显式转发 `exec.parent.token`，以此换取单次外层审批覆盖整段程序的体验。
