---
description: "Share bounded one-shot command execution across local shell providers while keeping each dialect’s arguments and environment."
kind: "package-reference"
---

# @deepseek-ai/dsh-shell-local

English | [中文](README.zh.md)

## Summary

Run each command in a fresh subprocess with bounded output. An optional deadline covers both command preparation and execution. Providers choose the arguments and environment for their shell. Consumers can import the [execution interface](../shell/README.md) without loading local command settings or timeout handling.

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

Mount a concrete provider such as [Bash](../bash-local/README.md) or [PowerShell](../pwsh-local/README.md). Both extend the abstract `LocalShellExecutor` and require `ctx.subprocess`. Their schemas share `LocalShellConfigFields`. PowerShell adds `pwshPath`. If you manage peer dependencies manually, follow the [provider upgrade guide](../../../docs/upgrade-guide/v0.3.0-rc.2/local-shell-providers/guide.md).

Call `resolve(request)` to validate the current budgets before passing the resulting spec to `execute`. If a setting is invalid, correct the named field before retrying. Resolving a request starts no process.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [provider base](src/index.ts) resolves the working directory and limits. At spawn it applies the terminal environment, then `env`, then `dshEnv`. The subprocess service enforces each stream's memory and spill limits. The [command lifecycle](src/local.ts) keeps the consuming cursor separate from offset reads and the final result.

With `onExpiry: 'kill'`, preparation and execution use the same abort signal. Expiry during preparation returns a timed-out handle with empty output. Caller cancellation during preparation rejects `execute()`. Neither permits a late spawn. With `'none'`, the caller can cancel without an executor deadline.

The executor records the first stop cause at settlement. An upstream deadline counts as cancellation even if it uses `BASH_TIMEOUT`. An abort after `done` cannot change `result()`. A spawn failure leaves a readable stderr note and rejects `result()` with the original error.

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
