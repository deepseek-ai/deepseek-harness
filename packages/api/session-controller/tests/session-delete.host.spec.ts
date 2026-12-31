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
import type { SessionSummary } from '../src/types.ts'
import { attachStoredSession, createSessionTestController, installSessionReadTestServices, mountTestPersistence, storeSession } from './test-remote.ts'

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

async function harness(options: { readonly controller?: boolean } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.use(TypertRegistry)
  await ctx.use(SessionStore)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(AgentRegistry)
  await mountTestPersistence(ctx)
  await installSessionReadTestServices(ctx)
  await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const order: string[] = []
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
  return { ctx, agents, order, resumed }
}

describe('ApiSessionAgentController.release', () => {
  it('disposes the held Agents of stopped Sessions once', async () => {
    const { agents, order, resumed } = await harness()
    const root = await resumed(header('root'))
    const side = await resumed(header('side'))
    const kept = await resumed(header('kept'))

    await agents.release([id('root'), id('side'), id('unheld')])
    expect(order).toEqual(['dispose:root', 'dispose:side'])
    expect(root.dispose).toHaveBeenCalledOnce()
    expect(side.dispose).toHaveBeenCalledOnce()
    expect(kept.dispose).not.toHaveBeenCalled()

    // Released handles are forgotten, so a second release disposes nothing.
    order.length = 0
    await agents.release([id('root')])
    expect(order).toEqual([])
  })

  it('waits for a resume in flight and releases the Agent it publishes', async () => {
    const { ctx, agents } = await harness()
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

  it('disposes every Agent and then reports the disposal failures together', async () => {
    const { agents, resumed } = await harness()
    const failing = await resumed(header('failing'), () => Promise.reject(new Error('dispose exploded')))
    const healthy = await resumed(header('healthy'))

    const released = agents.release([id('failing'), id('healthy')])
    await expect(released).rejects.toBeInstanceOf(AggregateError)
    const error: unknown = await released.catch((caught: unknown) => caught)
    if (!(error instanceof AggregateError)) throw new Error('expected an aggregate release failure')
    expect(error.errors.map(String)).toEqual(['Error: dispose exploded'])
    expect(failing.dispose).toHaveBeenCalledOnce()
    expect(healthy.dispose).toHaveBeenCalledOnce()
  })
})

describe('SessionController deletion listeners', () => {
  it('releases held Agents on workspace/session-stop and removes the deleted Sessions from lists on workspace/session-deleted', async () => {
    const { ctx } = await harness({ controller: false })
    const release = vi.spyOn(ApiSessionAgentController.prototype, 'release')
    await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/workspace',
    })
    const deleted: SessionId[] = []
    ctx.on('api-session/removed', (sessionId) => { deleted.push(sessionId) })

    await ctx.parallel('workspace/session-stop', { sessionIds: [id('cold'), id('child'), id('kept')] })
    expect(release).toHaveBeenCalledWith([id('cold'), id('child'), id('kept')])
    expect(deleted).toEqual([])
    await ctx.parallel('workspace/session-deleted', { sessionIds: [id('cold'), id('child')] })
    expect(deleted).toEqual(['cold', 'child'])
  })
})

describe('SessionController release notifications', () => {
  type StoredRecord = ReturnType<Context['sessionPersistence']['stat']>

  async function released(meta: SessionHeader, stat?: (actual: () => StoredRecord) => StoredRecord) {
    const { ctx } = await harness({ controller: false })
    await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/workspace',
    })
    await storeSession(ctx, meta)
    const actual = ctx.sessionPersistence.stat.bind(ctx.sessionPersistence)
    const read = vi.spyOn(ctx.sessionPersistence, 'stat')
    if (stat !== undefined) read.mockImplementation(sessionId => stat(() => actual(sessionId)))
    const attach = async () => {
      const scope = ctx.use({
        name: 'release-notification-session',
        inject: ['sessions', 'sessionData'],
        apply: async (inner: Context) => { await attachStoredSession(inner, meta.id) },
      })
      await scope
      return () => scope.dispose()
    }
    const detach = await attach()
    const added: SessionSummary[] = []
    const deleted: SessionId[] = []
    ctx.on('api-session/added', (summary) => { added.push(summary) })
    ctx.on('api-session/removed', (sessionId) => { deleted.push(sessionId) })
    await detach()
    await vi.waitFor(() => { expect(read).toHaveBeenCalledWith(meta.id) })
    const settled = (): Promise<unknown> => Promise.allSettled(read.mock.results.map((result): unknown => result.value))
    return { ctx, added, deleted, settled, attach, read }
  }

  it('re-lists a stored Session as a cold row once it leaves the Host registry', async () => {
    const { added, deleted, settled } = await released(header('stored'))
    await settled()
    await vi.waitFor(() => { expect(added.at(-1)).toMatchObject({ sessionId: 'stored', agentAvailable: false, running: false, cwd: '/workspace' }) })
    expect(deleted).toEqual([])
  })

  it('deletes a Session that storage does not hold once it leaves the Host registry', async () => {
    const { added, deleted } = await released(header('unstored'), () => Promise.resolve(undefined))
    await vi.waitFor(() => { expect(deleted).toEqual(['unstored']) })
    expect(added).toEqual([])
  })

  it('publishes nothing for a Session whose stored record cannot be read', async () => {
    const { added, deleted, settled } = await released(header('unreadable'), () => Promise.reject(new Error('disk failed')))
    await settled()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(added).toEqual([])
    expect(deleted).toEqual([])
  })

  it('publishes no cold row for a Session a deletion announced while its record was read', async () => {
    const read = Promise.withResolvers<undefined>()
    const { ctx, added, deleted } = await released(header('racing'), () => read.promise)
    await ctx.parallel('workspace/session-deleted', { sessionIds: [id('racing')] })
    expect(deleted).toEqual(['racing'])
    read.resolve(undefined)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(deleted).toEqual(['racing'])
    expect(added).toEqual([])
  })

  it('publishes nothing from a record read that a later release of the same Session superseded', async () => {
    const gate = Promise.withResolvers<undefined>()
    let reads = 0
    const { ctx, added, deleted, attach, read, settled } = await released(header('reopened'), async (actual) => {
      reads += 1
      const first = reads === 1
      const record = await actual()
      if (first) await gate.promise
      return record
    })
    const detach = await attach()
    added.length = 0
    await detach()
    await vi.waitFor(() => { expect(read).toHaveBeenCalledTimes(2) })
    await vi.waitFor(() => { expect(added).toHaveLength(1) })
    await ctx.parallel('workspace/session-deleted', { sessionIds: [id('reopened')] })
    gate.resolve(undefined)
    await settled()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(added).toHaveLength(1)
    expect(deleted).toEqual(['reopened'])
  })
})
