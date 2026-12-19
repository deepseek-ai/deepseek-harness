# Agent Note: Share one-shot command execution between Bash and PowerShell

Status: implemented

English | [中文](2026-12-14-share-local-shell-execution.zh.md)

## Problem

Bash and PowerShell need the same rules for starting and stopping a command. Separate implementations can disagree about whether a caller cancelled the command, a deadline expired or the process failed.

## Decision

[LocalShellExecutor](../../../../packages/shell/shell-local/src/index.ts) resolves a request and supplies the subprocess settings. Both providers use its configuration fields. Each selects its executable, arguments and environment. PowerShell alone resolves `pwshPath` and sets UTF-8 output. Sandbox subclasses prepare confined arguments and classify denials.

[LocalShellExecutor.executeArgv](../../../../packages/shell/shell-local/src/index.ts) owns one command through settlement. A single deadline covers asynchronous preparation and execution when `onExpiry` is `'kill'`. The executor identifies its own timer by its abort reason and records the cause at settlement. This keeps an outer deadline with the same code and a later cancellation from changing the result.

The [subprocess service](../architecture/2026-07-28-portable-execution-world-consumers.md) owns the process range. Reloading an executor leaves a running child under that service's control. The shell tools own job registration, foreground waits and rendering. A persistent terminal keeps state across commands and has its own lifetime.

## Alternatives considered

**Export a local executor subpath from the service definition.** This avoids eager loading at the root entry but still requires the timeout peer for every consumer of the package.

**Make PowerShell inherit the Bash provider.** This would give Windows compositions a Bash dependency and make Bash defaults available to PowerShell by accident.

**Merge the tools.** A single tool name leaves the model guessing which command grammar, paths and quoting rules the host accepts.

## Consequences

A fix to the command lifecycle reaches both providers. The extra [shared executor library](../../../../packages/shell/shell-local/README.md) needs its own release and a matching peer in manual installations. Importing the service definition alone leaves the local implementation and its timeout dependency unloaded.

Both providers depend on the same cancellation and output rules. The sandbox tests hold preparation open to check late completion. Real Bash and PowerShell processes exercise argument parsing, Unicode output, byte limits, spill files and cleanup. Captured arguments alone cannot verify those effects.
