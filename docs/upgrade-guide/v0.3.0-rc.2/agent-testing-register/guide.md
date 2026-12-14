---
kind: upgrade-guide
description: "Tests that use `AgentRegistry.register()` must migrate to `registerTestAgent` from `@deepseek-ai/dsh-agent-loop-testkit`."
---

# Register test Agents with the Agent loop testkit

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-agent` no longer exposes `ctx.agents.register(agent)`. Production callers create or resume Agents through `ctx.agents.create()`, `ctx.agents.resume()`, or `ctx.agents.createFromData()` and receive an `AgentHandle`. Tests and structural fixtures that registered an already-constructed Agent use `registerTestAgent(ctx, agent)` from `@deepseek-ai/dsh-agent-loop-testkit`, which preserves the `startup` announcement and caller-scoped disposal behavior.

Affected: tests, benchmarks, scripts, and external plugins that call `ctx.agents.register()` or rely on `AgentRegistry.register`.

## Migration

1. Add `@deepseek-ai/dsh-agent-loop-testkit` to the consuming package’s `devDependencies` and add `import { registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'` to each affected test, benchmark, or script.
2. Replace `await ctx.agents.register(agent)` or `ctx.agents.register(agent)` with `registerTestAgent(ctx, agent)`, passing the same context that previously received the call. Keep `await` when serial `agent/created` listeners must finish before the test continues. To unregister, call the returned disposer.
3. Production code uses `ctx.agents.create()`, `resume()`, or `createFromData()` and disposes the returned `AgentHandle`; do not replace production Agent publication with the testing helper.
4. Run `pnpm run typecheck` and the affected tests; confirm no `agents.register(` call remains.
