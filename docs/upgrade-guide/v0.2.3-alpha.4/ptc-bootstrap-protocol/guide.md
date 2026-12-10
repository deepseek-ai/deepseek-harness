---
kind: upgrade-guide
description: "Custom Node PTC bootstraps configured via launch.bootstrapPath must upgrade from protocol 5 to protocol 6."
---

# PTC bootstrap protocol 6

English | [中文](guide.zh.md)

## Change

`PROGRAM_PROTOCOL_VERSION` in `@deepseek-ai/dsh-ptc-runtime-node` changes from `5` to `6` to carry the optional `disableNodeApi?: boolean` field on `ProgramBootData`. `ProgramWorker` rejects bootstraps announcing protocol `5` or earlier with `bootstrap protocol mismatch; upgrade launch.bootstrapPath with the host` before dispatching program code. The bootstrap bundled with the host updates automatically; standalone bootstraps (including custom `launch.bootstrapPath` scripts and separately installed SSH helper executables) do not update with the host and must be replaced with matching protocol-6 artifacts.

## Migration

1. If you configure `launch.bootstrapPath`, redeploy the matching `@deepseek-ai/dsh-ptc-runtime-node` bootstrap (`lib/process.js` or `lib/persistent-process.js`) and its dependencies in that execution environment.
2. If you use a separately installed SSH helper executable (`dsh-ssh`), rebuild and reinstall the helper from the matching version so its embedded `@deepseek-ai/dsh-ptc-runtime-node/process` bootstrap announces protocol `6`.
3. If you maintain a custom protocol implementation, accept `disableNodeApi?: boolean` on `ProgramBootData` and announce protocol `6` in `ready(version)`.
4. Run a PTC program with the updated deployment and confirm it starts without a `bootstrap protocol mismatch` error.
