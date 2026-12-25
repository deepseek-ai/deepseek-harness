import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
/**
 * Continuable-child delegation policy: a fresh continuable start seeds the
 * parent's Auto identity, explicit sandbox override, and the pinned
 * `approval/policy: never` onto the child's own log, and a cold
 * resume replays that persisted snapshot instead of re-capturing the parent
 * (the one-shot `subagent-inprocess/tests/inheritance.spec.ts` counterpart).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, MemorySessionDataService, createUnpublishedSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SandboxPolicyService, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { type SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { subagentManager } from './manager-internals.ts'
import * as SubagentFork from '@deepseek-ai/dsh-subagent-fork-in-process'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime from '../src/index.ts'
import { TestSessionQuery } from './test-session-query.ts'
import { loadStoredSession } from './persistence-helpers.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

type Script = ConstructorParameters<typeof MockAdapter>[0]

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Boot the continuable stack plus both policy services the manager consumes opportunistically. */
async function setup(script: Script) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const root = mkdtempSync(join(tmpdir(), 'dsh-continuation-inherit-'))
  roots.push(root)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
  await ctx.plugin(ApprovalService)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TestSessionQuery)
  await mountWorkingDirectoryFixture(ctx)
  const memoryCtx = new Context()
  contexts.push(memoryCtx)
  await memoryCtx.plugin(MemorySessionDataService)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
  const parent = await createTestAgent(ctx, brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
  return { ctx, parent, memoryCtx }
}

function startSpec(parent: Agent, provider = 'spawn') {
  return {
    provider,
    label: 'child task',
    prompt: [{ type: 'text' as const, text: 'child task' }], parent,
    signal: new AbortController().signal,
  }
}

/** Wait until a child's Activation is gone, i.e. its handle finished disposal. */
async function waitNoActivation(ctx: Context, childId: SessionId): Promise<void> {
  await vi.waitFor(() => {
    expect(ctx.agents.get(childId)).toBeUndefined()
  }, { timeout: 15_000 })
}

function policyEvents(events: readonly SessionEvent[]) {
  return events.filter(event => event.type === 'sandbox/mode' || event.type === 'approval/policy')
}

async function foldedSandboxMode(memoryCtx: Context, ctx: Context, id: SessionId, events: readonly SessionEvent[]): Promise<unknown> {
  return ctx.sandboxPolicy.overrideOf(await createUnpublishedSession(memoryCtx, { id, seed: events })) ?? null
}

async function foldedApprovalPolicy(memoryCtx: Context, ctx: Context, id: SessionId, events: readonly SessionEvent[]): Promise<unknown> {
  return ctx.approval.overrideOf(await createUnpublishedSession(memoryCtx, { id, seed: events }))
}

describe('continuable policy inheritance', () => {
  it.each(['auto', 'danger-full-access'] as const)(
    'persists the delegated %s identity across cold resume without reading the parent again',
    { timeout: 20_000 },
    async (preset) => {
      const { ctx, parent } = await setup([textResponse('child done'), textResponse('resumed child done')])
      parent.session.append('permission/preset', { preset })
      setSandboxMode(parent.session, 'danger-full-access')
      const current = vi.fn((session: Session) => session === parent.session ? preset : 'custom')
      ctx.provide('permissionPresets', { current } as never)

      const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
      await waitNoActivation(ctx, started.childId)

      const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
      expect(loaded.events.filter(event =>
        event.type === 'sandbox/mode'
        || event.type === 'approval/policy'
        || event.type === 'permission/preset',
      )).toMatchObject([
        { type: 'sandbox/mode', data: { mode: 'danger-full-access', source: 'delegation' } },
        { type: 'approval/policy', data: { policy: 'never', source: 'delegation' } },
        { type: 'permission/preset', data: { preset } },
      ])
      expect(current).toHaveBeenCalledExactlyOnceWith(parent.session)
      parent.session.append('permission/preset', { preset: preset === 'auto' ? 'danger-full-access' : 'auto' })
      current.mockImplementation(() => { throw new Error('cold resume must not read parent permission') })
      await subagentManager(ctx).deliverPrompt(started.childId, [{ type: 'text', text: 'continue please' }], {
        delivery: 'queue', source: { kind: 'user' }, signal: new AbortController().signal,
      })
      await waitNoActivation(ctx, started.childId)
      const resumed = await loadStoredSession(ctx.sessionPersistence, started.childId)
      expect(resumed.events.filter(event => event.type === 'permission/preset')).toMatchObject([
        { data: { preset } },
      ])
      expect(current).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    { seedPreset: 'auto', preset: 'danger-full-access' },
    { seedPreset: 'danger-full-access', preset: 'auto' },
  ] as const)('inherits the switch from $seedPreset to $preset and records the delegated preset', { timeout: 20_000 }, async ({ seedPreset, preset }) => {
    const { ctx, parent } = await setup([textResponse('parent turn'), textResponse('forked child')])
    parent.session.append('permission/preset', { preset: seedPreset })
    setSandboxMode(parent.session, 'danger-full-access')
    parent.followup(createUserMessage({
      content: [{ type: 'text', text: 'parent work' }],
      source: { kind: 'user' },
    }))
    await parent.whenIdle()
    parent.session.append('permission/preset', { preset })
    let currentPreset: 'auto' | 'danger-full-access' = preset
    ctx.provide('permissionPresets', {
      current: (session: Session) => session === parent.session ? currentPreset : 'custom',
    } as never)

    const starting = ctx.subagents.startActivation({ ...startSpec(parent, 'fork'), delivery: 'parent' })
    currentPreset = seedPreset
    parent.session.append('permission/preset', { preset: seedPreset })
    const started = await starting
    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.events.slice(0, loaded.inheritedEventCount).filter(event => event.type === 'permission/preset')).toMatchObject([
      { data: { preset: seedPreset } },
      { data: { preset } },
    ])
    expect(loaded.events.slice(loaded.inheritedEventCount).filter(event => event.type === 'permission/preset')).toMatchObject([
      { data: { preset } },
    ])
  })

  it('seeds the parent sandbox override and pins approval to never', { timeout: 20_000 }, async () => {
    const { ctx, parent, memoryCtx } = await setup([textResponse('child done')])
    setSandboxMode(parent.session, 'danger-full-access')
    // No parent approval override: the child pin must not depend on one.
    expect(ctx.approval.overrideOf(parent.session)).toBeUndefined()
    let child: Agent | undefined
    ctx.on('agent/created', ({ agent }) => {
      if (agent !== parent) child = agent
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    // The delegation events are appended in the creation window, so they are
    // already the child's effective policy at inbox acceptance.
    if (child === undefined) throw new Error('expected the continuable child to be created')
    expect(ctx.sandboxPolicy.overrideOf(child.session)).toBe('danger-full-access')
    expect(ctx.approval.overrideOf(child.session)).toBe('never')

    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(policyEvents(loaded.events)).toMatchObject([
      { type: 'sandbox/mode', data: { mode: 'danger-full-access', source: 'delegation' } },
      { type: 'approval/policy', data: { policy: 'never', source: 'delegation' } },
    ])
    // Durable: a reload folds the same effective policy.
    expect(await foldedSandboxMode(memoryCtx, ctx, started.childId, loaded.events)).toBe('danger-full-access')
    expect(await foldedApprovalPolicy(memoryCtx, ctx, started.childId, loaded.events)).toBe('never')
    expect(ctx.approval.overrideOf(parent.session)).toBeUndefined()
    const runtimeContext = loaded.events.find(
      (event): event is SessionEvent<'user/message'> => event.type === 'user/message'
        && event.data.source.kind === 'runtime-context',
    )
    const contextText = runtimeContext?.data.content
      .flatMap(block => block.type === 'text' ? [block.text] : [])
      .join('\n')
    expect(contextText).toContain('You are a delegated subagent')
  })

  it('captures policy at delegation before asynchronous child creation', { timeout: 20_000 }, async () => {
    const { ctx, parent, memoryCtx } = await setup([textResponse('child done')])
    setSandboxMode(parent.session, 'read-only')

    const starting = ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    // A parent switch after the synchronous capture belongs to the parent's
    // future, not to this child.
    setSandboxMode(parent.session, 'danger-full-access')
    const started = await starting

    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(ctx.sandboxPolicy.overrideOf(parent.session)).toBe('danger-full-access')
    expect(await foldedSandboxMode(memoryCtx, ctx, started.childId, loaded.events)).toBe('read-only')
  })

  it('leaves an unswitched sandbox on the deployment default while still pinning approval', { timeout: 20_000 }, async () => {
    const { ctx, parent, memoryCtx } = await setup([textResponse('child done')])

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(policyEvents(loaded.events)).toMatchObject([
      { type: 'approval/policy', data: { policy: 'never', source: 'delegation' } },
    ])
    expect(await foldedSandboxMode(memoryCtx, ctx, started.childId, loaded.events)).toBeNull()
  })

  it('pins approval after the fork prefix of an unswitched fork child', { timeout: 20_000 }, async () => {
    const { ctx, parent, memoryCtx } = await setup([textResponse('parent turn'), textResponse('forked child')])
    parent.followup(createUserMessage({
      content: [{ type: 'text', text: 'parent work' }],
      source: { kind: 'user' },
    }))
    await parent.whenIdle()

    const started = await ctx.subagents.startActivation({ ...startSpec(parent, 'fork'), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.inheritedEventCount).toBeGreaterThan(0)
    expect(policyEvents(loaded.events)).toMatchObject([
      { type: 'approval/policy', data: { policy: 'never', source: 'delegation' } },
    ])
    expect(await foldedSandboxMode(memoryCtx, ctx, started.childId, loaded.events)).toBeNull()
  })

  it('lets a later child-side switch win over the delegation snapshot', { timeout: 20_000 }, async () => {
    const { ctx, parent, memoryCtx } = await setup([textResponse('child done')])
    setSandboxMode(parent.session, 'danger-full-access')
    let child: Agent | undefined
    ctx.on('agent/created', ({ agent }) => {
      if (agent !== parent) child = agent
    })

    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    if (child === undefined) throw new Error('expected the continuable child to be created')
    expect(ctx.sandboxPolicy.overrideOf(child.session)).toBe('danger-full-access')
    // Last event wins: the child's own runtime switch beats the seeded snapshot.
    setSandboxMode(child.session, 'read-only')
    expect(ctx.sandboxPolicy.overrideOf(child.session)).toBe('read-only')

    await waitNoActivation(ctx, started.childId)
    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(await foldedSandboxMode(memoryCtx, ctx, started.childId, loaded.events)).toBe('read-only')
  })

  it('cold-resumes on the persisted snapshot without re-capturing the parent', { timeout: 20_000 }, async () => {
    const { ctx, parent, memoryCtx } = await setup([textResponse('first'), textResponse('after resume')])
    setSandboxMode(parent.session, 'read-only')
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    // The parent widens AFTER the child was created; the resumed child keeps
    // the delegation-time snapshot from its own log.
    setSandboxMode(parent.session, 'danger-full-access')
    await subagentManager(ctx).deliverPrompt(started.childId, [{ type: 'text', text: 'continue please' }], {
      delivery: 'queue', source: { kind: 'user' }, signal: new AbortController().signal,
    })
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.events.filter(event => event.type === 'sandbox/mode')).toMatchObject([
      { data: { mode: 'read-only', source: 'delegation' } },
    ])
    expect(await foldedSandboxMode(memoryCtx, ctx, started.childId, loaded.events)).toBe('read-only')
    // The approval pin is seeded once at creation, never re-appended on resume.
    expect(loaded.events.filter(event => event.type === 'approval/policy')).toMatchObject([
      { data: { policy: 'never', source: 'delegation' } },
    ])
  })

  it('persists a sandbox change in the active step as a delegation override', { timeout: 20_000 }, async () => {
    const { ctx, parent, memoryCtx } = await setup(['hang', textResponse('forked child')])
    setSandboxMode(parent.session, 'workspace-write')
    parent.followup(createUserMessage({
      content: [{ type: 'text', text: 'parent work' }],
      source: { kind: 'user' },
    }))
    await vi.waitFor(() => { expect(ctx.agents.turnBoundaryOf(parent.session).lastStepBoundary?.kind).toBe('start') })
    setSandboxMode(parent.session, 'read-only')

    const started = await ctx.subagents.startActivation({ ...startSpec(parent, 'fork'), delivery: 'parent' })
    await waitNoActivation(ctx, started.childId)

    const loaded = await loadStoredSession(ctx.sessionPersistence, started.childId)
    expect(loaded.inheritedEventCount).toBeGreaterThan(0)
    expect(loaded.events.filter(event => event.type === 'sandbox/mode')).toMatchObject([
      { data: { mode: 'workspace-write' } },
      { data: { mode: 'read-only', source: 'delegation' } },
    ])
    expect(await foldedSandboxMode(memoryCtx, ctx, started.childId, loaded.events)).toBe('read-only')
  })
})
