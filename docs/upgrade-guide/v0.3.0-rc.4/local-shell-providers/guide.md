---
kind: upgrade-guide
description: "The Bash and PowerShell providers require the shared local executor peer and validate settings through resolve()."
---

# Update local shell provider imports

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-bash-local` and `@deepseek-ai/dsh-pwsh-local` now require `@deepseek-ai/dsh-shell-local` as a peer. The shared executor requires `@deepseek-ai/dsh-timeout`. The providers no longer export `assertServiceableBashConfig` or `assertServiceablePwshConfig`. Shipped profiles need no configuration changes.

## Migration

1. If you manage peers manually, add `@deepseek-ai/dsh-shell-local` to `package.json` at the same version as your provider. Keep `@deepseek-ai/dsh-timeout` installed. Mount the concrete provider as before.
2. Remove calls to the two validation helpers. Call `ctx.shell.resolve(request)` on the mounted provider to validate current settings and obtain the command spec without starting a process.
3. Confirm that your provider loads and `ctx.shell.resolve({ command: 'echo ok' })` returns the configured timeout and output limit. An invalid budget fails at resolution.
