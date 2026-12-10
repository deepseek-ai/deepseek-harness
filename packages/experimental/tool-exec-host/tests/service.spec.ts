/**
 * The `toolExecHosts` service a Host plugin uses to record the hosts a Session may use, the delegation a child
 * Session copies, and the `allowHostSwitch` setting that decides whether the model also reaches `change_host`.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService, unsupportedInbox, unsupportedModel, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-experimental-worktree'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as ToolExecHost from '../src/index.ts'
import type { AllowedHost, AllowedHostsRecord } from '../src/index.ts'
import { registerInProcessExecHost } from './fixtures/in-process-exec-host.ts'

let context: Context | undefined
let directory: string | undefined
let nextCall = 0
/** The Session's local working directory, which is the boot's temporary directory. */
let LOCAL = '/local/project'

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

async function boot(config: Partial<ToolExecHost.Config> = {}): Promise<Context> {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-tool-exec-hosts-')))
  const ctx = new Context()
  context = ctx
  await ctx.plugin(MemorySessionDataService)
  LOCAL = directory
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(ExecHostRegistry)
  registerInProcessExecHost(ctx, 'build', 'Build box')
  await ctx.plugin(LocalFileSystem, { cwd: directory })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: directory })
  await ctx.plugin(NativeRoot)
  await ctx.plugin(ToolExecHost, ToolExecHost.Config(config))
  return ctx
}

async function agent(ctx: Context): Promise<Agent> {
  const id = brandString<SessionId>(`tool-exec-hosts-agent-${++nextCall}`)
  const value: Agent = {
    id, options: {}, session: await createUnpublishedSession(ctx, { id }), model: unsupportedModel(), inbox: unsupportedInbox(),
    status: 'idle', ctx: ctx.plugin(() => {}).ctx,
    followup: () => {}, steer: () => {}, inject: () => {}, send: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await registerTestAgent(ctx, value)
  return value
}

/** A tool that records the target of each call. */
function probe(ctx: Context): (ToolHostTarget | undefined)[] {
  const seen: (ToolHostTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name: 'bound_probe', description: 'Probe.', parameters: {}, host: 'bound',
    output: { schema: { type: 'null' }, render: () => [] },
    execute: (_args, exec) => { seen.push(exec.host); return Promise.resolve(null) },
  }))
  return seen
}

const callProbe = (ctx: Context, owner: Agent) => executeToolFixture(ctx, {
  name: 'bound_probe', callId: ToolCallId(`call-${++nextCall}`), arguments: {}, signal: new AbortController().signal, agent: owner,
})

const selections = (owner: Agent) => owner.session.snapshotEvents().flatMap((event) => {
  if (event.type !== 'workspace-root/change') return []
  const { host } = event.data
  return [host === undefined ? { host: null } : { host: host.id, cwd: host.cwd }]
})

describe('allowHostSwitch', () => {
  it('offers no model tool by default and reports that to other plugins, keeping Host selection available', async () => {
    const ctx = await boot()
    expect(ctx.tools.get('change_host')).toBeUndefined()
    expect(ctx.tools.get('list_host')).toBeUndefined()
    expect(ctx.toolExecHosts.allowHostSwitch).toBe(false)
    expect(ctx.toolExecHosts.localAlias).toBe('local')
  })

  it('offers both model tools when enabled and reports that to other plugins', async () => {
    const ctx = await boot({ allowHostSwitch: true, localAlias: 'here' })
    expect(ctx.tools.get('change_host')).toBeDefined()
    expect(ctx.tools.get('list_host')).toBeDefined()
    expect(ctx.toolExecHosts.allowHostSwitch).toBe(true)
    expect(ctx.toolExecHosts.localAlias).toBe('here')
  })
})

/** Appended allowed-hosts records, each with the complete list it carries. */
const lists = (owner: Agent) => owner.session.snapshotEvents().flatMap((event) => {
  const record = pluginRecordOf(event)
  return record?.type === 'plugin:tool-exec-host/allowed-hosts' ? [(record.data as AllowedHostsRecord).hosts] : []
})

const LOCAL_HOST: AllowedHost = { kind: 'local' }
const build = (cwd: string): AllowedHost => ({ kind: 'exec-host', id: 'build', cwd })

describe('toolExecHosts service', () => {
  it('allows the local machine alone before a list is recorded, then exactly the hosts a Host plugin records', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx)
    expect(ctx.toolExecHosts.allowedHosts(owner.session)).toEqual([LOCAL_HOST])
    await callProbe(ctx, owner)
    await expect(ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!)])).resolves.toEqual([build(directory!)])
    expect(ctx.toolExecHosts.allowedHosts(owner.session)).toEqual([build(directory!)])
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: directory })
    await callProbe(ctx, owner)
    expect(bound).toEqual([undefined, { id: 'build', cwd: directory }])
    expect(lists(owner)).toEqual([[build(directory!)]])
    // The selection keeps the Session's local directory in the event.
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }])
  })

  it('returns to the local machine with a local-only list, recording only an effective change', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx)
    await expect(ctx.toolExecHosts.setAllowedHosts(owner.session, [LOCAL_HOST])).resolves.toEqual([LOCAL_HOST])
    expect(lists(owner)).toEqual([])
    expect(selections(owner)).toEqual([])
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!)])
    // The same list and current host a second time record nothing.
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!)])
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [LOCAL_HOST])
    expect(ctx.toolExecHosts.allowedHosts(owner.session)).toEqual([LOCAL_HOST])
    expect(ctx.workingDirectory.host(owner.session)).toBeUndefined()
    await callProbe(ctx, owner)
    expect(bound).toEqual([undefined])
    expect(lists(owner)).toEqual([[build(directory!)], [LOCAL_HOST]])
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }, { host: null }])
  })

  it('moves the calls when the list is unchanged and only the current host differs', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    // A selection without a list, as `change_host` records it.
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: directory! } })
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [LOCAL_HOST])
    expect(ctx.workingDirectory.host(owner.session)).toBeUndefined()
    // The list equals the one a log without a record means, so only the move is recorded.
    expect(lists(owner)).toEqual([])
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }, { host: null }])
  })

  it('moves the calls to another directory of the same host, and records the canonical directory the host reports', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const { mkdir } = await import('node:fs/promises')
    const nested = join(directory!, 'nested')
    await mkdir(nested)
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!)])
    // The requested spelling is not canonical; the host's answer is what the list and the selection keep.
    const spelled = [nested, '..', 'nested'].join(sep)
    await expect(ctx.toolExecHosts.setAllowedHosts(owner.session, [build(spelled)])).resolves.toEqual([build(nested)])
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: nested })
    expect(lists(owner)).toEqual([[build(directory!)], [build(nested)]])
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }, { host: 'build', cwd: nested }])
  })

  it('runs the following calls on the first host of a list of several', async () => {
    const ctx = await boot()
    registerInProcessExecHost(ctx, 'ci', 'CI box')
    const owner = await agent(ctx)
    const ci: AllowedHost = { kind: 'exec-host', id: 'ci', cwd: directory! }
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [LOCAL_HOST, build(directory!)])
    // The local machine stays current, so only the list is recorded.
    expect(selections(owner)).toEqual([])
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [ci, LOCAL_HOST, build(directory!)])
    expect(ctx.toolExecHosts.allowedHosts(owner.session)).toEqual([ci, LOCAL_HOST, build(directory!)])
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'ci', cwd: directory })
    // The same hosts with another first host move the calls and record the new order.
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!), ci, LOCAL_HOST])
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: directory })
    expect(lists(owner)).toHaveLength(3)
  })

  it('refuses an empty list, a repeated host, a relative directory, an unknown host, the local host named as an execution host, and a missing directory', async () => {
    const ctx = await boot()
    registerInProcessExecHost(ctx, 'ci', 'CI box')
    const owner = await agent(ctx)
    const missing = join(directory!, 'missing')
    const cases: readonly (readonly [readonly AllowedHost[], string])[] = [
      [[], 'a Session needs at least one host for its tool calls'],
      [[LOCAL_HOST, LOCAL_HOST], 'the local machine is listed more than once'],
      [[build(directory!), build('/srv')], 'host "build" is listed more than once'],
      [[build('relative/dir')], 'directory "relative/dir" of host "build" must be absolute'],
      [[{ kind: 'exec-host', id: 'nowhere', cwd: '/srv' }], 'unknown host "nowhere"; available hosts: "local", "build", "ci"'],
      [[{ kind: 'exec-host', id: 'local', cwd: '/srv' }], 'host "local" is the local machine; list it as { kind: \'local\' } instead'],
      [[build(missing)], `${JSON.stringify(missing)} does not exist on host "build"`],
      // A later entry that fails leaves the earlier, valid one unrecorded.
      [[build(directory!), { kind: 'exec-host', id: 'ci', cwd: missing }], `${JSON.stringify(missing)} does not exist on host "ci"`],
    ]
    for (const [hosts, message] of cases) {
      await expect(ctx.toolExecHosts.setAllowedHosts(owner.session, hosts)).rejects.toEqual(expect.objectContaining({
        name: 'ToolExecHostSelectionError', code: 'TOOL_EXEC_HOST_SELECTION_INVALID', message: expect.stringContaining(message) as string,
      }))
    }
    expect(lists(owner)).toEqual([])
    expect(selections(owner)).toEqual([])
    expect(ctx.toolExecHosts.allowedHosts(owner.session)).toEqual([LOCAL_HOST])
  })

  it('reports a regular file as a directory that is not one', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const { writeFile } = await import('node:fs/promises')
    const file = join(directory!, 'file.txt')
    await writeFile(file, 'text')
    await expect(ctx.toolExecHosts.setAllowedHosts(owner.session, [build(file)]))
      .rejects.toThrow(`${JSON.stringify(file)} is not a directory on host "build"`)
  })

  it('refuses a Session that used the worktree plugin, also when the use is recorded during the directory check', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const worktree = { path: '/checkouts/a', branch: 'a', baseCommit: 'b', repositoryRoot: LOCAL }
    const pending = ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!)])
    // The first check passed; this record arrives while the execution host checks the directory.
    appendPluginRecord(owner.session, 'plugin:worktree/created', worktree)
    await expect(pending).rejects.toEqual(expect.objectContaining({ name: 'WorktreeSessionError', code: 'HOST_SWITCH_AFTER_WORKTREE' }))
    await expect(ctx.toolExecHosts.setAllowedHosts(owner.session, [LOCAL_HOST])).rejects.toEqual(expect.objectContaining({
      name: 'WorktreeSessionError', code: 'HOST_SWITCH_AFTER_WORKTREE',
    }))
    expect(lists(owner)).toEqual([])
    expect(selections(owner)).toEqual([])
  })

  it('fails loud on an execution host that has the name of the local host', async () => {
    const ctx = await boot()
    registerInProcessExecHost(ctx, 'local')
    const owner = await agent(ctx)
    await expect(ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!)]))
      .rejects.toThrow('execution host "local" has the name of the local host')
    expect(lists(owner)).toEqual([])
  })

  it('keeps the earlier list when a record carries a payload it cannot read', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    await ctx.toolExecHosts.setAllowedHosts(owner.session, [build(directory!)])
    appendPluginRecord(owner.session, 'plugin:tool-exec-host/allowed-hosts', { hosts: [] })
    expect(ctx.toolExecHosts.allowedHosts(owner.session)).toEqual([build(directory!)])
  })

  it('is removed with the plugin', async () => {
    const ctx = await boot()
    await context!.fiber.dispose()
    context = undefined
    expect(ctx.get('toolExecHosts')).toBeUndefined()
  })
})

describe('delegation', () => {
  it('copies the allowed hosts and the current host to a child without contacting a host', async () => {
    const ctx = await boot()
    const unregister = registerInProcessExecHost(ctx, 'ci', 'CI box')
    const ci: AllowedHost = { kind: 'exec-host', id: 'ci', cwd: directory! }
    const parent = await agent(ctx)
    const child = await agent(ctx)
    expect(ctx.toolExecHosts.delegationOf(parent.session)).toEqual({ hosts: [LOCAL_HOST], current: LOCAL_HOST })
    // A parent that never left the local machine records nothing on its child.
    ctx.toolExecHosts.delegate(child.session, ctx.toolExecHosts.delegationOf(parent.session))
    expect(lists(child)).toEqual([])
    expect(selections(child)).toEqual([])

    await ctx.toolExecHosts.setAllowedHosts(parent.session, [ci, LOCAL_HOST])
    const delegation = ctx.toolExecHosts.delegationOf(parent.session)
    expect(delegation).toEqual({ hosts: [ci, LOCAL_HOST], current: ci })
    // The host is unregistered before the child copies, so a copy that contacted it would fail.
    unregister()
    ctx.toolExecHosts.delegate(child.session, delegation)
    expect(ctx.toolExecHosts.allowedHosts(child.session)).toEqual([ci, LOCAL_HOST])
    expect(ctx.workingDirectory.host(child.session)).toEqual({ id: 'ci', cwd: directory })
    // Values the child's log already holds are not recorded again.
    ctx.toolExecHosts.delegate(child.session, delegation)
    expect(lists(child)).toEqual([[ci, LOCAL_HOST]])
    expect(selections(child)).toEqual([{ host: 'ci', cwd: directory }])
  })

  it('refuses a child whose log records worktree use before recording anything, unless its calls stay where they run', async () => {
    const ctx = await boot()
    const child = await agent(ctx)
    appendPluginRecord(child.session, 'plugin:worktree/created', { path: '/checkouts/a', branch: 'a', baseCommit: 'b', repositoryRoot: LOCAL })
    expect(() => { ctx.toolExecHosts.delegate(child.session, { hosts: [build(directory!)], current: build(directory!) }) })
      .toThrow(expect.objectContaining({ name: 'WorktreeSessionError', code: 'HOST_SWITCH_AFTER_WORKTREE' }))
    expect(lists(child)).toEqual([])
    expect(selections(child)).toEqual([])
    // A delegation that keeps the child on the local machine records its list.
    ctx.toolExecHosts.delegate(child.session, { hosts: [LOCAL_HOST, build(directory!)], current: LOCAL_HOST })
    expect(lists(child)).toEqual([[LOCAL_HOST, build(directory!)]])
    expect(selections(child)).toEqual([])
  })

  it('returns a child to the local machine when its parent runs there with a wider list', async () => {
    const ctx = await boot()
    const parent = await agent(ctx)
    const child = await agent(ctx)
    await ctx.toolExecHosts.setAllowedHosts(parent.session, [LOCAL_HOST, build(directory!)])
    await ctx.toolExecHosts.setAllowedHosts(child.session, [build(directory!)])
    ctx.toolExecHosts.delegate(child.session, ctx.toolExecHosts.delegationOf(parent.session))
    expect(ctx.toolExecHosts.allowedHosts(child.session)).toEqual([LOCAL_HOST, build(directory!)])
    expect(ctx.workingDirectory.host(child.session)).toBeUndefined()
    expect(selections(child)).toEqual([{ host: 'build', cwd: directory }, { host: null }])
  })
})
