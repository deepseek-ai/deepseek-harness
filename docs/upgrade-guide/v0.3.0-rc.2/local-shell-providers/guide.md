---
kind: upgrade-guide
description: "The Bash and PowerShell providers require the shared local executor peer and validate settings through resolve()."
---

# Update local shell provider imports

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-bash-local` and `@deepseek-ai/dsh-pwsh-local` now depend on the matching `@deepseek-ai/dsh-shell-local` peer. They no longer export `assertServiceableBashConfig` or `assertServiceablePwshConfig`. Existing profile keys and command settings stay the same.

## Migration

1. If you manage peers manually, add the matching version of `@deepseek-ai/dsh-shell-local` to your package manifest. Keep `@deepseek-ai/dsh-timeout` available to that provider.
2. Remove calls to the two validation helpers. Call `ctx.shell.resolve(request)` on the mounted provider to validate current settings and obtain the command spec without starting a process.
3. Confirm that your provider loads and `ctx.shell.resolve({ command: 'echo ok' })` returns the configured timeout and output limit. An invalid budget fails at resolution.
