/** A real execution host daemon served in this process over a pair of streams, for file-tool tests. */
import { PassThrough } from 'node:stream'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolHostId, ToolHostTarget, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

/** The exec host the helpers register. */
export const buildHost = brandString<ToolHostId>('build-host')

/**
 * Load `ctx.execHosts` and register {@link buildHost}, whose daemon runs in this process with its working directory.
 * @param ctx - the test context.
 * @param maxMessageBytes - the connection's message limit.
 * @returns the registry's fiber, wrapped so the async return does not adopt it; disposing it unloads the service.
 */
export async function mountExecHost(ctx: Context, maxMessageBytes = 1024 * 1024): Promise<{ fiber: Fiber }> {
  const fiber = ctx.use(ExecHostRegistry, {
    maxFrameBytes: 64 * 1024, maxMessageBytes, maxPending: 8, cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  await fiber
  const execHosts = ctx.get('execHosts')!
  ctx.effect(() => execHosts.register({ handle: execHosts.handle(buildHost), displayName: 'Build host' }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  }))
  return { fiber }
}

let callCounter = 0

/**
 * Run one call the way a host style does: its entry binds the call to `target`.
 * @param ctx - context owning the registered tool.
 * @param name - the tool.
 * @param args - the call's arguments.
 * @param target - the execution target.
 * @param agent - the calling Agent fixture, if any.
 * @returns the settled result.
 */
export function callIn(
  ctx: Context, name: string, args: unknown, target: ToolHostTarget, agent?: object,
): Promise<ToolExecutionResult> {
  const tool = ctx.tools.get(name)
  if (tool === undefined) throw new Error(`tool ${name} is not registered`)
  return executeDefinitionFixture(ctx, { ...tool, resolveHost: () => target }, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`exec-host-call-${++callCounter}`),
    name,
    arguments: args,
    ...agent === undefined ? {} : { agent: agent as never },
  })
}
