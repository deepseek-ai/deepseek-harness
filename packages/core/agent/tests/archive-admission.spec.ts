import { createUnpublishedSession, MemorySessionDataService, unsupportedModel, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { type SessionId } from '@deepseek-ai/dsh-session'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentCancelCause, AgentStatus, CancelOptions } from '@deepseek-ai/dsh-agent'
import type { SessionActivity } from '@deepseek-ai/dsh-workspace'
import { brandString } from '@deepseek-ai/dsh-brand'

type CancelCall = [AgentCancelCause, CancelOptions | undefined]

/** A registered Agent double whose status the test flips and whose cancels it records. */
type LiveAgent = Agent & { cancels: CancelCall[]; setStatus(status: AgentStatus): void }

async function liveAgent(ctx: Context, rawId: string, initial: AgentStatus): Promise<LiveAgent> {
  const id = brandString<SessionId>(rawId)
  const cancels: CancelCall[] = []
  let status = initial
  const agent: LiveAgent = {
    id,
    options: {},
    session: await createUnpublishedSession(ctx, { id }),
    model: unsupportedModel(),
    inbox: { nextTurn: [], nextStep: [] } as never,
    get status() { return status },
    ctx,
    send: () => {},
    followup: () => {},
    wake: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {},
    cancel: (cause, options) => { cancels.push([cause, options]) },
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
    cancels,
    setStatus: (next) => { status = next },
  }
  await registerTestAgent(ctx, agent)
  return agent
}

function ask(ctx: Context, sessionId: SessionId): Promise<readonly SessionActivity[]> {
  return ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
}

function stop(ctx: Context, ...sessionIds: SessionId[]): Promise<void> {
  return ctx.parallel('workspace/session-stop', { sessionIds })
}

describe('Turn archive admission', () => {
  it('reports the turn family only while the session\'s Agent is running, ahead of later providers', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const agent = await liveAgent(ctx, 'busy', 'running')
    await liveAgent(ctx, 'quiet', 'idle')
    ctx.on('workspace/session-activity', async (_request, next) => [...(await next()), { kind: 'probe' }])

    expect(await ask(ctx, agent.id)).toEqual([{ kind: 'turn' }, { kind: 'probe' }])
    expect(await ask(ctx, brandString<SessionId>('quiet'))).toEqual([{ kind: 'probe' }])
    // A Session without a live Agent has no turn that could run.
    expect(await ask(ctx, brandString<SessionId>('cold-or-unknown'))).toEqual([{ kind: 'probe' }])
    agent.setStatus('idle')
    expect(await ask(ctx, agent.id)).toEqual([{ kind: 'probe' }])
  })

  it('cancels a running turn with the user cause and without keeping the inbox, and leaves the rest alone', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const running = await liveAgent(ctx, 'stop-me', 'running')
    const idle = await liveAgent(ctx, 'already-idle', 'idle')

    const second = await liveAgent(ctx, 'stop-me-too', 'running')

    await stop(ctx, running.id, idle.id, brandString<SessionId>('nobody'), second.id)
    expect(running.cancels).toEqual([[{ kind: 'user' }, undefined]])
    expect(second.cancels).toEqual([[{ kind: 'user' }, undefined]])
    expect(idle.cancels).toEqual([])
  })

  it('stops answering once the registry fiber is disposed', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const fiber = await ctx.plugin(AgentRegistry)
    const agent = await liveAgent(ctx, 'watched', 'running')
    expect(await ask(ctx, agent.id)).toEqual([{ kind: 'turn' }])
    await fiber.dispose()
    expect(await ask(ctx, agent.id)).toEqual([])
    await stop(ctx, agent.id)
    expect(agent.cancels).toEqual([])
  })
})

// The registry knows only its own family; this suite merges a second one to observe ordering.
declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    probe: true
  }
}
