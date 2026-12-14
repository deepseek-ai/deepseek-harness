# Agent Note: Share one-shot command execution between Bash and PowerShell

Status: proposed

English | [中文](2026-12-14-share-local-shell-execution.zh.md)

## Problem

The two local shell providers implement the same deadlines, output cursors, spill limits and child settlement. A cancellation fix has to reach two copies. If one falls behind, the same timeout can report a command failure on one platform and a cancellation on another.

## Proposal

Give [executeLocalCommand](../../../../packages/shell/shell-local/src/local.ts) the lifetime of a single command, including asynchronous preparation under the caller’s deadline. Keep the provider-managed process range with `ctx.subprocess`. Both plugins build their schemas from the same [working directory and budget fields](../../../../packages/shell/shell-local/src/index.ts). PowerShell adds its own `pwshPath`. Each plugin still chooses the executable, command arguments and terminal environment. Their sandbox subclasses still prepare confined arguments and classify denials.

The [local provider base](../../../../packages/shell/shell-local/README.md) owns the Schemastery and timeout dependencies. Plugins that only read command results or supply a different executor can still import `dsh-shell` alone. This costs one additional package to publish.

The prototype stops at the process handle. The `bash` and `pwsh` tools still own job admission, foreground promotion and rendering. A later change can share those operations after checking Bash’s remote job path. Persistent terminals have a different owner and teardown point.

## Alternatives considered

**Export a local executor subpath from the service definition.** This avoids eager loading at the root entry but still requires the timeout peer for every consumer of the package.

**Make PowerShell inherit the Bash provider.** This would give Windows compositions a Bash dependency and make Bash defaults available to PowerShell by accident.

**Merge the tools.** A single tool name leaves the model guessing which command grammar, paths and quoting rules the host accepts.

## Acceptance criteria

- Run both local and sandbox provider suites. Compare command argument boundaries, Unicode output, per-stream limits, incremental reads, timeout versus caller abort, and provider failure.
- Confirm cancellation during preparation cannot start a late command. A background child must survive executor reload and exit on subprocess disposal.
- Exercise real PowerShell on Windows and real Bash on POSIX before release.

## Risks

An error in the shared implementation affects both dialects. PowerShell needs its encoding preamble and must omit the Bash `TERM` override. Captured spawn arguments can check these choices on any platform, but only a real Windows process exercises native argument parsing and output decoding.
