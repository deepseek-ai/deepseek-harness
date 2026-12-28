/**
 * Delegation of execution hosts: a local child starts with the machines its parent may use, on the one the
 * parent's tool calls ran on. The real exec-host-policy service records both and binds the child's tool calls; no
 * host is contacted.
 */
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Agent, AgentSetup } from '@deepseek-ai/dsh-agent'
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
  if (hosts?.[0] !== undefined) await useHosts(ctx, parent, hosts, hosts[0])
  // A completed turn gives a fork child an inherited prefix that holds the parent's records.
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent turn' }], source: { kind: 'user' } }))
  await parent.whenIdle()
  return { ctx, parent, origin, other, adapter, bound }
}

/** Record the machines a Session may use and the one its tool calls run on, as a Host plugin does for a person. */
async function useHosts(ctx: Context, agent: Agent, hosts: readonly AllowedHost[], current: AllowedHost): Promise<void> {
  ctx.execHostPolicy.setAllowedHosts(agent.session, hosts)
  await ctx.execHostPolicy.setCurrentHost(agent, current)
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

/** Wait until a child released its Activation, which a cold resume and a read of its stored log need. */
const settled = (ctx: Context, id: SessionId) => vi.waitFor(() => { expect(ctx.agents.get(id)).toBeUndefined() }, { timeout: 5_000 })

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
    await useHosts(ctx, parent, [LOCAL_HOST], LOCAL_HOST)
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([BUILD_HOST, LOCAL_HOST])
    expect(ctx.workingDirectory.host(child.session)).toEqual({ id: 'build', cwd: '/srv/app' })
    await run.dispose()
  })

  it('applies host changes during the current step over the inherited hosts', async () => {
    const { ctx, parent } = await fixture([textResponse('child')], [BUILD_HOST, LOCAL_HOST])
    parent.session.append('turn/start', { turn: 2 })
    parent.session.append('step/start', { turn: 2, step: 1 })
    await useHosts(ctx, parent, [CI_HOST], CI_HOST)
    const starting = start(ctx, 'fork', parent)
    parent.session.append('step/end', { turn: 2, step: 1 })
    parent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const run = await starting
    await run.result
    const child = run.localAgent
    expect(child.session.header.isSeeded).toBe(true)
    expect(recorded(await child.session.readEvents(undefined, child.session.inheritedEventCount))).toEqual({
      lists: [[BUILD_HOST, LOCAL_HOST]], selections: ['build'],
    })
    expect(ownRecords(child.session)).toEqual({ lists: [[CI_HOST]], selections: ['ci'] })
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([CI_HOST])
    expect(ctx.workingDirectory.host(child.session)).toEqual({ id: 'ci', cwd: '/srv/ci' })
    await run.dispose()
  })

  it('inherits a switch to the local host after the last turn without recording it again', async () => {
    const { ctx, parent } = await fixture([textResponse('child')], [BUILD_HOST, LOCAL_HOST])
    await useHosts(ctx, parent, [LOCAL_HOST], LOCAL_HOST)
    const starting = start(ctx, 'fork', parent)
    ctx.execHostPolicy.setAllowedHosts(parent.session, [CI_HOST])
    const run = await starting
    await run.result
    const child = run.localAgent
    expect(child.session.header.isSeeded).toBe(true)
    expect(recorded(await child.session.readEvents(undefined, child.session.inheritedEventCount))).toEqual({
      lists: [[BUILD_HOST, LOCAL_HOST], [LOCAL_HOST]], selections: ['build', null],
    })
    expect(ownRecords(child.session)).toEqual({ lists: [], selections: [] })
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([LOCAL_HOST])
    expect(ctx.workingDirectory.host(child.session)).toBeUndefined()
    await run.dispose()
  })

  it.each(['spawn', 'fork'])('%s starts in another local directory while its parent\'s calls run on the local machine', async (provider) => {
    const { ctx, parent, other } = await fixture([textResponse('child')], [LOCAL_HOST, BUILD_HOST])
    const run = await start(ctx, provider, parent, other)
    await run.result
    const child = run.localAgent
    expect(ctx.workingDirectory.get(child.session)).toBe(other)
    expect(ctx.execHostPolicy.allowedHosts(child.session)).toEqual([LOCAL_HOST, BUILD_HOST])
    expect(ctx.workingDirectory.host(child.session)).toBeUndefined()
    await run.dispose()
  })

  it.each(['spawn', 'fork'])('%s starts in no other directory than its parent\'s while the parent\'s calls run on an execution host', async (provider) => {
    const { ctx, parent, origin, other, adapter } = await fixture([textResponse('child')], [BUILD_HOST, LOCAL_HOST])
    const requests = adapter.requests.length
    await expect(start(ctx, provider, parent, other)).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'EXEC_HOST_CWD_UNSUPPORTED',
      message: `the child cannot start in ${JSON.stringify(other)}: a child that starts on its parent's execution host starts only in its parent's directory ${JSON.stringify(origin)}`,
    })
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
    expect(adapter.requests).toHaveLength(requests)
    // A path that normalizes to the parent's own directory does not name another one.
    const run = await start(ctx, provider, parent, `${origin}${sep}.`)
    await run.result
    expect(ctx.workingDirectory.get(run.localAgent.session)).toBe(origin)
    expect(ctx.workingDirectory.host(run.localAgent.session)).toEqual({ id: 'build', cwd: '/srv/app' })
    await run.dispose()
  })

  it('starts a child that names no directory from a parent whose recorded directory is not a normalized path', async () => {
    const { ctx, origin } = await fixture([textResponse('child')])
    const { agent: parent } = await ctx.agents.create({
      sessionId: brandString<SessionId>('exec-hosts-spelled-parent'),
      meta: { cwd: `${origin}${sep}` },
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    await useHosts(ctx, parent, [BUILD_HOST, LOCAL_HOST], BUILD_HOST)
    const run = await start(ctx, 'spawn', parent)
    await run.result
    expect(ctx.workingDirectory.host(run.localAgent.session)).toEqual({ id: 'build', cwd: '/srv/app' })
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
    await settled(ctx, started.childId)
    await useHosts(ctx, parent, [LOCAL_HOST], LOCAL_HOST)
    await ctx.subagents.sendMessage(parent, started.childId, [{ type: 'text', text: 'continue' }], { signal })
    await settled(ctx, started.childId)
    using observed = await ctx.sessionQuery.observeSession(started.childId)
    expect(recorded(observed.events)).toEqual({ lists: [[BUILD_HOST, LOCAL_HOST]], selections: ['build'] })
  })

  /** Start a child whose setup context has no exec-host-policy service. */
  const startWithoutService = (ctx: Context, parent: Agent, childId: SessionId, provider = 'spawn') => {
    const isolate = (setup?: AgentSetup): AgentSetup =>
      (childCtx, child) => setup?.(childCtx.isolate('execHostPolicy'), child)
    const create = ctx.agents.create.bind(ctx.agents)
    const fromData = ctx.agents.createFromData.bind(ctx.agents)
    const creation = vi.spyOn(ctx.agents, 'create').mockImplementation(options =>
      create({ ...options, setup: isolate(options?.setup) }))
    const fork = vi.spyOn(ctx.agents, 'createFromData').mockImplementation((data, options) =>
      fromData(data, { ...options, setup: isolate(options?.setup) }))
    onTestFinished(() => {
      creation.mockRestore()
      fork.mockRestore()
    })
    return ctx.subagents.startActivation({
      delivery: 'caller', provider, label: 'no exec hosts service', childId,
      parent, prompt: [{ type: 'text', text: 'child' }], signal: new AbortController().signal,
    })
  }

  it.each([
    ['runs its calls on an execution host', [BUILD_HOST, LOCAL_HOST]],
    ['may use an execution host', [LOCAL_HOST, BUILD_HOST]],
  ] as const)('rolls back a local child whose setup realm has no exec-host-policy service while its parent %s, before the child records an event', async (_case, hosts) => {
    const { ctx, parent, adapter } = await fixture([], hosts)
    const beforeSessions = ctx.sessions.list().length
    const requests = adapter.requests.length
    const childId = brandString<SessionId>('missing-exec-hosts-service')
    await expect(startWithoutService(ctx, parent, childId)).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'EXEC_HOSTS_UNAVAILABLE',
      message: 'the child cannot inherit its parent\'s execution hosts: its tool calls can run only on the local machine',
    })
    expect(ctx.agents.list().map(agent => agent.id)).toEqual([parent.id])
    expect(ctx.sessions.list()).toHaveLength(beforeSessions)
    expect(adapter.requests).toHaveLength(requests)
    // The refusal precedes the child's first append, so no stored Session keeps the id.
    expect(await ctx.sessionPersistence.stat(childId)).toBeUndefined()
  })

  it('leaves a refused fork child the history it inherited, and no event of its own', async () => {
    const { ctx, parent } = await fixture([], [BUILD_HOST, LOCAL_HOST])
    const childId = brandString<SessionId>('missing-exec-hosts-service-fork')
    await expect(startWithoutService(ctx, parent, childId, 'fork')).rejects.toMatchObject({ code: 'EXEC_HOSTS_UNAVAILABLE' })
    // A fork child's Session is stored with its inherited history when it is created, before its setup runs.
    using observed = await ctx.sessionQuery.observeSession(childId)
    expect(observed.events.length).toBeGreaterThan(0)
    expect(observed.events.map(event => event.type)).not.toContain('subagent/descriptor')
  })

  it('starts a local child without the exec-host-policy service when its parent only uses the local machine', async () => {
    const { ctx, parent } = await fixture([textResponse('child')])
    const childId = brandString<SessionId>('local-only-without-service')
    await startWithoutService(ctx, parent, childId)
    await settled(ctx, childId)
    using observed = await ctx.sessionQuery.observeSession(childId)
    expect(recorded(observed.events).lists).toEqual([])
  })
})
