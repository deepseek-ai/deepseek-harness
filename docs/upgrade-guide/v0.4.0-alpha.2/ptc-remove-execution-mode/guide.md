---
kind: upgrade-guide
description: "@deepseek-ai/dsh-ptc-runtime-node removes executionMode, scriptPersistence, replScoped, and ./configuration; CuaAccess drops ptcConfiguration().writable and dynamic persistence enablement."
---

# Node PTC runtime mode convergence

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-ptc-runtime-node` now always executes programs with the strict `scoped-repl` evaluator (`retainsState: true`). The `executionMode`, `scriptPersistence`, and `replScoped` configuration keys—whose non-default values are rejected by `NodeConfig` and `CuaConfig`, while former defaults (`executionMode: 'persistent-in-memory'`, `scriptPersistence: false`, `replScoped: true`) are accepted as no-ops—and `@deepseek-ai/dsh-ptc-runtime-node/configuration` (`resolvePersistentExecution`) are removed. Cross-call state retention depends on `stateOwner` in `PtcRunRequest`: `run_code` passes the Agent on standing-policy calls (retaining one process per live owner, 512 MiB default V8 heap, no idle expiration), while one-time sandbox escalations and standing-policy nested calls under a shared active PTC runtime omit `stateOwner` and use a temporary process without inheriting retained outer variables.

Syntax and semantics change for non-default profiles: `per-call` previously ran async function bodies with top-level `return` (now rejected under `scoped-repl`); `vm-script` ran non-strict script statements; `replScoped: false` ran non-strict Node REPL with `_` and `_error`. In `@deepseek-ai/dsh-cua`, `CuaAccess.ptcConfiguration()` now returns `{ persistent }` without `writable`, and `enablePersistentPtc()` rejects when `ptcRuntime` is missing or non-persistent instead of editing profile config.

## Migration

1. Remove `executionMode`, `scriptPersistence`, and `replScoped` from `@deepseek-ai/dsh-ptc-runtime-node` and `@deepseek-ai/dsh-cua` (`standaloneRunCode.runtime`) entries in `cordis.yml`, patches, and overlays.
2. Remove imports from `@deepseek-ai/dsh-ptc-runtime-node/configuration`; check `runtime.retainsState` and whether `stateOwner` is supplied instead of calling `resolvePersistentExecution`.
3. Update `@deepseek-ai/dsh-cua` Remote consumers of `CuaAccess` not to read `ptcConfiguration().writable` or rely on `enablePersistentPtc()` to mutate profile config.
4. Rewrite `run_code` programs or fixtures from `per-call` profiles that use top-level `return`, and adapt any `vm-script` or `replScoped: false` code that relied on non-strict globals or `_`/`_error`.
5. Load the profile and run a `run_code` call to confirm config validation passes and `scoped-repl` execution succeeds.
