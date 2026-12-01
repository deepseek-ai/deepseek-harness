---
kind: upgrade-guide
description: "Custom Node PTC bootstraps configured via launch.bootstrapPath must upgrade from protocol 5 to protocol 6."
---

# PTC bootstrap protocol 6

English | [中文](guide.zh.md)

## Change

`PROGRAM_PROTOCOL_VERSION` in `@deepseek-ai/dsh-ptc-runtime-node` changes from `5` to `6` to carry the optional `disableNodeApi?: boolean` field on `ProgramBootData`. `ProgramWorker` rejects bootstraps announcing protocol `5` or earlier with `bootstrap protocol mismatch; upgrade launch.bootstrapPath with the host` before dispatching program code. Bundled local and embedded bootstraps update with the host.

## Migration

1. If you configure `launch.bootstrapPath` (including remote SSH `node-script` deployments), redeploy the matching `@deepseek-ai/dsh-ptc-runtime-node` bootstrap (`lib/process.js` or `lib/persistent-process.js`) and its dependencies in that execution environment.
2. If you maintain a custom protocol implementation, accept `disableNodeApi?: boolean` on `ProgramBootData` and announce protocol `6` in `ready(version)`.
3. Run a PTC program with the updated deployment and confirm it starts without a `bootstrap protocol mismatch` error.
