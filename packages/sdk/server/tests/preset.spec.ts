/** Agent preset composition of Sessions the SDK server creates and resumes. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import type { JsonRpcTransportPeer } from '@deepseek-ai/dsh-sdk-protocol'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { HarnessSdkJsonRpcServer } from '../src/index.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function storageRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'sdk-preset-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

/**
 * One SDK server process over the Session store at `root`.
 * @param root - persistence root shared by the processes of one test.
 * @param roster - registry default and declared preset ids; omitted for a profile without the registry.
 */
async function runtime(root: string, roster?: { default: string; declared: readonly string[] }) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(JsonlSessionPersistence, { root })
  await ctx.use(AgentLoop, {})
  if (roster !== undefined) {
    await ctx.use(Loader)
    await ctx.use(AgentPresets, { default: roster.default })
    for (const id of roster.declared) {
      await ctx.use({
        inject: ['agentPresets'],
        async* apply(child: Context) { yield await child.agentPresets.register({ id, plugins: [] }) },
      })
    }
  }
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('done'), textResponse('done')]))
  const transport: JsonRpcTransportPeer = {
    request: async () => { throw new Error('unexpected server request') },
    notify: () => {},
  }
  const server = new HarnessSdkJsonRpcServer(ctx, transport)
  cleanups.push(() => server.shutdown().then(() => {}))
  await server.initialize({ cwd: root, provider: 'mock', model: 'mock' })
  const turn = async (sessionId: SessionId): Promise<void> => {
    await server.prompt({ sessionId, contentBlocks: [{ type: 'text', text: 'continue' }] })
    await server.wait({ sessionId })
  }
  const stop = async (): Promise<void> => {
    await server.shutdown()
    await ctx.fiber.dispose()
  }
  return { ctx, server, turn, stop }
}

describe('SDK Session agent presets', () => {
  it('mounts and records the registry default for a created Session', async () => {
    const sessionId = brandString<SessionId>('created')
    const { ctx, turn } = await runtime(await storageRoot(), { default: 'ptc', declared: ['standard', 'ptc'] })
    await turn(sessionId)
    const agent = ctx.agents.get(sessionId)!
    expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe('ptc')
    expect(agent.session.header.agentPreset).toBe('ptc')
    expect(ctx.agentPresets.presetForSession(agent.session)).toBe('ptc')
  })

  it('remounts the recorded preset on resume after the default changed', async () => {
    const root = await storageRoot()
    const sessionId = brandString<SessionId>('recorded')
    const first = await runtime(root, { default: 'ptc', declared: ['standard', 'ptc'] })
    await first.turn(sessionId)
    await first.stop()

    const second = await runtime(root, { default: 'standard', declared: ['standard', 'ptc'] })
    await second.server.resume({ sessionId })
    expect(second.ctx.agentPresets.composedPreset(second.ctx.agents.get(sessionId)!.ctx)).toBe('ptc')
  })

  it.each(['standard', 'cordis'])('starts a session with the same native preset for %s', async (id) => {
    const { ctx, turn } = await runtime(await storageRoot(), { default: id, declared: ['standard', 'ptc'] })
    const sessionId = brandString<SessionId>('native')
    await turn(sessionId)
    const agent = ctx.agents.get(sessionId)!
    expect(agent.session.header.agentPreset).toBe('standard')
    expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe('standard')
  })

  it('continues a recorded Creator session in Legacy mode while new sessions use Agent Mode', async () => {
    const root = await storageRoot()
    const sessionId = brandString<SessionId>('creator')
    const first = await runtime(root, { default: 'cordis', declared: ['cordis', 'standard'] })
    await first.turn(sessionId)
    await first.stop()

    const { ctx, server, turn } = await runtime(root, { default: 'ptc', declared: ['ptc', 'standard'] })
    await server.resume({ sessionId })
    await turn(sessionId)
    const agent = ctx.agents.get(sessionId)!
    expect(agent.session.header.agentPreset).toBe('cordis')
    expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe('standard')
    const fresh = brandString<SessionId>('new')
    await turn(fresh)
    expect(ctx.agentPresets.composedPreset(ctx.agents.get(fresh)!.ctx)).toBe('ptc')
  })

  it('joins the default on resume of a Session that records no preset, and records it with the next turn', async () => {
    const root = await storageRoot()
    const sessionId = brandString<SessionId>('unrecorded')
    const flat = await runtime(root)
    await flat.turn(sessionId)
    expect(flat.ctx.agents.get(sessionId)!.session.header.agentPreset).toBeUndefined()
    await flat.stop()

    const { ctx, server, turn } = await runtime(root, { default: 'standard', declared: ['standard'] })
    await server.resume({ sessionId })
    const agent = ctx.agents.get(sessionId)!
    expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe('standard')
    expect(ctx.agentPresets.presetForSession(agent.session)).toBeNull()
    await turn(sessionId)
    expect(ctx.agentPresets.presetForSession(agent.session)).toBe('standard')
  })

  it('rejects a Session whose preset no row declares instead of composing it from the host plane', async () => {
    const root = await storageRoot()
    const sessionId = brandString<SessionId>('retired')
    const first = await runtime(root, { default: 'ptc', declared: ['ptc'] })
    await first.turn(sessionId)
    await first.stop()

    const second = await runtime(root, { default: 'missing', declared: ['standard'] })
    await expect(second.server.resume({ sessionId })).rejects.toThrow('Unknown agent preset: ptc')
    await expect(second.server.prompt({
      sessionId: brandString<SessionId>('fresh'), contentBlocks: [{ type: 'text', text: 'start' }],
    })).rejects.toThrow('Unknown agent preset: missing')
    expect(second.ctx.agents.get(brandString<SessionId>('fresh'))).toBeUndefined()
  })
})
