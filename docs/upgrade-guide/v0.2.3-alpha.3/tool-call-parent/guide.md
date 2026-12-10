---
kind: upgrade-guide
description: ToolExecutionInput.parent is now an object holding the enclosing execution's token and target, not the token itself.
---

# Read the enclosing execution's token from `parent.token`

English | [中文](guide.zh.md)

## Change

In `@deepseek-ai/dsh-tools`, `ToolExecutionInput.parent`, and therefore `ToolExecution.parent`, was the `ToolExecutionToken` of the enclosing program execution. It is now a `ToolCallParent`: `{ token, environment }`, where `token` is that same `ToolExecutionToken` and `environment` is the target the enclosing execution was prepared with, which the nested call inherits. A program call still carries `parent` and a model-direct call still leaves it undefined.

Affected: plugins that compare `exec.parent` with a token, use it as a map key, or construct `ToolExecutionInput` values with `parent` for `ctx.tools.execute()` or a PTC registry.

## Migration

1. Replace reads of `exec.parent` used as a token with `exec.parent?.token`, for example `exec.parent === outerToken` becomes `exec.parent?.token === outerToken`, and `map.get(exec.parent)` becomes `map.get(exec.parent.token)` after checking that `parent` is defined.
2. Where a plugin builds a nested call, pass `parent: { token: exec.token, environment: exec.environment }` from the enclosing `ToolExecution` instead of `parent: exec.token`.
3. Type checks confirm the migration: `ToolCallParent` is not assignable to `ToolExecutionToken`, so every remaining use of the old form fails to compile.
