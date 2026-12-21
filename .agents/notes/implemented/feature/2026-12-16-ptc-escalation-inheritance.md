# Agent Note: PTC Escalation Inheritance and Inner Schema Omission

Status: implemented

English | [中文](2026-12-16-ptc-escalation-inheritance.zh.md)

## Problem

In the [initial PTC decision](2026-06-15-ptc.md), `run_code` escalations applied only to the outer Node program while nested tool dispatches kept independent registry policy and per-call approval. Under a confined runtime (`runtime.sandboxMode !== undefined`), emitting `sandbox_permissions` and `justification` on every inner SDK tool bloated the `tools:sdk` schema and caused models to request duplicate per-call approvals inside an already-escalated program.

## Decision

1. **Omit canonical inner escalation fields under confined runtimes.** `omitSandboxParameters` in `packages/core/tool-registry-ptc/src/ts-types.ts` strips `sandbox_permissions` and `justification` from both `renderSdk` and runtime binding schemas when both fields deeply match `ESCALATION_SCHEMA_FIELDS` from `@deepseek-ai/dsh-sandbox`, leaving external tools with same-named business parameters untouched and preserving inner schemas when `runtime.sandboxMode === undefined`.
2. **Propagate outer escalation via `exec.parent.token`.** `SandboxPolicyService.registerExecutionMode(token, mode)` records transient execution-scoped overrides on `exec.token` for the duration of the `run_code` call. Inheriting leaf tools (`tool-bash`, `tool-pwsh`, `tool-fs`, `tool-str-replace-editor`) and nested `createRunCodeTransport` entries forward `exec.parent.token` to `sandboxPolicy.resolve()`, while non-inheriting tools and unconfined nested PTC runtimes retain their own policy.
3. **Keep local runtimes isolated on remote `exec.host` escalations.** When `exec.host` targets a remote execution host, `approveEscalation` names that host and directory, the local `PtcRuntime` stays at the session's standing `sessionPolicy` (retaining `stateOwner`), local sandbox denials emit remote-scope guidance instead of suggesting `run_code` re-escalation, and only remote-bound child tools inherit the escalated mode. If a nested PTC entry (`exec.parent !== undefined`) shares an already-active `(Agent, provider)` persistent runtime (tracked per `exec.token` via the `Agent`-owned `[activePtcRuntimes]` symbol map and cleaned up per token on settlement), the nested call falls back to a temporary process (`stateOwner = undefined`) with a notice in its nested result / `Error.message` (inspectable via `inspect()`) instead of hitting `PTC_RUNTIME_CONFLICT`, while the outer call retains its environment.
4. **Background jobs keep launch-time policy.** Nested `bash`/`pwsh` background jobs or timeout-promoted jobs retain the policy resolved at launch until exit or stop, matching `sandbox-policy` and `tool-bash` semantics.

## Alternatives considered

- **Keep independent per-call approvals inside `run_code`.** Rejected because it forces duplicate approvals and inflates `tools:sdk` schemas on every confined step.
- **Require every `ToolDefinition` to declare a custom flag or use a global `WeakSet` registry.** Rejected because canonical `ESCALATION_SCHEMA_FIELDS` equality achieves exact detection without modifying `ToolDefinition` or adding hidden global state.

## Consequences

- Supersedes the independent-nested-policy and trust-posture rules in [the initial PTC decision](2026-06-15-ptc.md).
- Unlike the rejected per-tool result deferral in [the typed tool-return decision](2026-07-20-ptc-typed-tool-returns.md), which would have coupled leaf tools to PTC presentation and output-projection internals, leaf sandboxed tools only forward `exec.parent.token` to `sandboxPolicy.resolve()` while PTC retains schema omission, execution-token registration, and output projection.
