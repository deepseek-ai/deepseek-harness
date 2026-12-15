/** Agent release for permanently deleted webhook Sessions. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import WebhookRuntime, {
  type WebhookDeliveryId,
  type WebhookRuleId,
  type WebhookSourceId,
  type VerifiedWebhookDelivery,
} from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** One valid generic delivery. */
function delivery(): VerifiedWebhookDelivery<'fixture'> {
  return {
    kind: 'fixture',
    source: brandString<WebhookSourceId>('fixture-source'),
    deliveryId: brandString<WebhookDeliveryId>('delivery-1'),
    event: { value: 1 },
    receivedAt: 1,
  }
}

interface FakeAgent {
  readonly id: SessionId
  readonly session: unknown
  followup(): void
}

interface StackOptions {
  readonly createGate?: Promise<void>
  readonly drainFailure?: Error
  readonly disposeFailure?: Error
}

/** One runtime with the Agent stack a webhook Session creation and release touch. */
function harness(options: StackOptions = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const createdId = Promise.withResolvers<SessionId>()
  const disposed: SessionId[] = []
  const drained: SessionId[] = []
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'p', model: 'm' }),
  } as never)
  ctx.provide('permissionPresets', { resolve: () => ({}), set: () => {} } as never)
  ctx.provide('agentPresets', {
    resolve: async (id: string) => ({ id }),
    acquireScope: async () => ({ [Symbol.asyncDispose]: async () => {} }),
    mount: async (_agentCtx: unknown, id: string) => ({ id }),
  } as never)
  ctx.provide('workspaceRegistry', {
    create: async () => ({
      path: '/workspace',
      attachSession: async () => {},
      detachSession: async () => {},
    }),
  } as never)
  ctx.provide('sessionTitle', { rename: () => ({}) } as never)
  ctx.provide('subagents', {
    drainDescendants: async (agents: readonly FakeAgent[]) => {
      drained.push(...agents.map(agent => agent.id))
      if (options.drainFailure !== undefined) throw options.drainFailure
    },
  } as never)
  ctx.provide('agents', {
    create: async (request: { sessionId: SessionId }) => {
      createdId.resolve(request.sessionId)
      await options.createGate
      const agent: FakeAgent = { id: request.sessionId, session: {}, followup: () => {} }
      return {
        agent,
        dispose: async () => {
          if (options.disposeFailure !== undefined) throw options.disposeFailure
          disposed.push(agent.id)
        },
      }
    },
  } as never)
  const runtime = new WebhookRuntime(ctx)
  runtime.register({
    id: brandString<WebhookRuleId>('creates'),
    kind: 'fixture',
    run: () => ({
      workspacePath: '/workspace',
      title: 'Created',
      prompt: 'Work',
      agentPreset: 'standard',
      permissionPreset: 'read-only',
    }),
  })
  return { ctx, runtime, createdId: createdId.promise, disposed, drained }
}

/** Announce a permanent deletion, as the Workspace registry does. */
function release(ctx: Context, sessionIds: readonly SessionId[]): Promise<void> {
  return ctx.parallel('workspace/session-release', { sessionIds })
}

describe('WebhookRuntime deletion release', () => {
  it('drains and disposes the Agent of a deleted Session once', async () => {
    const fixture = harness()
    fixture.runtime.dispatch(delivery())
    const sessionId = await fixture.createdId
    await vi.waitFor(() => { expect(fixture.ctx.get('agents')).toBeDefined() })

    await release(fixture.ctx, [sessionId])
    expect(fixture.drained).toEqual([sessionId])
    expect(fixture.disposed).toEqual([sessionId])
    await release(fixture.ctx, [sessionId])
    expect(fixture.disposed).toEqual([sessionId])
  })

  it('waits for a creation in flight before releasing it', async () => {
    const gate = Promise.withResolvers<undefined>()
    const fixture = harness({ createGate: gate.promise })
    fixture.runtime.dispatch(delivery())
    const sessionId = await fixture.createdId

    const releasing = release(fixture.ctx, [sessionId])
    await vi.waitFor(() => { expect(fixture.disposed).toEqual([]) })
    gate.resolve(undefined)
    await releasing
    expect(fixture.drained).toEqual([sessionId])
    expect(fixture.disposed).toEqual([sessionId])
  })

  it('disposes every Agent and reports a drain failure', async () => {
    const fixture = harness({ drainFailure: new Error('drain refused') })
    fixture.runtime.dispatch(delivery())
    const sessionId = await fixture.createdId

    await expect(release(fixture.ctx, [sessionId])).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [expect.objectContaining({ message: expect.stringMatching(/releasing the Agents/) })],
    })
    expect(fixture.disposed).toEqual([sessionId])
  })

  it('reports a disposal failure', async () => {
    const fixture = harness({ disposeFailure: new Error('dispose refused') })
    fixture.runtime.dispatch(delivery())
    const sessionId = await fixture.createdId

    await expect(release(fixture.ctx, [sessionId])).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [{ message: expect.stringMatching(/releasing the Agents/) }],
    })
  })

  it('leaves Sessions it did not create alone', async () => {
    const fixture = harness()
    await expect(release(fixture.ctx, [brandString<SessionId>('elsewhere')])).resolves.toBeUndefined()
    expect(fixture.drained).toEqual([])
  })

  it('forgets an Agent disposed elsewhere', async () => {
    const fixture = harness()
    fixture.runtime.dispatch(delivery())
    const sessionId = await fixture.createdId
    const forgotten = Promise.withResolvers<undefined>()
    fixture.ctx.on('agent/disposed', () => { forgotten.resolve(undefined) })
    fixture.ctx.emit('agent/disposed', { agent: { id: sessionId } as never })

    await forgotten.promise
    await release(fixture.ctx, [sessionId])
    expect(fixture.drained).toEqual([])
    expect(fixture.disposed).toEqual([])
  })
})
