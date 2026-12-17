import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession, unsupportedModel, unsupportedInbox, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import { describe, expect, it } from 'vitest'
import { SessionAdmissionGate } from '../src/session-admission-gate.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

interface Harness {
  ctx: Context
  archived: SessionId[]
}

async function harness(): Promise<Harness> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  const archived: SessionId[] = []
  ctx.provide('workspaceRegistry', { deletingSessionIds: [], get archivedSessionIds() { return archived }, isSessionBlocked: (id: SessionId) => archived.includes(id) } as never)
  await ctx.plugin(SessionAdmissionGate)
  return { ctx, archived }
}

/** A registered idle Agent double: the gate reads only its Session header. */
async function liveAgent(ctx: Context, session: Session): Promise<Agent> {
  const agent: Agent = {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    ctx,
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
    cancel: () => {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await registerTestAgent(ctx, agent)
  return agent
}

/** Propose one model step for the Agent; the innermost decision enters. */
const proposed = (ctx: Context, agent: Agent) => ctx.waterfall(
  'agent/pre-step',
  { modelSelection: { provider: 'mock', model: 'mock' }, agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal },
  () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
)

describe('Session admission gate', () => {
  it('rejects a proposed step for an archived session and lets others through', async () => {
    const { ctx, archived } = await harness()
    const hidden = await liveAgent(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('hidden') }))
    const visible = await liveAgent(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('visible') }))
    archived.push(hidden.id)
    expect(await proposed(ctx, hidden)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, visible)).toEqual({ kind: 'enter', messages: [] })
    archived.length = 0
    expect(await proposed(ctx, hidden)).toEqual({ kind: 'enter', messages: [] })
  })

  it('rejects steps of subagent descendants of an archived session, at any depth, but not of its forks', async () => {
    const { ctx, archived } = await harness()
    const root = await liveAgent(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('archived-root') }))
    const child = await liveAgent(ctx, await createLiveSession(ctx, {
      id: brandString<SessionId>('woken-child'),
      meta: { parentSession: root.id, origin: 'subagent' },
    }))
    // A settlement from its own child wakes this continuable child after the
    // root was archived; the gate must see the archived root above it.
    const grandchild = await liveAgent(ctx, await createLiveSession(ctx, {
      id: brandString<SessionId>('woken-grandchild'),
      meta: { parentSession: child.id, origin: 'subagent' },
    }))
    const fork = await liveAgent(ctx, await createLiveSession(ctx, {
      id: brandString<SessionId>('fork-of-archived'),
      meta: { parentSession: root.id },
    }))
    // A child whose parent Session is not resident is judged by the parent id alone.
    const orphan = await liveAgent(ctx, await createLiveSession(ctx, {
      id: brandString<SessionId>('orphan-child'),
      meta: { parentSession: brandString<SessionId>('gone-parent'), origin: 'subagent' },
    }))
    archived.push(root.id, brandString<SessionId>('gone-parent'))

    expect(await proposed(ctx, child)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, grandchild)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, orphan)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, fork)).toEqual({ kind: 'enter', messages: [] })
    archived.length = 0
    expect(await proposed(ctx, grandchild)).toEqual({ kind: 'enter', messages: [] })
  })

  it('terminates on a damaged lineage that loops', async () => {
    const { ctx, archived } = await harness()
    const first = await createLiveSession(ctx, { id: brandString<SessionId>('gate-loop-a'), meta: { parentSession: brandString<SessionId>('gate-loop-b'), origin: 'subagent' } })
    const second = await createLiveSession(ctx, { id: brandString<SessionId>('gate-loop-b'), meta: { parentSession: first.id, origin: 'subagent' } })
    const agent = await liveAgent(ctx, first)
    await liveAgent(ctx, second)
    expect(await proposed(ctx, agent)).toEqual({ kind: 'enter', messages: [] })
    archived.push(second.id)
    expect(await proposed(ctx, agent)).toEqual({ kind: 'reject' })
  })
})

describe('Session admission gate: lifetime', () => {
  it('stops rejecting once the plugin fiber is disposed', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const archived: SessionId[] = []
    ctx.provide('workspaceRegistry', { deletingSessionIds: [], get archivedSessionIds() { return archived }, isSessionBlocked: (id: SessionId) => archived.includes(id) } as never)
    const agent = await liveAgent(ctx, await createLiveSession(ctx, { id: brandString<SessionId>('watched') }))
    archived.push(agent.id)
    const fiber = await ctx.plugin(SessionAdmissionGate)
    expect(await proposed(ctx, agent)).toEqual({ kind: 'reject' })
    await fiber.dispose()
    expect(await proposed(ctx, agent)).toEqual({ kind: 'enter', messages: [] })
  })
})
