/** Agent release and list removal for permanent Session deletion. @module */
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiSessionAgentController } from '../src/agent.ts'
import { createSessionTestController, installSessionReadTestServices, mountTestPersistence, storeSession } from './test-remote.ts'

const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

const id = (value: string): SessionId => brandString<SessionId>(value)

function header(value: string): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: id(value), createdAt: 1, isSeeded: false, cwd: '/workspace' }
}

function observationOf(meta: SessionHeader): SessionObservation {
  const partial: Partial<SessionObservation> = {
    source: 'prepared',
    header: meta,
    events: [],
    cursor: -1,
    projections: { asOfSeq: -1, values: {}, meta: {} },
    retain: vi.fn(),
    [Symbol.dispose]: vi.fn(),
  }
  return partial as SessionObservation
}

function agentOf(ctx: Context, meta: SessionHeader): Agent {
  const partial: Partial<Agent> = { id: meta.id, session: { id: meta.id, header: meta } as Agent['session'], status: 'idle', ctx }
  return partial as Agent
}

async function harness(options: { readonly subagents?: boolean; readonly controller?: boolean } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await mountTestPersistence(ctx)
  await installSessionReadTestServices(ctx)
  await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const order: string[] = []
  const drainDescendants = vi.fn((parents: readonly Agent[]) => {
    order.push(`drain:${parents.map(parent => parent.id).join(',')}`)
    return Promise.resolve()
  })
  if (options.subagents !== false) ctx.provide('subagents', { drainDescendants } as never)
  const agents = new ApiSessionAgentController(ctx)
  if (options.controller !== false) agents.initialize()
  /** Resume `meta` through the controller with a stub registry handle whose disposal is recorded. */
  const resumed = async (meta: SessionHeader, settle: () => Promise<void> = () => Promise.resolve()) => {
    const agent = agentOf(ctx, meta)
    const dispose = vi.fn(async () => {
      order.push(`dispose:${meta.id}`)
      await settle()
    })
    vi.spyOn(ctx.agents, 'resume').mockResolvedValueOnce({ agent, dispose })
    await expect(agents.resolveObservedAgent(observationOf(meta))).resolves.toEqual({ agent })
    return { agent, dispose }
  }
  return { ctx, agents, order, drainDescendants, resumed }
}

describe('ApiSessionAgentController.release', () => {
  it('drains subagent descendants while the Agents are live, then disposes them once', async () => {
    const { agents, order, resumed } = await harness()
    const root = await resumed(header('root'))
    const side = await resumed(header('side'))
    const kept = await resumed(header('kept'))

    await agents.release([id('root'), id('side'), id('unheld')])
    expect(order).toEqual(['drain:root,side', 'dispose:root', 'dispose:side'])
    expect(root.dispose).toHaveBeenCalledOnce()
    expect(side.dispose).toHaveBeenCalledOnce()
    expect(kept.dispose).not.toHaveBeenCalled()

    // Released handles are forgotten, so a second release disposes nothing.
    order.length = 0
    await agents.release([id('root')])
    expect(order).toEqual([])
  })

  it('waits for a resume in flight and releases the Agent it publishes', async () => {
    const { ctx, agents, order } = await harness()
    const meta = header('resuming')
    let publish: ((handle: AgentHandle) => void) | undefined
    vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(() => new Promise((resolve) => { publish = resolve }))
    const resolving = agents.resolveObservedAgent(observationOf(meta))
    await vi.waitFor(() => { expect(publish).toBeDefined() })

    const releasing = agents.release([meta.id])
    const dispose = vi.fn(() => Promise.resolve())
    publish?.({ agent: agentOf(ctx, meta), dispose })
    await resolving
    await releasing
    expect(dispose).toHaveBeenCalledOnce()
    expect(order).toEqual(['drain:resuming'])
  })

  it('forgets a handle whose Agent another owner disposed', async () => {
    const { ctx, agents, order, resumed } = await harness()
    const handle = await resumed(header('elsewhere'))
    ctx.emit('agent/disposed', { agent: agentOf(ctx, header('elsewhere')) })
    expect(handle.dispose).not.toHaveBeenCalled()
    ctx.emit('agent/disposed', { agent: handle.agent })
    await agents.release([id('elsewhere')])
    expect(order).toEqual([])
  })

  it('disposes every Agent and then reports drain and disposal failures together', async () => {
    const { agents, drainDescendants, resumed } = await harness()
    const failing = await resumed(header('failing'), () => Promise.reject(new Error('dispose exploded')))
    const healthy = await resumed(header('healthy'))
    drainDescendants.mockRejectedValueOnce(new Error('drain exploded'))

    const released = agents.release([id('failing'), id('healthy')])
    await expect(released).rejects.toBeInstanceOf(AggregateError)
    const error: unknown = await released.catch((caught: unknown) => caught)
    if (!(error instanceof AggregateError)) throw new Error('expected an aggregate release failure')
    expect(error.errors.map(String)).toEqual(['Error: drain exploded', 'Error: dispose exploded'])
    expect(failing.dispose).toHaveBeenCalledOnce()
    expect(healthy.dispose).toHaveBeenCalledOnce()
  })

  it('disposes without draining when no subagent runtime is composed', async () => {
    const { agents, resumed } = await harness({ subagents: false })
    const handle = await resumed(header('plain'))
    await agents.release([id('plain')])
    expect(handle.dispose).toHaveBeenCalledOnce()
  })
})

describe('SessionController deletion listeners', () => {
  it('releases held Agents on workspace/session-deleting and removes the deleted Sessions from lists once it settles', async () => {
    const { ctx } = await harness({ controller: false })
    const release = vi.spyOn(ApiSessionAgentController.prototype, 'release')
    await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/workspace',
    })
    const removed: SessionId[] = []
    const deleted: SessionId[] = []
    ctx.on('api-session/removed', (sessionId) => { removed.push(sessionId) })
    ctx.on('api-session/deleted', (sessionId) => { deleted.push(sessionId) })

    const settled = Promise.withResolvers<{ readonly deleted: readonly SessionId[]; readonly remaining: readonly SessionId[] }>()
    await ctx.parallel('workspace/session-deleting', { sessionIds: [id('cold'), id('child'), id('kept')], settled: settled.promise })
    expect(release).toHaveBeenCalledWith([id('cold'), id('child'), id('kept')])
    expect(deleted).toEqual([])
    settled.resolve({ deleted: [id('cold'), id('child')], remaining: [id('kept')] })
    await vi.waitFor(() => { expect(deleted).toEqual(['cold', 'child']) })
    expect(removed).toEqual([])
  })

  it('lists nothing again after a deletion that removed every member', async () => {
    const { ctx } = await harness({ controller: false })
    const controller = await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/workspace',
    })
    const internals: { readonly listState: { list(): Promise<unknown> } } = controller as never
    const list = vi.spyOn(internals.listState, 'list')
    const deleted: SessionId[] = []
    ctx.on('api-session/deleted', (sessionId) => { deleted.push(sessionId) })

    await ctx.parallel('workspace/session-deleting', {
      sessionIds: [id('gone')], settled: Promise.resolve({ deleted: [id('gone')], remaining: [] }),
    })
    await vi.waitFor(() => { expect(deleted).toEqual(['gone']) })
    expect(list).not.toHaveBeenCalled()
  })

  it('lists the released Sessions that still exist again after a failed deletion', async () => {
    const { ctx } = await harness({ controller: false })
    await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/workspace',
    })
    await storeSession(ctx, header('kept'))
    await storeSession(ctx, header('other'))
    const added: SessionId[] = []
    ctx.on('api-session/added', (summary) => { added.push(summary.sessionId) })

    const settled = Promise.withResolvers<{ readonly deleted: readonly SessionId[]; readonly remaining: readonly SessionId[] }>()
    await ctx.parallel('workspace/session-deleting', { sessionIds: [id('kept'), id('gone')], settled: settled.promise })
    settled.resolve({ deleted: [], remaining: [id('kept'), id('gone')] })
    await vi.waitFor(() => { expect(added).toEqual(['kept']) })
  })

  it('logs a failure to list the Sessions of a failed deletion again', async () => {
    const { ctx } = await harness({ controller: false })
    const controller = await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/workspace',
    })
    const internals: { readonly listState: { list(): Promise<unknown> } } = controller as never
    vi.spyOn(internals.listState, 'list').mockRejectedValueOnce(new Error('listing offline'))
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})

    await ctx.parallel('workspace/session-deleting', {
      sessionIds: [id('kept')], settled: Promise.resolve({ deleted: [], remaining: [id('kept')] }),
    })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('listing offline')) })
  })
})
