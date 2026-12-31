---
kind: upgrade-guide
description: "The Bash and PowerShell providers require the shared local executor peer and validate settings through resolve()."
---

# Update local shell provider imports

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-bash-local` and `@deepseek-ai/dsh-pwsh-local` now require `@deepseek-ai/dsh-shell-local` as a peer. The shared executor requires `@deepseek-ai/dsh-timeout` and `@deepseek-ai/dsh-error`. The providers no longer export `assertServiceableBashConfig` or `assertServiceablePwshConfig`. Shipped profiles need no configuration changes.

With `onExpiry: 'kill'`, only the executor's own timer firing first sets `timedOut: true`. If the caller cancels first, even with `BASH_TIMEOUT`, `execute()` rejects with the caller's reason during preparation and a running command reports `aborted: true`. With either `'kill'` or `'none'`, cancellation after `done` and before the first `result()` read no longer changes the result.

`resolve()` throws `LocalShellError` for invalid budgets. For an invalid provider setting, the tool result records the error name and `LOCAL_SHELL_INVALID_CONFIG`. The model receives the same text.

## Migration

1. If you manage peers manually, add `@deepseek-ai/dsh-shell-local` to `package.json` at the same version as your provider. Keep `@deepseek-ai/dsh-timeout` and `@deepseek-ai/dsh-error` installed. Mount the concrete provider as before.
2. Remove calls to the two validation helpers. Call `ctx.shell.resolve(request)` on the mounted provider to validate current settings and obtain the command spec without starting a process.
3. Confirm that your provider loads and `ctx.shell.resolve({ command: 'echo ok' })` returns the configured timeout and output limit. For `LOCAL_SHELL_INVALID_CONFIG`, correct the provider settings. For `LOCAL_SHELL_INVALID_REQUEST`, correct the per-call override.
4. Handle caller cancellation during preparation as a rejection of `execute()`. Once you have a handle, read the stop flags from `result()`.
