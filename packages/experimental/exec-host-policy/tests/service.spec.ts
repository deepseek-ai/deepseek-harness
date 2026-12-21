/**
 * The `execHostPolicy` service a Host plugin uses to record the hosts a Session may use and the one its tool calls
 * run on, and its answer to whether a Session's model can reach more than one machine.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession, MemorySessionDataService, registerScopedAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore, { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as ExecHostPolicy from '../src/index.ts'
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

async function boot(config: Partial<ExecHostPolicy.Config> = {}): Promise<Context> {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-policy-')))
  const ctx = new Context()
  context = ctx
  // Sessions are entered in a store, so their appended events are published as an Agent loop's are.
  await ctx.plugin(SessionStore)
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
  await ctx.plugin(ExecHostPolicy, ExecHostPolicy.Config(config))
  return ctx
}

async function agent(ctx: Context): Promise<Agent> {
  const id = brandString<SessionId>(`exec-host-policy-agent-${++nextCall}`)
  return await registerScopedAgent(ctx, await createLiveSession(ctx, { id }))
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

describe('canSwitchHosts', () => {
  it('reports that the model can switch hosts once a Session may use more than one machine, and the local alias', async () => {
    const ctx = await boot({ localAlias: 'here' })
    const owner = await agent(ctx)
    expect(ctx.execHostPolicy.localAlias).toBe('here')
    expect(ctx.execHostPolicy.canSwitchHosts(owner.session)).toBe(false)
    expect(ctx.tools.get('change_host', owner)).toBeUndefined()
    ctx.execHostPolicy.setAllowedHosts(owner.session, [{ kind: 'local' }, { kind: 'exec-host', id: 'build', cwd: directory! }])
    expect(ctx.execHostPolicy.canSwitchHosts(owner.session)).toBe(true)
    expect(ctx.tools.get('change_host', owner)).toBeDefined()
    // One execution host alone is the Agent's only machine.
    ctx.execHostPolicy.setAllowedHosts(owner.session, [{ kind: 'exec-host', id: 'build', cwd: directory! }])
    expect(ctx.execHostPolicy.canSwitchHosts(owner.session)).toBe(false)
    expect(ctx.tools.get('change_host', owner)).toBeUndefined()
  })

  it.each(['parameter', 'prefix'] as const)('reports the same in the %s style, where each call names its host', async (style) => {
    const ctx = await boot({ style })
    const owner = await agent(ctx)
    const hosts: AllowedHost[] = [{ kind: 'exec-host', id: 'build', cwd: directory! }, { kind: 'local' }]
    ctx.execHostPolicy.setAllowedHosts(owner.session, hosts)
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual(hosts)
    expect(ctx.execHostPolicy.canSwitchHosts(owner.session)).toBe(true)
    // The style registers no host tool; the model names the host in each call.
    expect(ctx.tools.get('change_host', owner)).toBeUndefined()
  })
})

/** Appended allowed-hosts records, each with the complete list it carries. */
const lists = (owner: Agent) => owner.session.snapshotEvents().flatMap((event) => {
  const record = pluginRecordOf(event)
  return record?.type === 'plugin:exec-host-policy/allowed-hosts' ? [(record.data as AllowedHostsRecord).hosts] : []
})

const LOCAL_HOST: AllowedHost = { kind: 'local' }
const build = (cwd: string): AllowedHost => ({ kind: 'exec-host', id: 'build', cwd })

describe('execHostPolicy service', () => {
  it('allows the local machine alone, where the calls run, before anything is recorded', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual([LOCAL_HOST])
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(LOCAL_HOST)
    // The list a log without a record means is not recorded.
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST])
    expect(lists(owner)).toEqual([])
    expect(selections(owner)).toEqual([])
  })

  it('records the list and nothing else: the calls stay on the machine they run on', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build(directory!), LOCAL_HOST])
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual([build(directory!), LOCAL_HOST])
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(LOCAL_HOST)
    await callProbe(ctx, owner)
    expect(bound).toEqual([undefined])
    expect(selections(owner)).toEqual([])
    // An equal list records nothing; another order or another directory is another list.
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build(directory!), LOCAL_HOST])
    expect(lists(owner)).toEqual([[build(directory!), LOCAL_HOST]])
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build(directory!)])
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build('/srv')])
    expect(lists(owner)).toEqual([[build(directory!), LOCAL_HOST], [LOCAL_HOST, build(directory!)], [LOCAL_HOST, build('/srv')]])
    expect(selections(owner)).toEqual([])
  })

  it('refuses an empty list, an execution host without a handle, and a machine listed more than once, recording nothing', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const cases: readonly (readonly [readonly AllowedHost[], string])[] = [
      [[], 'a Session needs at least one host for its tool calls'],
      [[LOCAL_HOST, { kind: 'exec-host', id: '', cwd: directory! }], 'an execution host needs an id'],
      [[LOCAL_HOST, LOCAL_HOST], 'the local machine is listed more than once'],
      [[build(directory!), LOCAL_HOST, build('/srv')], 'host "build" is listed more than once'],
    ]
    for (const [hosts, message] of cases) {
      expect(() => { ctx.execHostPolicy.setAllowedHosts(owner.session, hosts) }).toThrow(expect.objectContaining({
        name: 'ExecHostSelectionError', code: 'EXEC_HOST_SELECTION_INVALID', message,
      }))
    }
    expect(lists(owner)).toEqual([])
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual([LOCAL_HOST])
  })

  it('accepts an unregistered host, a host named as the local one, and a directory no host has, without contacting a host', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const open = vi.fn(() => Promise.reject(new Error('host is down')))
    ctx.execHosts.register({ handle: ctx.execHosts.handle('down'), displayName: 'Down' }, { open })
    const down: AllowedHost = { kind: 'exec-host', id: 'down', cwd: '/missing/directory' }
    const hosts: AllowedHost[] = [
      down, { kind: 'exec-host', id: 'nowhere', cwd: 'relative/directory' }, { kind: 'exec-host', id: 'local', cwd: '/srv' },
    ]
    ctx.execHostPolicy.setAllowedHosts(owner.session, hosts)
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual(hosts)
    await ctx.execHostPolicy.setCurrentHost(owner, down)
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(down)
    expect(open).not.toHaveBeenCalled()
  })

  it('runs the following calls on an allowed execution host, in another directory of it, and on the local machine again', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx)
    const nested = join(directory!, 'nested')
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build(directory!)])
    await ctx.execHostPolicy.setCurrentHost(owner, build(directory!))
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(build(directory!))
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: directory })
    await callProbe(ctx, owner)
    // The directory may differ from the one the list names; the list stays as recorded.
    await ctx.execHostPolicy.setCurrentHost(owner, build(nested))
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(build(nested))
    await callProbe(ctx, owner)
    await ctx.execHostPolicy.setCurrentHost(owner, LOCAL_HOST)
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(LOCAL_HOST)
    await callProbe(ctx, owner)
    expect(bound).toEqual([{ id: 'build', cwd: directory }, { id: 'build', cwd: nested }, undefined])
    expect(lists(owner)).toEqual([[LOCAL_HOST, build(directory!)]])
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }, { host: 'build', cwd: nested }, { host: null }])
    // Each selection keeps the Session's local directory in the event.
    expect(owner.session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data.cwd] : [])).toEqual([LOCAL, LOCAL, LOCAL])
  })

  it('records nothing when the calls already run on that listed machine', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    await ctx.execHostPolicy.setCurrentHost(owner, LOCAL_HOST)
    expect(selections(owner)).toEqual([])
    // A selection the list does not hold is refused, also while the calls stay there.
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: directory! } })
    await expect(ctx.execHostPolicy.setCurrentHost(owner, build(directory!))).rejects.toThrow('cannot run on host "build"')
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build(directory!)])
    await ctx.execHostPolicy.setCurrentHost(owner, build(directory!))
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }])
    // The same selection again records nothing.
    await ctx.execHostPolicy.setCurrentHost(owner, build(directory!))
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }])
  })

  it('refuses a machine the Session\'s allowed hosts do not hold, recording nothing', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const refusal = (message: string) => ({ name: 'ExecHostSelectionError', code: 'EXEC_HOST_SELECTION_INVALID', message })
    await expect(ctx.execHostPolicy.setCurrentHost(owner, build(directory!)))
      .rejects.toThrow(expect.objectContaining(refusal('tool calls of this Session cannot run on host "build"; allowed hosts: the local machine')))
    expect(selections(owner)).toEqual([])
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build(directory!)])
    await ctx.execHostPolicy.setCurrentHost(owner, build(directory!))
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build(directory!), { kind: 'exec-host', id: 'ci', cwd: '/srv' }])
    await expect(ctx.execHostPolicy.setCurrentHost(owner, LOCAL_HOST))
      .rejects.toThrow(expect.objectContaining(refusal('tool calls of this Session cannot run on the local machine; allowed hosts: host "build", host "ci"')))
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(build(directory!))
    expect(selections(owner)).toEqual([{ host: 'build', cwd: directory }])
  })

  it('reads back the list as recorded, including a directory no host was asked about', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const unchecked: AllowedHost[] = [{ kind: 'exec-host', id: 'build', cwd: '' }]
    ctx.execHostPolicy.setAllowedHosts(owner.session, unchecked)
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual(unchecked)
  })

  it('records each entry with its declared fields alone, so a wider object reads back as the list it names', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const wideBuild = { ...build(directory!), displayName: 'Build box' }
    const wideLocal = { ...LOCAL_HOST, note: 'this machine' }
    ctx.execHostPolicy.setAllowedHosts(owner.session, [wideBuild, wideLocal])
    expect(lists(owner)).toEqual([[build(directory!), LOCAL_HOST]])
    expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual([build(directory!), LOCAL_HOST])
  })

  it('rejects with the error of a working-directory listener that refuses the selection, recording nothing', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build(directory!)])
    const refusal = new HarnessError('this session stays on the local machine', 'TEST_HOST_REFUSED')
    ctx.on('working-directory/access', (request, next) => {
      if (request.host === undefined || request.host === null) return next()
      throw refusal
    })
    await expect(ctx.execHostPolicy.setCurrentHost(owner, build(directory!))).rejects.toBe(refusal)
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(LOCAL_HOST)
    expect(selections(owner)).toEqual([])
    // The list is recorded apart from the selection, so it stays.
    expect(lists(owner)).toEqual([[LOCAL_HOST, build(directory!)]])
  })

  it('rejects with the reason of a signal that aborted before the selection, recording nothing', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build(directory!)])
    const reason = new Error('the caller stopped')
    await expect(ctx.execHostPolicy.setCurrentHost(owner, build(directory!), AbortSignal.abort(reason))).rejects.toBe(reason)
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(LOCAL_HOST)
    expect(selections(owner)).toEqual([])
  })

  it('keeps the earlier list when a record carries a payload it cannot read', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build(directory!)])
    const records: readonly unknown[] = [
      { hosts: [] },
      // A written handle of at least one character is what the reader requires.
      { hosts: [{ kind: 'exec-host', id: '', cwd: directory! }] },
      // A machine listed twice is a list no writer records.
      { hosts: [LOCAL_HOST, LOCAL_HOST] },
      { hosts: [build(directory!), LOCAL_HOST, build('/srv')] },
    ]
    for (const data of records) {
      appendPluginRecord(owner.session, 'plugin:exec-host-policy/allowed-hosts', data as AllowedHostsRecord)
      expect(ctx.execHostPolicy.allowedHosts(owner.session)).toEqual([build(directory!)])
    }
  })

  it('is removed with the plugin', async () => {
    const ctx = await boot()
    await context!.fiber.dispose()
    context = undefined
    expect(ctx.get('execHostPolicy')).toBeUndefined()
  })
})
