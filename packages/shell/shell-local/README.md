---
description: "Share bounded one-shot command execution across local shell providers while keeping each dialect’s arguments and environment."
kind: "package-reference"
---

# @deepseek-ai/dsh-shell-local

English | [中文](README.zh.md)

## Summary

Run each command in a fresh subprocess and collect bounded output. A single deadline covers command preparation and execution. Providers choose the argument list and environment for their shell. Consumers that only need the execution interface can use [dsh-shell](../shell/README.md) without loading local command settings or timeout handling.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount a concrete provider such as [Bash](../bash-local/README.md) or [PowerShell](../pwsh-local/README.md). Both extend the abstract `LocalShellExecutor` and require `ctx.subprocess`. Their schemas share `LocalShellConfigFields`. PowerShell adds `pwshPath`.

Call `resolve(request)` to validate the current budgets before passing the resulting spec to `execute`. If a setting is invalid, correct the named field before retrying. Resolving a request starts no process.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [provider base](src/index.ts) resolves the working directory and limits and prepares the subprocess options. The [command lifecycle](src/local.ts) distinguishes caller cancellation, timeout and provider failure. A preparation timeout leaves a settled handle with no output. A rejected spawn leaves the original error available through `result()`.

The subprocess service keeps running commands alive across executor reloads and stops them when the service is disposed.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Shell execution](../shell/README.md) describes the shared execution handle.
- [Bash settings](../../../docs/config-catalog.md#deepseek-aidsh-bash-local) list the local provider fields.
- [PowerShell settings](../../../docs/config-catalog.md#deepseek-aidsh-pwsh-local) include executable selection.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-bash` and `dsh-tool-pwsh`, which render command output and exit status.

#### KV Cache effect

The tools own any change to the model request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

This package handles one command per process.

- A subsequent command cannot reuse shell variables or an interactive terminal from a previous command.
- File confinement requires a sandbox provider.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

The configuration catalog reads literal injection lists from concrete plugin classes. Keep the subprocess dependency visible there as well as on the inherited base.

</details>
