import { startTestActivation } from './local-activation.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as Fork from '@deepseek-ai/dsh-subagent-fork-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime from '../src/index.ts'
import { TestSessionQuery } from './test-session-query.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

async function fixture() {
  // Canonical, so a child that stays in its parent's directory records no move.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-child-directory-')))
  const origin = join(root, 'origin')
  const first = join(origin, 'first')
  const second = join(origin, 'second')
  await mkdir(first, { recursive: true })
  await mkdir(second)
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions') })
  await ctx.plugin(TestSessionQuery)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  await ctx.plugin(Fork, { providerName: 'fork' })
  const adapter = new MockAdapter([textResponse('parent'), textResponse('child'), textResponse('continued')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const { agent: parent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('directory-parent'),
    meta: { cwd: origin },
    agentOptions: { provider: 'mock', model: 'mock' },
  })
  return { ctx, parent, origin, first, second, adapter }
}

/** A saved environment a parent Session follows, with its other directories. */
const ENVIRONMENT = { id: 'env-a', additionalRoots: ['/x', '/y'] }

/** The `workspace-root/change` data a child appended itself, after the events it inherited. */
const ownRootChanges = (child: Agent) => child.session.snapshotEvents().slice(child.session.inheritedEventCount)
  .flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])

/** Run one turn of `agent`, so a fork started afterwards inherits every event recorded before the call. */
async function completeTurn(agent: Agent): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'complete a turn' }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

/** Start one child of `parent` in its current directory and wait for the child's result. */
async function runChild(ctx: Context, provider: string, parent: Agent) {
  const run = await startTestActivation(ctx, provider, {
    parent, prompt: [{ type: 'text', text: 'child' }], signal: new AbortController().signal,
  })
  await run.result
  return run
}

describe('subagent working directories', () => {
  it.each(['spawn', 'fork'])('%s inherits current directory independently of origin and inherited history', async (provider) => {
    const { ctx, parent, origin, first, second } = await fixture()
    await ctx.workingDirectory.set(parent, first)
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'record first directory' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const selected = await ctx.workingDirectory.set(parent, second)
    const run = await startTestActivation(ctx, provider, {
      parent, prompt: [{ type: 'text', text: 'child' }], signal: new AbortController().signal,
    })
    await run.result
    const child = run.localAgent
    expect(child.session.header.cwd).toBe(origin)
    expect(ctx.workingDirectory.get(child.session)).toBe(selected)
    await ctx.workingDirectory.set(parent, first)
    expect(ctx.workingDirectory.get(child.session)).toBe(selected)
    await run.dispose()
  })

  it.each(['spawn', 'fork'])('%s gives the child the saved environment its parent follows at creation, in one event', async (provider) => {
    const { ctx, parent, origin } = await fixture()
    // The parent starts following the environment after its last completed turn, so no inherited history records it.
    await completeTurn(parent)
    ctx.workingDirectory.setEnvironment(parent.session, ENVIRONMENT)
    const run = await runChild(ctx, provider, parent)
    const child = run.localAgent
    expect(ctx.workingDirectory.environment(child.session)).toEqual(ENVIRONMENT)
    expect(ownRootChanges(child)).toEqual([{ cwd: origin, environment: ENVIRONMENT }])
    // The child keeps what it copied when the parent's record changes afterwards.
    ctx.workingDirectory.setEnvironment(parent.session, { id: ENVIRONMENT.id, additionalRoots: [] })
    expect(ctx.workingDirectory.environment(child.session)).toEqual(ENVIRONMENT)
    await run.dispose()
  })

  it('spawn records the saved environment after the child\'s move into the directory its parent moved to', async () => {
    const { ctx, parent, first } = await fixture()
    ctx.workingDirectory.setEnvironment(parent.session, ENVIRONMENT)
    const selected = await ctx.workingDirectory.set(parent, first)
    const run = await runChild(ctx, 'spawn', parent)
    const child = run.localAgent
    expect(ctx.workingDirectory.get(child.session)).toBe(selected)
    expect(ctx.workingDirectory.environment(child.session)).toEqual(ENVIRONMENT)
    expect(ownRootChanges(child)).toEqual([{ cwd: selected }, { cwd: selected, environment: ENVIRONMENT }])
    await run.dispose()
  })

  it.each(['spawn', 'fork'])('%s child of a parent that follows no saved environment follows none and records no directory event', async (provider) => {
    const { ctx, parent } = await fixture()
    await completeTurn(parent)
    const run = await runChild(ctx, provider, parent)
    const child = run.localAgent
    expect(ctx.workingDirectory.environment(child.session)).toBeUndefined()
    expect(ownRootChanges(child)).toEqual([])
    await run.dispose()
  })

  it('fork adds no directory event when the inherited history already records the saved environment the parent follows', async () => {
    const { ctx, parent, origin } = await fixture()
    ctx.workingDirectory.setEnvironment(parent.session, ENVIRONMENT)
    await completeTurn(parent)
    const run = await runChild(ctx, 'fork', parent)
    const child = run.localAgent
    const inherited = child.session.snapshotEvents().slice(0, child.session.inheritedEventCount)
    expect(inherited.flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])).toEqual([{ cwd: origin, environment: ENVIRONMENT }])
    expect(ctx.workingDirectory.environment(child.session)).toEqual(ENVIRONMENT)
    expect(ownRootChanges(child)).toEqual([])
    await run.dispose()
  })

  it('fork records the directories the parent follows at creation when they changed after the inherited history', async () => {
    const { ctx, parent, origin } = await fixture()
    ctx.workingDirectory.setEnvironment(parent.session, ENVIRONMENT)
    await completeTurn(parent)
    const narrowed = { id: ENVIRONMENT.id, additionalRoots: [] }
    ctx.workingDirectory.setEnvironment(parent.session, narrowed)
    const run = await runChild(ctx, 'fork', parent)
    const child = run.localAgent
    expect(ctx.workingDirectory.environment(child.session)).toEqual(narrowed)
    expect(ownRootChanges(child)).toEqual([{ cwd: origin, environment: narrowed }])
    await run.dispose()
  })

  it.each(['spawn', 'fork'])('%s records no saved environment for the child of a parent that follows none', async (provider) => {
    const { ctx, parent } = await fixture()
    await completeTurn(parent)
    const run = await runChild(ctx, provider, parent)
    expect(ctx.workingDirectory.environment(run.localAgent.session)).toBeUndefined()
    await run.dispose()
  })

  it.each(['relative', 'absolute'])('retains an explicit %s directory when a continuable child cold-resumes', async (form) => {
    const { ctx, parent, origin, first, second } = await fixture()
    const selected = await realpath(second)
    const started = await ctx.subagents.startActivation({
      delivery: 'caller',
      provider: 'spawn', label: 'directory child',
      parent, cwd: form === 'absolute' ? second : 'second', prompt: [{ type: 'text', text: 'child' }],
      signal: new AbortController().signal,
    })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeUndefined() })
    await ctx.workingDirectory.set(parent, first)
    await ctx.subagents.sendMessage(parent, started.childId, [{ type: 'text', text: 'continue' }], {
      signal: new AbortController().signal,
    })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeUndefined() })
    using observed = await ctx.sessionQuery.observeSession(started.childId)
    expect(observed.header.cwd).toBe(origin)
    const last = observed.events.findLast(event => event.type === 'workspace-root/change')
    expect(last?.data).toMatchObject({ cwd: selected })
  })

  it('rolls back a local child whose setup realm has no directory service', async () => {
    const { ctx, parent, second, adapter } = await fixture()
    const beforeSessions = ctx.sessions.list().length
    const childId = brandString<SessionId>('missing-directory-service')
    const create = ctx.agents.create.bind(ctx.agents)
    const creation = vi.spyOn(ctx.agents, 'create').mockImplementation(options => create({
      ...options,
      setup: (childCtx, child) => options.setup?.(childCtx.isolate('workingDirectory'), child),
    }))
    try {
      await expect(ctx.subagents.startActivation({
        delivery: 'caller',
        provider: 'spawn', label: 'unavailable directory service', childId,
        parent, cwd: second, prompt: [{ type: 'text', text: 'child' }],
        signal: new AbortController().signal,
      })).rejects.toMatchObject({
        name: 'SubagentError',
        code: 'WORKING_DIRECTORY_UNAVAILABLE',
        message: expect.stringMatching(/subagents require the working-directory service/) as string,
      })

      expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
      expect(parent.session.snapshotEvents().filter(event => event.type === 'subagent/catalog')).toEqual([])
      expect(ctx.sessions.list()).toHaveLength(beforeSessions)
      expect(adapter.requests).toEqual([])
    } finally {
      creation.mockRestore()
    }
  })
})
