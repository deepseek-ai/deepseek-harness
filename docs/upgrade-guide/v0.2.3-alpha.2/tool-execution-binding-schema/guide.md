---
kind: upgrade-guide
description: "ToolExecutionInput and ToolExecution no longer carry the PTC binding-time schema field."
---

# `ToolExecution.schema` is removed

English | [中文](guide.zh.md)

## Change

In v0.2.3-alpha.2, PTC inner calls dispatched by `run_code` passed a frozen copy of the bound tool's `ToolSchema` in the optional `schema` field of `ToolExecutionInput` from `@deepseek-ai/dsh-tools`, and the shared pipeline copied it onto `ToolExecution`. The field is removed from both types: the PTC executor no longer captures binding-time schemas, and `tools/pre-execute`, `tools/post-execute`, and `tools/result` listeners receive executions without `schema`. Session logs never stored the field, so persisted data is unaffected. Plugins and custom executors that read or set `exec.schema` are affected.

## Migration

1. Remove `schema` from objects passed to `ToolExecutionPipeline.prepare()` and `executionMode()`; TypeScript rejects the excess property.
2. Replace reads of `exec.schema` in tool-policy listeners. To inspect the current definition of a visible tool, call `ctx.tools.definitions(exec.agent, exec.toolSet)` and select the entry whose `name` equals `exec.name`; this reads the definition at listener time, not at binding time. To review the program as a whole, handle the outer `run_code` call, whose execution has no `parent`, and identify inner calls by their `parent` token.
3. Run `pnpm run typecheck` (or your package's `tsc`) and confirm no `schema` property errors remain on `ToolExecution` or `ToolExecutionInput`.
