---
description: "Share bounded one-shot command execution across local shell providers while keeping each dialect’s arguments and environment."
kind: "package-library"
---

# @deepseek-ai/dsh-shell-local

English | [中文](README.zh.md)

## Summary

The Bash and PowerShell providers use this library to run each local command in a fresh process. They share limits, cancellation and output handling. Each provider chooses its arguments and terminal environment. Consumers that only need the [execution interface](../shell/README.md) can omit this library.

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

`dsh-shell-local` supplies the abstract `LocalShellExecutor` base. It has no plugin entry to mount. Select [Bash](../bash-local/README.md) or [PowerShell](../pwsh-local/README.md) as the `ctx.shell` provider. Both require `ctx.subprocess`. PowerShell also supports `pwshPath`. If you manage peer dependencies manually, follow the [provider upgrade guide](../../../docs/upgrade-guide/v0.4.1-alpha.1/local-shell-providers/guide.md).

Provider authors can build the common configuration schema from `LocalShellConfigFields`.

```text
import z from '@deepseek-ai/schemastery'
import { LocalShellConfigFields } from '@deepseek-ai/dsh-shell-local'

const Config = z.object(LocalShellConfigFields)
```

Call `resolve(request)` on the mounted provider to get a command spec without starting a process. If a budget fails validation, `LocalShellError.code` identifies the input to correct. For `LOCAL_SHELL_INVALID_CONFIG`, fix the provider settings. For `LOCAL_SHELL_INVALID_REQUEST`, fix the caller’s `timeoutMs` or `stdoutMaxBytes`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [provider base](src/index.ts) resolves the working directory and limits. At spawn it applies the terminal environment, then `env`, then `dshEnv`. The subprocess service enforces each stream's memory and spill limits. `executeArgv` keeps the consuming cursor separate from offset reads and the final result.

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
