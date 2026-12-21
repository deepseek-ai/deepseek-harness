---
kind: upgrade-guide
description: "The GitHub and GitLab forge providers now inject the `subprocess` service, so a composition that mounts either without one no longer registers the provider."
---

# The GitHub and GitLab forge providers require the `subprocess` service

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-experimental-forge-github` and `@deepseek-ai/dsh-forge-gitlab` add `subprocess` to their `inject`, which named only `forge` before. Each looks a `ghCommand` or `glabCommand` that is a bare name up on the host `PATH` through `ctx.subprocess.resolveExecutable` before every run, so a command-line tool that is not installed is reported as `tool-missing` on Windows as it is elsewhere.

A composition that mounts either provider without a `subprocess` provider is affected: the plugin waits for the service, registers no provider, and `ctx.forge` serves no GitHub or GitLab host. The shipped profiles are unaffected, because the base bundle mounts `@deepseek-ai/dsh-subprocess-local` and the Forge bundle is applied on top of it. A hand-written `cordis.yml` or a program that calls `ctx.plugin()` with either provider is affected when it mounts no `subprocess` provider.

## Migration

1. Mount a `subprocess` provider before the forge providers, in `cordis.yml`:

   ```yaml
   - name: '@deepseek-ai/dsh-subprocess-local'
   - name: '@deepseek-ai/dsh-experimental-forge'
   - name: '@deepseek-ai/dsh-experimental-forge-github'
   ```

   or in code, `await ctx.plugin(LocalSubprocessRuntime)` with the default export of `@deepseek-ai/dsh-subprocess-local`.
2. Confirm the provider is registered: `ctx.forge.repositoryFromRemote('https://github.com/owner/name.git')` returns a repository, and the Code review page lists the host.
