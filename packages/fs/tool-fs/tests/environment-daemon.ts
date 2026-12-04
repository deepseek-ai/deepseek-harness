/** A real execution environment daemon served in this process over a pair of streams, for file-tool tests. */
import { PassThrough } from 'node:stream'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolEnvironmentId, ToolEnvironmentTarget, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

/** The environment the helpers register. */
export const buildHost = brandString<ToolEnvironmentId>('build-host')

/**
 * Load `ctx.environments` and register {@link buildHost}, whose daemon runs in this process with its working directory.
 * @param ctx - the test context.
 * @param maxMessageBytes - the connection's message limit.
 * @returns the registry's fiber; disposing it unloads the service.
 */
export async function mountEnvironment(ctx: Context, maxMessageBytes = 1024 * 1024): Promise<Fiber> {
  const fiber = await ctx.plugin(EnvironmentRegistry, {
    maxFrameBytes: 64 * 1024, maxMessageBytes, maxPending: 8, cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  const environments = ctx.get('environments')!
  ctx.effect(() => environments.register({ handle: environments.handle(buildHost), displayName: 'Build host' }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  }))
  return fiber
}

let callCounter = 0

/**
 * Run one call the way an environment style does: its entry binds the call to `target`.
 * @param ctx - context owning the registered tool.
 * @param name - the tool.
 * @param args - the call's arguments.
 * @param target - the execution target.
 * @param agent - the calling Agent fixture, if any.
 * @returns the settled result.
 */
export function callIn(
  ctx: Context, name: string, args: unknown, target: ToolEnvironmentTarget, agent?: object,
): Promise<ToolExecutionResult> {
  const tool = ctx.tools.get(name)
  if (tool === undefined) throw new Error(`tool ${name} is not registered`)
  return executeDefinitionFixture(ctx, { ...tool, resolveEnvironment: () => target }, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`env-call-${++callCounter}`),
    name,
    arguments: args,
    ...agent === undefined ? {} : { agent: agent as never },
  })
}
