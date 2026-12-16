/**
 * Delegation of execution hosts: a local child starts with the machines its parent may use, on the one the
 * parent's tool calls ran on. The real exec-host-policy service records both and binds the child's tool calls; no
 * host is contacted.
 */
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import * as Fork from '@deepseek-ai/dsh-subagent-fork-in-process'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as ExecHostPolicy from '@deepseek-ai/dsh-exec-host-policy'
import type { AllowedHost } from '@deepseek-ai/dsh-exec-host-policy'
import { defineTool, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime from '../src/index.ts'
import { startTestActivation } from './local-activation.ts'
import { TestSessionQuery } from './test-session-query.ts'

const LOCAL_HOST: AllowedHost = { kind: 'local' }
const BUILD_HOST: AllowedHost = { kind: 'exec-host', id: 'build', cwd: '/srv/app' }
const CI_HOST: AllowedHost = { kind: 'exec-host', id: 'ci', cwd: '/srv/ci' }

type Script = ConstructorParameters<typeof MockAdapter>[0]

/**
 * Boot the subagent runtime over the real exec-host-policy service, with a parent that completed one turn.
 * @param script - model responses after the parent's own turn, in request order.
 * @param hosts - the parent's allowed hosts, first the one its calls run on; omitted for a parent that never left
 *   the local machine.
 */
async function fixture(script: Script, hosts?: readonly AllowedHost[]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-child-exec-hosts-')))
  const origin = join(root, 'origin')
  const other = join(origin, 'other')
  await mkdir(other, { recursive: true })
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions') })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(ExecHostRegistry)
  await ctx.plugin(ExecHostPolicy, ExecHostPolicy.Config({}))
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  await ctx.plugin(Fork, { providerName: 'fork' })
  /** Targets of the calls a model made to the probe tool, which runs wherever its Session's calls run. */
  const bound: (ToolHostTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name: 'bound_probe', description: 'Probe.', parameters: {}, host: 'bound',
    output: { schema: { type: 'null' }, render: () => [] },
    execute: (_args, exec) => { bound.push(exec.host); return Promise.resolve(null) },
  }))
  const adapter = new MockAdapter([textResponse('parent'), ...script])
  ctx.llm.registerAdapter(['mock'], adapter)
  const { agent: parent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('exec-hosts-parent'),
    meta: { cwd: origin },
    agentOptions: { provider: 'mock', model: 'mock' },
  })
  // The service records both without contacting a host, so these handles need no daemon.
  if (hosts?.[0] !== undefined) useHosts(ctx, parent.session, hosts, hosts[0])
  // A completed turn gives a fork child an inherited prefix that holds the parent's records.
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent turn' }], source: { kind: 'user' } }))
  await parent.whenIdle()
  return { ctx, parent, origin, other, adapter, bound }
}

/** Record the machines a Session may use and the one its tool calls run on, as a Host plugin does for a person. */
function useHosts(ctx: Context, session: Session, hosts: readonly AllowedHost[], current: AllowedHost): void {
  ctx.execHostPolicy.setAllowedHosts(session, hosts)
  ctx.execHostPolicy.setCurrentHost(session, current)
}

/** The allowed-hosts lists and host selections among some events, in log order. */
function recorded(events: readonly SessionEvent[]) {
  const lists = events.flatMap((event) => {
    const record = pluginRecordOf(event)
    return record?.type === 'plugin:exec-host-policy/allowed-hosts' ? [(record.data as { hosts: AllowedHost[] }).hosts] : []
  })
  const selections = events.flatMap(event => event.type === 'workspace-root/change' ? [event.data.host?.id ?? null] : [])
  return { lists, selections }
}

/** What a child itself recorded, after the prefix it inherited from its parent. */
const ownRecords = (session: Session) => recorded(session.snapshotEvents().slice(session.inheritedEventCount))

const start = (ctx: Context, provider: string, parent: Agent, cwd?: string) => startTestActivation(ctx, provider, {
  parent, prompt: [{ type: 'text', text: 'child' }], ...cwd === undefined ? {} : { cwd },
})

describe('subagent execution hosts', () => {
  it.each(['spawn', 'fork'])('%s runs its tool calls on its parent\'s host with its parent\'s allowed hosts, and keeps them when the parent changes', async (provider) => {
    const { ctx, parent, bound } = await fixture(
      [toolCallResponse('probe', 'bound_probe', {}), textResponse('child done')], [BUILD_HOST, LOCAL_HOST],
    )
    const run = await start(ctx, provider, parent)
    await run.result
    const child = run.localAgent
    expect(child.session.header.isSeeded).toBe(provider === 'fork')
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([BUILD_HOST, LOCAL_HOST])
    expect(bound).toEqual([{ id: 'build', cwd: '/srv/app' }])
    // A fork child inherited both values in its prefix, so it records neither again.
    expect(ownRecords(child.session)).toEqual(provider === 'fork'
      ? { lists: [], selections: [] }
      : { lists: [[BUILD_HOST, LOCAL_HOST]], selections: ['build'] })
    useHosts(ctx, parent.session, [LOCAL_HOST], LOCAL_HOST)
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([BUILD_HOST, LOCAL_HOST])
    expect(ctx.workingDirectory.host(child.session)).toEqual({ id: 'build', cwd: '/srv/app' })
    await run.dispose()
  })

  it('gives a fork child the hosts its parent has when the delegation starts, over those its prefix inherited', async () => {
    const { ctx, parent } = await fixture([textResponse('child')], [BUILD_HOST, LOCAL_HOST])
    // The parent changes after the turn the child's prefix ends at.
    useHosts(ctx, parent.session, [CI_HOST], CI_HOST)
    const run = await start(ctx, 'fork', parent)
    await run.result
    const child = run.localAgent
    expect(child.session.header.isSeeded).toBe(true)
    expect(recorded(child.session.snapshotEvents().slice(0, child.session.inheritedEventCount)).lists).toEqual([[BUILD_HOST, LOCAL_HOST]])
    expect(ownRecords(child.session)).toEqual({ lists: [[CI_HOST]], selections: ['ci'] })
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([CI_HOST])
    expect(ctx.workingDirectory.host(child.session)).toEqual({ id: 'ci', cwd: '/srv/ci' })
    await run.dispose()
  })

  it('gives a fork child the local host its parent uses now over the host its prefix inherited', async () => {
    const { ctx, parent } = await fixture([textResponse('child')], [BUILD_HOST, LOCAL_HOST])
    useHosts(ctx, parent.session, [LOCAL_HOST], LOCAL_HOST)
    const run = await start(ctx, 'fork', parent)
    await run.result
    const child = run.localAgent
    expect(child.session.header.isSeeded).toBe(true)
    expect(recorded(child.session.snapshotEvents().slice(0, child.session.inheritedEventCount)).selections).toEqual(['build'])
    expect(ownRecords(child.session)).toEqual({ lists: [[LOCAL_HOST]], selections: [null] })
    expect(ctx.workingDirectory.host(child.session)).toBeUndefined()
    await run.dispose()
  })

  it.each(['spawn', 'fork'])('%s keeps its parent\'s host when it starts in another local directory', async (provider) => {
    const { ctx, parent, other } = await fixture([textResponse('child')], [BUILD_HOST, LOCAL_HOST])
    const run = await start(ctx, provider, parent, other)
    await run.result
    const child = run.localAgent
    expect(ctx.workingDirectory.get(child.session)).toBe(other)
    // The child's directory change carries the host its delegation captured.
    expect(ownRecords(child.session).selections).toEqual(['build'])
    expect(ctx.workingDirectory.host(child.session)).toEqual({ id: 'build', cwd: '/srv/app' })
    await run.dispose()
  })

  it.each(['spawn', 'fork'])('%s starts the child on its parent\'s current host, also one the parent\'s list does not hold', async (provider) => {
    const { ctx, parent } = await fixture([textResponse('child')], [BUILD_HOST, LOCAL_HOST])
    // The list changes while the parent's calls stay on the build host.
    ctx.execHostPolicy.setAllowedHosts(parent.session, [LOCAL_HOST, CI_HOST])
    const run = await start(ctx, provider, parent)
    await run.result
    const child = run.localAgent
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([LOCAL_HOST, CI_HOST])
    expect(ctx.workingDirectory.host(child.session)).toEqual({ id: 'build', cwd: '/srv/app' })
    await run.dispose()
  })

  it('records the hosts once: a cold resume keeps the child\'s own hosts and copies nothing from its parent', async () => {
    const { ctx, parent } = await fixture([textResponse('child'), textResponse('continued')], [BUILD_HOST, LOCAL_HOST])
    const signal = new AbortController().signal
    const started = await ctx.subagents.startActivation({
      delivery: 'caller', provider: 'spawn', label: 'continuable child', parent, prompt: [{ type: 'text', text: 'child' }], signal,
    })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeUndefined() })
    useHosts(ctx, parent.session, [LOCAL_HOST], LOCAL_HOST)
    await ctx.subagents.sendMessage(parent, started.childId, [{ type: 'text', text: 'continue' }], { signal })
    await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeUndefined() })
    using observed = await ctx.sessionQuery.observeSession(started.childId)
    expect(recorded(observed.events)).toEqual({ lists: [[BUILD_HOST, LOCAL_HOST]], selections: ['build'] })
  })

  /** Start a child whose setup context has no exec-host-policy service. */
  const startWithoutService = (ctx: Context, parent: Agent, childId: SessionId) => {
    const create = ctx.agents.create.bind(ctx.agents)
    const creation = vi.spyOn(ctx.agents, 'create').mockImplementation(options => create({
      ...options,
      setup: (childCtx, child) => options.setup?.(childCtx.isolate('execHostPolicy'), child),
    }))
    onTestFinished(() => { creation.mockRestore() })
    return ctx.subagents.startActivation({
      delivery: 'caller', provider: 'spawn', label: 'no exec hosts service', childId,
      parent, prompt: [{ type: 'text', text: 'child' }], signal: new AbortController().signal,
    })
  }

  it('rolls back a local child whose setup realm has no exec-host-policy service while its parent uses an execution host', async () => {
    const { ctx, parent, adapter } = await fixture([], [BUILD_HOST, LOCAL_HOST])
    const beforeSessions = ctx.sessions.list().length
    const requests = adapter.requests.length
    await expect(startWithoutService(ctx, parent, brandString<SessionId>('missing-exec-hosts-service'))).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'EXEC_HOSTS_UNAVAILABLE',
      message: expect.stringMatching(/cannot inherit its parent's execution hosts/) as string,
    })
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
    expect(ctx.sessions.list()).toHaveLength(beforeSessions)
    expect(adapter.requests).toHaveLength(requests)
  })

  it('starts a local child without the exec-host-policy service when its parent only uses the local machine', async () => {
    const { ctx, parent } = await fixture([textResponse('child')])
    const childId = brandString<SessionId>('local-only-without-service')
    await startWithoutService(ctx, parent, childId)
    await vi.waitFor(() => { expect(ctx.agents.get(childId)).toBeUndefined() })
    using observed = await ctx.sessionQuery.observeSession(childId)
    expect(recorded(observed.events).lists).toEqual([])
  })
})
