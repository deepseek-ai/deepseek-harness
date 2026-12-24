/**
 * The plugin in a hand-built composition with an in-process execution host: `change_host`, the selection it
 * records, the prompt context while a non-local host is selected,
 * the files provider, and the roots it adds to.
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession, MemorySessionDataService, registerScopedAgent, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import { HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm'
import { PtcInspectableValue, PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@deepseek-ai/dsh-ptc-runtime'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool, projectToolSchema, RUN_CODE_NAME, type ToolExecution, type ToolHostId, type ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import * as PtcRoot from '@deepseek-ai/dsh-tool-registry-ptc'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import * as ExecHostPolicy from '../src/index.ts'
import { resolveDirectory } from '../src/change-host.ts'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { AllowedHost } from '../src/index.ts'
import { registerInProcessExecHost } from './fixtures/in-process-exec-host.ts'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory, { type WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'

let context: Context | undefined
let directory: string | undefined
let nextId = 0
/** The local working directory of every Session, which is the boot's temporary directory. */
let LOCAL = '/local/project'
let plugin: ReturnType<Context['plugin']> | undefined
/** The root plugin's fiber of the latest boot. */
let rootPlugin: ReturnType<Context['plugin']> | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

class FakeRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'fake'
  /** The program each run executes; it calls tools through the request's bindings. */
  behavior: (request: PtcRunRequest) => Promise<PtcRunResult> = () => Promise.resolve({ output: [] })
  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 1000 }
  }
  run(request: PtcRunRequest): Promise<PtcRunResult> {
    return this.behavior(request)
  }
}

/** Boot the plugin over a native or PTC root plugin, or without a root. */
async function boot(config: Partial<ExecHostPolicy.Config> = {}, root: 'native' | 'ptc' | 'none' = 'native'): Promise<Context> {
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
  if (root === 'native') await (rootPlugin = ctx.plugin(NativeRoot))
  if (root === 'ptc') {
    await ctx.plugin(FakeRuntime)
    await (rootPlugin = ctx.plugin(PtcRoot, PtcRoot.Config({})))
  }
  plugin = ctx.plugin(ExecHostPolicy, ExecHostPolicy.Config(config))
  await plugin
  return ctx
}

const LOCAL_HOST: AllowedHost = { kind: 'local' }
/** The `build` host in the daemon's directory, which is this process's. */
const buildHost = async (): Promise<AllowedHost> => ({ kind: 'exec-host', id: 'build', cwd: await realpath(process.cwd()) })

/**
 * Register an Agent whose Session may use the given machines.
 * @param hosts - the Session's allowed hosts; the local machine and `build` when omitted, and no record for `null`.
 */
async function agent(ctx: Context, seed?: readonly SessionEvent[], hosts?: readonly AllowedHost[] | null): Promise<Agent> {
  const id = brandString<SessionId>(`exec-host-policy-agent-${++nextId}`)
  const session = await createLiveSession(ctx, { id, ...seed === undefined ? {} : { seed } })
  const value = await registerScopedAgent(ctx, session)
  if (hosts !== null) ctx.execHostPolicy.setAllowedHosts(session, hosts ?? [LOCAL_HOST, await buildHost()])
  return value
}

/** An Agent around a Session in this context, for a composition with no Agent registry. */
function agentFor(ctx: Context, session: Agent['session']): Agent {
  const scope = ctx.plugin(() => {})
  return {
    id: session.id, session, options: {}, status: 'idle', ctx: scope.ctx, model: unsupportedModel(),
    inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, wake() {}, cancel() {},
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal),
  }
}

const call = (ctx: Context, name: string, args: Record<string, unknown>, owner?: Agent) => executeToolFixture(ctx, {
  name, callId: ToolCallId(`call-${++nextId}`), arguments: args, signal: new AbortController().signal,
  ...owner === undefined ? {} : { agent: owner },
})

const text = (result: { content: { type: string; text?: string }[] }): string => result.content.map(block => block.text ?? '').join('')

/** The selections an Agent's Session recorded, as `{ host, cwd }`; null fields select the local host. */
const selections = (owner: Agent) => owner.session.snapshotEvents().flatMap((event) => {
  if (event.type !== 'workspace-root/change') return []
  const { host } = event.data
  return [host === undefined ? { host: null, cwd: null } : { host: host.id, cwd: host.cwd }]
})

/** A tool recording the execution host of each call. */
function probe(ctx: Context, name: string, host?: 'bound' | 'explicit'): (ToolHostTarget | undefined)[] {
  const seen: (ToolHostTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name, description: name, parameters: {}, ...host === undefined ? {} : { host },
    output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'ok' }] },
    execute: (_args, exec) => { seen.push(exec.host); return Promise.resolve(null) },
  }))
  return seen
}

/** The text of the plugin's prompt context; empty text contributes nothing to the request. */
async function contextText(ctx: Context, owner: Agent): Promise<string> {
  const assembly = await ctx.systemPrompt.assemble({ agent: owner, scope: owner })
  return assembly.contexts.find(entry => entry.name === 'exec-host-policy:current')?.text ?? ''
}

describe('list_host', () => {
  it('reads the live names of the hosts its Session may use, without opening a connection or changing a remote selection', async () => {
    const ctx = await boot({ localAlias: 'here' })
    const owner = await agent(ctx, undefined, [LOCAL_HOST, await buildHost(), { kind: 'exec-host', id: 'down', cwd: '/' }])
    const open = vi.fn(() => Promise.reject(new Error('host is down')))
    const remove = ctx.execHosts.register({ handle: ctx.execHosts.handle('down'), displayName: 'Offline host' }, { open })
    // A registered host the Session may not use is not listed.
    registerInProcessExecHost(ctx, 'other', 'Other box')
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'down', cwd: '/' } })

    const listed = await call(ctx, 'list_host', {}, owner)
    expect(listed.value).toEqual([
      { host: 'here', displayName: 'Local machine' }, { host: 'build', displayName: 'Build box' }, { host: 'down', displayName: 'Offline host' },
    ])
    expect(text(listed)).toBe('Available hosts:\n"here" ("Local machine")\n"build" ("Build box")\n"down" ("Offline host")')
    expect(open).not.toHaveBeenCalled()
    expect(selections(owner)).toEqual([{ host: 'down', cwd: '/' }])

    remove()
    expect((await call(ctx, 'list_host', {}, owner)).value).toEqual([
      { host: 'here', displayName: 'Local machine' }, { host: 'build', displayName: 'Build box' },
    ])
  })
})

describe('change_host', () => {
  it('points to list_host and keeps the schema stable as hosts register', async () => {
    const ctx = await boot()
    const definition = ctx.tools.get('change_host')!
    expect(definition.presentCall?.({ host: 'build' })).toEqual({ card: 'generic', title: 'Change host to build', kind: 'other', rawInput: { host: 'build' } })
    const schema = projectToolSchema(definition, true)
    expect(schema.description).toBe(
      'Select the host that your following tool calls run on; tool names and parameters stay the same. '
      + 'Tools that do not support the selected host fail; select a host that supports them. '
      + 'Called from a run_code program, the selection applies from the next run_code call, and the program\'s tool calls stay on its current host.',
    )
    expect(schema.parameters).toHaveProperty('properties.host.description', 'Host to run the following tool calls on. Use list_host to find host names.')
    registerInProcessExecHost(ctx, 'gpu', 'GPU')
    expect(projectToolSchema(ctx.tools.get('change_host')!, true)).toEqual(schema)
  })

  it('selects a host in the daemon directory, then returns to the local host', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const selected = await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(selected.isError).toBe(false)
    expect(selected.value).toEqual({ host: 'build', displayName: 'Build box', cwd: await realpath(process.cwd()), deferred: false })
    expect(text(selected)).toBe(`Tool calls now run on "build" (Build box) in ${JSON.stringify(await realpath(process.cwd()))}.`)
    const local = await call(ctx, 'change_host', { host: 'local' }, owner)
    expect(local.value).toEqual({ host: 'local', displayName: 'Local machine', cwd: null, deferred: false })
    expect(text(local)).toBe('Tool calls now run on "local" (Local machine) in the working directory.')
    expect(selections(owner)).toEqual([{ host: 'build', cwd: await realpath(process.cwd()) }, { host: null, cwd: null }])
    // Each selection keeps the Session's local directory.
    expect(owner.session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data.cwd)).toEqual([LOCAL, LOCAL])
  })

  it('fails with the error of a working-directory listener that refuses the selection, and records nothing', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    ctx.on('working-directory/access', (request, next) => {
      if (request.host === undefined || request.host === null) return next()
      throw new HarnessError(`host ${JSON.stringify(request.host.id)} is refused in ${JSON.stringify(request.host.cwd)}`, 'TEST_HOST_REFUSED')
    })
    const refused = await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(refused.isError && refused.error.info).toEqual({ name: 'HarnessError', code: 'TEST_HOST_REFUSED' })
    // The listener is asked after the directory was checked on the host, so it sees the canonical directory.
    expect(refused.isError && refused.error.message).toBe(`host "build" is refused in ${JSON.stringify(await realpath(process.cwd()))}`)
    expect(selections(owner)).toEqual([])
    // A selection of the local host passes the listener.
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: '/srv' } })
    expect((await call(ctx, 'change_host', { host: 'local' }, owner)).isError).toBe(false)
    expect(selections(owner)).toEqual([{ host: 'build', cwd: '/srv' }, { host: null, cwd: null }])
  })

  it('applies a selection made inside a program from the next root call', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    const parent = { token: Symbol('run_code') as ToolExecution['token'], host: undefined }
    const inside = await executeToolFixture(ctx, {
      name: 'change_host', callId: ToolCallId('inside'), arguments: { host: 'build', cwd: directory }, signal: new AbortController().signal, agent: owner, parent,
    })
    expect(inside.value).toEqual({ host: 'build', displayName: 'Build box', cwd: directory, deferred: true })
    expect(text(inside)).toBe(`Tool calls run on "build" (Build box) in ${JSON.stringify(directory)} from the next run_code call; this program keeps running on its current host.`)
    // A sibling program call keeps the host of its run_code call.
    await executeToolFixture(ctx, { name: 'bound_probe', callId: ToolCallId('sibling'), arguments: {}, signal: new AbortController().signal, agent: owner, parent })
    await call(ctx, 'bound_probe', {}, owner)
    expect(bound).toEqual([undefined, { id: 'build', cwd: directory }])
  })

  it('keeps a program call on the host and directory its enclosing run_code call was prepared with', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    const parent = { token: Symbol('run_code') as ToolExecution['token'], host: { id: 'build' as ToolHostId, cwd: directory as string } }
    // The program switches the Session's host; its own calls keep the target they were prepared with.
    const inside = await executeToolFixture(ctx, {
      name: 'change_host', callId: ToolCallId('inside'), arguments: { host: 'local' }, signal: new AbortController().signal, agent: owner, parent,
    })
    expect(inside.value).toEqual({ host: 'local', displayName: 'Local machine', cwd: null, deferred: true })
    await executeToolFixture(ctx, { name: 'bound_probe', callId: ToolCallId('sibling'), arguments: {}, signal: new AbortController().signal, agent: owner, parent })
    // The following root call runs where the program pointed it.
    await call(ctx, 'bound_probe', {}, owner)
    expect(bound).toEqual([{ id: 'build', cwd: directory }, undefined])
  })

  it('keeps a program call local when its enclosing run_code call runs here, whatever the program selects', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    const parent = { token: Symbol('run_code') as ToolExecution['token'], host: undefined }
    const inside = await executeToolFixture(ctx, {
      name: 'change_host', callId: ToolCallId('inside'), arguments: { host: 'build', cwd: directory }, signal: new AbortController().signal, agent: owner, parent,
    })
    expect(inside.value).toEqual({ host: 'build', displayName: 'Build box', cwd: directory, deferred: true })
    await executeToolFixture(ctx, { name: 'bound_probe', callId: ToolCallId('sibling'), arguments: {}, signal: new AbortController().signal, agent: owner, parent })
    await call(ctx, 'bound_probe', {}, owner)
    expect(bound).toEqual([undefined, { id: 'build', cwd: directory }])
  })

  it('resolves cwd against the last directory of the host and records nothing for an unchanged selection', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    await call(ctx, 'change_host', { host: 'build', cwd: directory }, owner)
    await writeFile(join(directory!, 'file.txt'), '')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(directory!, 'sub'))
    expect((await call(ctx, 'change_host', { host: 'build', cwd: 'sub' }, owner)).value).toEqual({ host: 'build', displayName: 'Build box', cwd: join(directory!, 'sub'), deferred: false })
    await call(ctx, 'change_host', { host: 'local' }, owner)
    await call(ctx, 'change_host', { host: 'local' }, owner)
    // Without cwd, the host's last directory is selected again.
    expect((await call(ctx, 'change_host', { host: 'build' }, owner)).value).toEqual({ host: 'build', displayName: 'Build box', cwd: join(directory!, 'sub'), deferred: false })
    await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(selections(owner)).toEqual([
      { host: 'build', cwd: directory }, { host: 'build', cwd: join(directory!, 'sub') },
      { host: null, cwd: null }, { host: 'build', cwd: join(directory!, 'sub') },
    ])
  })

  it('rejects unknown hosts, missing and non-directory cwd, cwd for the local host, and calls without an Agent', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    await writeFile(join(directory!, 'file.txt'), '')
    const failures = [
      [{ host: 'nowhere' }, 'unknown host "nowhere"; available hosts: "local", "build"'],
      [{ host: 'build', cwd: join(directory!, 'missing') }, `${JSON.stringify(join(directory!, 'missing'))} does not exist on host "build"`],
      [{ host: 'build', cwd: join(directory!, 'file.txt') }, `${JSON.stringify(join(directory!, 'file.txt'))} is not a directory on host "build"`],
      [{ host: 'local', cwd: directory }, 'cwd is not accepted for the local host; it keeps the working directory'],
    ] as const
    for (const [args, message] of failures) {
      const result = await call(ctx, 'change_host', args, owner)
      expect(result.isError).toBe(true)
      expect(text(result)).toContain(message)
      expect(result.isError && result.error.info).toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    }
    const orphan = await call(ctx, 'change_host', { host: 'build' })
    expect(orphan.isError && orphan.error.info).toEqual(expect.objectContaining({ code: 'TOOL_CONTEXT_UNAVAILABLE' }))
    expect(selections(owner)).toEqual([])
  })

  it('reports remote failures other than a missing directory', async () => {
    const ctx = await boot()
    const owner = await agent(ctx, undefined, [LOCAL_HOST, { kind: 'exec-host', id: 'down', cwd: '/' }])
    ctx.execHosts.register({ handle: ctx.execHosts.handle('down'), displayName: 'Down' }, {
      open: () => Promise.reject(new Error('host is down')),
    })
    const result = await call(ctx, 'change_host', { host: 'down' }, owner)
    expect(text(result)).toContain('host is down')
    // A permission failure is not a missing directory.
    const blocked = await call(ctx, 'change_host', { host: 'build', cwd: '/\0' }, owner)
    expect(blocked.isError).toBe(true)
    expect(selections(owner)).toEqual([])
  })

  it('resolves directories on the execution host, and passes on failures other than a missing path', async () => {
    await boot()
    const env = { fs, path, cwd: directory! }
    await writeFile(join(directory!, 'file.txt'), '')
    await expect(resolveDirectory({ base: null, path: null }, env)).resolves.toEqual({ kind: 'directory', path: directory })
    await expect(resolveDirectory({ base: directory!, path: '..' }, env)).resolves.toEqual({ kind: 'directory', path: await realpath(tmpdir()) })
    await expect(resolveDirectory({ base: null, path: 'missing' }, env)).resolves.toEqual({ kind: 'missing', path: join(directory!, 'missing') })
    await expect(resolveDirectory({ base: null, path: 'file.txt' }, env)).resolves.toEqual({ kind: 'not-directory', path: join(directory!, 'file.txt') })
    await expect(resolveDirectory({ base: null, path: 'file.txt/below' }, env)).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('fails change_host when an execution host has the name of the local host, and leaves that host out of list_host', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    registerInProcessExecHost(ctx, 'local')
    expect((await call(ctx, 'list_host', {}, owner)).value).toEqual([
      { host: 'local', displayName: 'Local machine' }, { host: 'build', displayName: 'Build box' },
    ])
    const result = await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(result.isError && result.error.info).toEqual({ name: 'ExecHostAliasConflictError', code: 'EXEC_HOST_ALIAS_CONFLICT' })
    expect(text(result)).toContain('execution host "local" has the name of the local host')
  })

  it('offers no prefixed copies for an execution host that has the name of the local host', async () => {
    const ctx = await boot({ style: 'prefix' })
    const owner = await agent(ctx, undefined, [LOCAL_HOST, await buildHost(), { kind: 'exec-host', id: 'local', cwd: '/' }])
    probe(ctx, 'bound_probe', 'bound')
    registerInProcessExecHost(ctx, 'local')
    expect(ctx.tools.getAll(owner).map(entry => entry.name)).toEqual(['bound_probe', 'build_bound_probe'])
  })

  it('keeps the host and directory of a run_code call for its program calls, and applies a selection inside it from the next one', async () => {
    const ctx = await boot({}, 'ptc')
    const owner = await agent(ctx)
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(directory!, 'a'))
    await mkdir(join(directory!, 'b'))
    const bound = probe(ctx, 'bound_probe', 'bound')
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: join(directory!, 'a') } })
    const runtime = ctx.get('ptcRuntime') as FakeRuntime
    runtime.behavior = async (request) => {
      const { functions } = request.bindings[0]!
      const hosts = await functions.list_host!({})
      expect(hosts instanceof PtcInspectableValue ? hosts.value : hosts).toEqual([
        { host: 'local', displayName: 'Local machine' }, { host: 'build', displayName: 'Build box' },
      ])
      await functions.change_host!({ host: 'build', cwd: join(directory!, 'b') })
      await functions.bound_probe!({})
      return { output: [] }
    }
    const runCode = async () => (await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId(`run-${++nextId}`), name: RUN_CODE_NAME, arguments: JSON.stringify({ code: 'program', description: 'run' }) }],
      signal: new AbortController().signal, agent: owner,
    })).results[0]!.result
    for (let run = 0; run < 2; run++) {
      const result = await runCode()
      expect(result.isError, text(result)).toBe(false)
    }
    expect(bound).toEqual([{ id: 'build', cwd: join(directory!, 'a') }, { id: 'build', cwd: join(directory!, 'b') }])
  })

  it('uses the configured local alias', async () => {
    const ctx = await boot({ localAlias: 'here' })
    const owner = await agent(ctx)
    expect((await call(ctx, 'change_host', { host: 'here' }, owner)).value).toEqual({ host: 'here', displayName: 'Local machine', cwd: null, deferred: false })
  })
})

describe('switch style root', () => {
  it('binds tools to the selected host; explicit tools stay local and unsupported tools fail', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    const local = probe(ctx, 'local_probe')
    const explicit = probe(ctx, 'explicit_probe', 'explicit')
    await call(ctx, 'bound_probe', {}, owner)
    await call(ctx, 'change_host', { host: 'build' }, owner)
    await call(ctx, 'bound_probe', {}, owner)
    await call(ctx, 'explicit_probe', {}, owner)
    await call(ctx, 'bound_probe', {})
    const refused = await call(ctx, 'local_probe', {}, owner)
    expect(refused.isError && refused.error.info).toEqual({ name: 'HostUnsupportedError', code: 'HOST_UNSUPPORTED' })
    await call(ctx, 'change_host', { host: 'local' }, owner)
    await call(ctx, 'local_probe', {}, owner)
    expect(bound).toEqual([undefined, { id: 'build', cwd: await realpath(process.cwd()) }, undefined])
    expect(explicit).toEqual([undefined])
    expect(local).toEqual([undefined])
  })

  it('states the selected host in the prompt context, including the local one', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const local = 'Tool calls run on the local machine, host "local".'
    expect(await contextText(ctx, owner)).toBe(local)
    await call(ctx, 'change_host', { host: 'build', cwd: directory }, owner)
    expect(await contextText(ctx, owner)).toBe(
      `Tool calls run on host "build" (Build box) in directory ${JSON.stringify(directory)}; relative paths resolve against that directory. `
      + 'The working directory applies to host "local". '
      + 'Tools that do not support this host fail.',
    )
    await call(ctx, 'change_host', { host: 'local' }, owner)
    expect(await contextText(ctx, owner)).toBe(local)
    // A local directory move ends a remote selection without change_host; the context states the fallback.
    await call(ctx, 'change_host', { host: 'build' }, owner)
    owner.session.append('workspace-root/change', { cwd: LOCAL })
    expect(await contextText(ctx, owner)).toBe(local)
    expect((await ctx.systemPrompt.assemble()).contexts.find(entry => entry.name === 'exec-host-policy:current')?.text ?? '').toBe('')
  })

  it.each(['switch', 'parameter'] as const)('does not notify tool changes when hosts come and go in the %s style', async (style) => {
    const ctx = await boot({ style })
    const notify = vi.fn()
    ctx.on('tools/change', notify)
    const dispose = registerInProcessExecHost(ctx, 'gpu', 'GPU')
    dispose()
    expect(notify).not.toHaveBeenCalled()
  })

  it('notifies tool changes when execution hosts are registered or removed, or a Session\'s hosts change, in the prefix style', async () => {
    const ctx = await boot({ style: 'prefix' })
    const gpu: AllowedHost = { kind: 'exec-host', id: 'gpu', cwd: '/' }
    const owner = await agent(ctx, undefined, [LOCAL_HOST, await buildHost(), gpu])
    probe(ctx, 'bound_probe', 'bound')
    let changes = 0
    ctx.on('tools/change', () => { changes++ })
    const dispose = registerInProcessExecHost(ctx, 'gpu', 'GPU')
    expect(ctx.tools.getAll(owner).map(entry => entry.name)).toContain('gpu_bound_probe')
    // The prefixed copies follow the Session's allowed hosts, and no other Session event.
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, await buildHost()])
    owner.session.append('workspace-root/change', { cwd: LOCAL })
    expect(changes).toBe(2)
    expect(ctx.tools.getAll(owner).map(entry => entry.name)).not.toContain('gpu_bound_probe')
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, await buildHost(), gpu])
    dispose()
    expect(changes).toBe(4)
    expect(ctx.tools.getAll(owner).map(entry => entry.name)).not.toContain('gpu_bound_probe')
  })

  it('names a removed host by its handle', async () => {
    const ctx = await boot()
    const owner = await agent(ctx, undefined, [LOCAL_HOST, { kind: 'exec-host', id: 'gone', cwd: await realpath(process.cwd()) }])
    const dispose = registerInProcessExecHost(ctx, 'gone', 'Gone')
    await call(ctx, 'change_host', { host: 'gone' }, owner)
    dispose()
    expect(await contextText(ctx, owner)).toMatch(/^Tool calls run on host "gone" \(gone\) in directory /)
  })

  it('restores the plain entries of the root when the plugin is disposed', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    probe(ctx, 'bound_probe', 'bound')
    expect(ctx.tools.get('bound_probe')?.origin).toBeDefined()
    await call(ctx, 'change_host', { host: 'build' }, owner)
    await plugin!.dispose()
    expect(ctx.tools.get('change_host')).toBeUndefined()
    expect(ctx.tools.get('list_host')).toBeUndefined()
    const plain = ctx.tools.get('bound_probe')
    expect(plain?.origin).toBeUndefined()
    expect(plain && 'resolveHost' in plain).toBe(false)
    // Without the plugin, the prompt context no longer names a host.
    expect(await contextText(ctx, owner)).toBe('')
    // The plugin mounts again in the same scope.
    await ctx.plugin(ExecHostPolicy, ExecHostPolicy.Config({}))
    expect(ctx.tools.get('change_host')).toBeDefined()
    expect(await contextText(ctx, owner)).toMatch(/^Tool calls run on host "build"/)
  })
})

describe('roots', () => {
  it('offers the PTC program entry bound to the selected host, and change_host as a program binding', async () => {
    const ctx = await boot({}, 'ptc')
    const owner = await agent(ctx)
    const entry = ctx.tools.get(RUN_CODE_NAME, owner)!
    expect(entry.origin?.name).toBe(RUN_CODE_NAME)
    expect(ctx.tools.get(RUN_CODE_NAME, owner)).toBe(entry)
    expect(ctx.tools.getAll(owner).map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    const exec = { name: RUN_CODE_NAME, callId: ToolCallId('run'), arguments: {}, signal: new AbortController().signal, agent: owner }
    expect(entry.resolveHost!({}, exec)).toBeUndefined()
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: '/' } })
    expect(entry.resolveHost!({}, exec)).toEqual({ id: 'build', cwd: '/' })
    // The PTC root's prompt sections recognize its entry through the origin chain.
    const prompt = await ctx.systemPrompt.assemble({ agent: owner, scope: owner, toolStep: ToolStep.capture(ctx.tools, owner) })
    expect(prompt.sections.find(section => section.name === 'tools:ptc-only')?.text).toContain(RUN_CODE_NAME)
    const sdk = prompt.sections.find(section => section.name === 'tools:sdk')?.text
    expect(sdk).toContain('change_host')
    expect(sdk).toContain('list_host')
  })

  it('keeps run_code bound across a reload of the PTC root plugin, and refuses calls while it is unloaded', async () => {
    const ctx = await boot({}, 'ptc')
    const owner = await agent(ctx)
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: '/' } })
    await rootPlugin!.dispose()
    expect(() => ctx.tools.get(RUN_CODE_NAME, owner)).toThrow('selected tool registry is unavailable')
    await ctx.plugin(PtcRoot, PtcRoot.Config({}))
    const entry = ctx.tools.get(RUN_CODE_NAME, owner)!
    expect(entry.origin?.name).toBe(RUN_CODE_NAME)
    const exec = { name: RUN_CODE_NAME, callId: ToolCallId('reloaded'), arguments: {}, signal: new AbortController().signal, agent: owner }
    expect(entry.resolveHost!({}, exec)).toEqual({ id: 'build', cwd: '/' })
    const prompt = await ctx.systemPrompt.assemble({ agent: owner, scope: owner, toolStep: ToolStep.capture(ctx.tools, owner) })
    expect(prompt.sections.find(section => section.name === 'tools:ptc-only')?.text).toContain(RUN_CODE_NAME)
    expect(prompt.sections.find(section => section.name === 'tools:sdk')?.text).toContain('change_host')
  })

  it('keeps tools bound across a reload of the native root plugin', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    await rootPlugin!.dispose()
    const refused = await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(refused.isError && refused.error.info).toMatchObject({ code: 'TOOL_REGISTRY_UNAVAILABLE' })
    await ctx.plugin(NativeRoot)
    const bound = probe(ctx, 'bound_probe', 'bound')
    await call(ctx, 'change_host', { host: 'build' }, owner)
    await call(ctx, 'bound_probe', {}, owner)
    expect(bound).toEqual([{ id: 'build', cwd: await realpath(process.cwd()) }])
  })

  it('refuses the prefix style over a PTC root at load', async () => {
    await expect(boot({ style: 'prefix' }, 'ptc')).rejects.toThrow('the prefix style cannot offer the PTC program entry "run_code" under prefixed names')
  })

  it('loads before any root, and binds the tools of a root that loads later', async () => {
    const ctx = await boot({}, 'none')
    const owner = await agent(ctx)
    expect(() => ctx.tools.getAll(owner)).toThrow('selected tool registry is unavailable')
    await ctx.plugin(NativeRoot)
    const bound = probe(ctx, 'bound_probe', 'bound')
    await call(ctx, 'change_host', { host: 'build', cwd: directory }, owner)
    await call(ctx, 'bound_probe', {}, owner)
    expect(bound).toEqual([{ id: 'build', cwd: directory }])
  })

  it('binds calls through the configured parameter in the parameter style, without change_host', async () => {
    const ctx = await boot({ style: 'parameter', parameter: 'on' })
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    expect(ctx.tools.get('change_host')).toBeUndefined()
    expect(ctx.tools.get('list_host')).toBeUndefined()
    expect(ctx.tools.get('bound_probe')?.parameters).toMatchObject({ properties: { on: { type: 'string' } } })
    expect((await call(ctx, 'bound_probe', { on: 'build' }, owner)).isError).toBe(false)
    // A call without an Agent has no Session, so it may use the local machine alone.
    const orphan = await call(ctx, 'bound_probe', { on: 'build' })
    expect(orphan.isError && orphan.error.message).toBe('invalid arguments: unknown host "build"; available hosts: "local"')
    expect(bound).toEqual([{ id: 'build', cwd: await realpath(process.cwd()) }])
  })

  it('refuses a prefix-style entry of another Session\'s view whose host this Session may not use', async () => {
    const ctx = await boot({ style: 'prefix' })
    const owner = await agent(ctx)
    const other = await agent(ctx, undefined, [LOCAL_HOST])
    probe(ctx, 'bound_probe', 'bound')
    // The entry came from a view for a Session whose list holds the host; the call names a Session whose list lacks it.
    const entry = ctx.tools.get('build_bound_probe', owner)!
    const exec = { name: entry.name, callId: ToolCallId('stale'), arguments: {}, signal: new AbortController().signal, agent: other }
    const refused = {
      name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED',
      message: 'Tool calls of this session cannot run on host "build". Allowed hosts: "local".',
    }
    expect(() => entry.resolveHost!({}, exec)).toThrow(expect.objectContaining(refused))
    // A call without an Agent has no Session, so it may use the local machine alone.
    const { agent: _agent, ...orphan } = exec
    expect(() => entry.resolveHost!({}, orphan)).toThrow(expect.objectContaining(refused))
  })

  it('targets the directory its Session was given on the named host, then the one last used there, in the parameter style', async () => {
    const ctx = await boot({ style: 'parameter' })
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    await call(ctx, 'bound_probe', { host: 'build' }, owner)
    owner.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: '/srv/app' } })
    await call(ctx, 'bound_probe', { host: 'build' }, owner)
    expect(bound).toEqual([{ id: 'build', cwd: await realpath(process.cwd()) }, { id: 'build', cwd: '/srv/app' }])
  })

  it('offers bound tools under prefixed names with the configured separator in the prefix style, without change_host', async () => {
    const ctx = await boot({ style: 'prefix', separator: '__' })
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    expect(ctx.tools.getAll(owner).map(entry => entry.name)).toEqual(['bound_probe', 'build__bound_probe'])
    // A view without an Agent has no Session, so it offers the local machine's entries alone.
    expect(ctx.tools.getAll().map(entry => entry.name)).toEqual(['bound_probe'])
    expect((await call(ctx, 'build__bound_probe', {}, owner)).isError).toBe(false)
    expect(bound).toEqual([{ id: 'build', cwd: await realpath(process.cwd()) }])
  })
})

describe('with the worktree plugin', () => {
  /**
   * Boot with the worktree plugin installed beside this one.
   * @param root - the root plugin that offers the tools: native calls, or programs of the PTC root.
   */
  async function bootWithWorktree(root: 'native' | 'ptc' = 'native'): Promise<Context> {
    const ctx = await boot({}, root)
    await ctx.plugin(LocalSubprocess)
    await ctx.plugin(LocalSandbox)
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
    await ctx.plugin(WorktreeService)
    return ctx
  }

  /** Make the boot's directory a Git repository with one commit, which a worktree starts from. */
  async function initRepository(): Promise<void> {
    // A run inside a Git hook inherits that repository's selectors, which must not reach the fixture's commands.
    const env = {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0',
      GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
    }
    const git = (...args: string[]) => promisify(execFile)('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: directory, env })
    await git('init', '-b', 'main')
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'initial')
  }

  it('switches hosts while the worktree plugin is installed but unused', async () => {
    const ctx = await bootWithWorktree()
    const owner = await agent(ctx)
    expect(ctx.get('worktrees')).toBeDefined()
    expect((await call(ctx, 'change_host', { host: 'build' }, owner)).isError).toBe(false)
    expect(selections(owner)).toHaveLength(1)
  })

  it('reports the worktree plugin\'s refusal while the Session is in a worktree, and switches after the Session left', async () => {
    const ctx = await bootWithWorktree()
    await initRepository()
    const owner = await agent(ctx)
    const build = await buildHost()
    const created = await ctx.worktrees.create(owner, { name: 'topic' })
    const before = selections(owner)
    const refused = await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(refused.isError && refused.error.info).toEqual({ name: 'WorktreeError', code: 'WORKTREE_HOST_UNSUPPORTED' })
    expect(text(refused)).toBe(`Error: Tool calls of this session cannot run on host "build" while its working directory is in the worktree ${JSON.stringify(created.path)}, whose files are on the local machine. Leave the worktree first, then select the host.`)
    await expect(ctx.execHostPolicy.setCurrentHost(owner, build)).rejects.toMatchObject({ name: 'WorktreeError', code: 'WORKTREE_HOST_UNSUPPORTED' })
    expect(selections(owner)).toEqual(before)
    // The local host stays selectable in the worktree, and the execution host once the Session left it.
    expect((await call(ctx, 'change_host', { host: 'local' }, owner)).isError).toBe(false)
    await ctx.worktrees.exit(owner)
    expect((await call(ctx, 'change_host', { host: 'build' }, owner)).isError).toBe(false)
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(build)
  })

  it('reports the worktree plugin\'s refusal to a run_code program that selects a host while the Session is in a worktree', async () => {
    const ctx = await bootWithWorktree('ptc')
    await initRepository()
    const owner = await agent(ctx)
    const created = await ctx.worktrees.create(owner, { name: 'topic' })
    const before = selections(owner)
    const runtime = ctx.get('ptcRuntime') as FakeRuntime
    const failures: unknown[] = []
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.change_host!({ host: 'build' }).catch((error: unknown) => { failures.push(error) })
      return { output: [] }
    }
    const result = (await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId('run-in-worktree'), name: RUN_CODE_NAME, arguments: JSON.stringify({ code: 'program', description: 'run' }) }],
      signal: new AbortController().signal, agent: owner,
    })).results[0]!.result
    expect(result.isError, text(result)).toBe(false)
    expect(failures).toEqual([expect.objectContaining({
      message: `Tool calls of this session cannot run on host "build" while its working directory is in the worktree ${JSON.stringify(created.path)}, whose files are on the local machine. Leave the worktree first, then select the host.`,
    })])
    expect(selections(owner)).toEqual(before)
  })
})

describe('a Session\'s allowed hosts', () => {
  const remoteOnly = async (ctx: Context): Promise<Agent> => {
    const build = await buildHost()
    const owner = await agent(ctx, undefined, null)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build])
    await ctx.execHostPolicy.setCurrentHost(owner, build)
    return owner
  }

  it('restores a directory that disappeared in one event, which keeps the Session\'s host', async () => {
    const ctx = await boot()
    const build = await buildHost()
    const owner = await remoteOnly(ctx)
    // The Session works in a directory that disappears: a Host operation moved it there while the Session could
    // use the local machine, and a person then limited it to its host.
    const moved = join(directory!, 'moved')
    await mkdir(moved)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST])
    await ctx.workingDirectory.set(owner, moved)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build])
    await ctx.execHostPolicy.setCurrentHost(owner, build)
    await rm(moved, { recursive: true })
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' })
    const committed = (): { readonly cwd: string; readonly host?: { readonly id: string } }[] =>
      owner.session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])
    const before = committed().length
    await expect(ctx.workingDirectory.ensure(owner)).resolves.toBe(directory)
    // The restore commits one event, which names the host the Session keeps.
    expect(committed().slice(before)).toEqual([{ cwd: directory, host: { id: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' } }])
    expect(selections(owner).at(-1)).toEqual({ host: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' })
    expect(ctx.execHostPolicy.currentHost(owner.session)).toEqual(build)
  })

  it('accepts an access that names an allowed host and refuses one that names a machine the Session may not use', async () => {
    const ctx = await boot()
    const build = await buildHost()
    registerInProcessExecHost(ctx, 'gpu', 'GPU')
    const owner = await agent(ctx, undefined, null)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build])
    const selected: WorkingDirectoryHost = { id: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' }
    const unlisted: WorkingDirectoryHost = { id: 'gpu', cwd: '/srv/gpu' }
    const requests: ({ readonly host?: WorkingDirectoryHost | null })[] = []
    // A listener sees the access the call under test makes, after the ones that placed the Agent.
    ctx.on('working-directory/access', (request, next) => {
      requests.push({ ...request })
      return next()
    })
    requests.length = 0

    // A listed host keeps the calls there, and the access records it in the same event as the directory.
    expect(await ctx.workingDirectory.set(owner, directory!, undefined, selected)).toBe(directory)
    expect(selections(owner)).toEqual([{ host: 'build', cwd: selected.cwd }])
    // A host outside the list fails, and the recorded directory and selection stay as they were.
    await expect(ctx.workingDirectory.set(owner, directory!, undefined, unlisted)).rejects.toMatchObject({
      name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED',
      message: 'Tool calls of this session cannot run on host "gpu". Allowed hosts: "build".',
    })
    // The local machine is outside the list as well.
    await expect(ctx.workingDirectory.set(owner, directory!, undefined, null)).rejects.toMatchObject({
      code: 'HOST_NOT_ALLOWED',
      message: 'Tool calls of this session cannot run on the local machine, host "local". Allowed hosts: "build".',
    })
    expect(ctx.workingDirectory.get(owner.session)).toBe(directory)
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' })
    // The access request carries the host it would select. A refused access never reaches a listener, so no listener
    // decides that the host is refused twice.
    expect(requests.map(request => request.host)).toEqual([selected])
    // An access that names no host carries none.
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST])
    await ctx.workingDirectory.set(owner, directory!)
    expect(requests.at(-1)?.host).toBeUndefined()
  })

  it('moves the directory of a Session that may not use the local machine when the move names a listed host', async () => {
    const ctx = await boot()
    const build = await buildHost()
    const owner = await agent(ctx, undefined, null)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build])
    await ctx.execHostPolicy.setCurrentHost(owner, build)
    const selected: WorkingDirectoryHost = { id: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' }
    const child = join(directory!, 'child')
    await mkdir(child)

    // The move names the listed host, so the Session keeps that host and only its local directory changes.
    await expect(ctx.workingDirectory.set(owner, child, undefined, selected)).resolves.toBe(child)
    expect(ctx.workingDirectory.get(owner.session)).toBe(child)
    expect(ctx.workingDirectory.host(owner.session)).toEqual(selected)
    expect(selections(owner).at(-1)).toEqual({ host: 'build', cwd: selected.cwd })
    // A move that names no host selects the local machine, which the Session may not use.
    await expect(ctx.workingDirectory.set(owner, directory!)).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' })
  })

  it('offers list_host, change_host and the host context only while the Session may use more than one machine', async () => {
    const ctx = await boot()
    const build = await buildHost()
    const owner = await agent(ctx, undefined, null)
    const offered = () => ['list_host', 'change_host'].map(name => ctx.tools.get(name, owner) !== undefined)
    expect(offered()).toEqual([false, false])
    expect(ctx.execHostPolicy.canSwitchHosts(owner.session)).toBe(false)
    expect(await contextText(ctx, owner)).toBe('')
    // The executor refuses the call as well as the schema.
    const hidden = await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(hidden.isError && hidden.error.info?.code).toBe('UNKNOWN_TOOL')

    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build])
    expect(offered()).toEqual([true, true])
    expect(ctx.execHostPolicy.canSwitchHosts(owner.session)).toBe(true)
    expect(await contextText(ctx, owner)).toBe('Tool calls run on the local machine, host "local".')
    // Another Agent keeps its own answer.
    const other = await agent(ctx, undefined, null)
    expect(ctx.tools.get('change_host', other)).toBeUndefined()

    // One execution host alone is the Agent's only machine.
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build])
    await ctx.execHostPolicy.setCurrentHost(owner, build)
    expect(offered()).toEqual([false, false])
    expect(ctx.execHostPolicy.canSwitchHosts(owner.session)).toBe(false)
    expect(await contextText(ctx, owner)).toBe('')
  })

  it('offers no host tools as program bindings to a Session that may use one machine', async () => {
    const ctx = await boot({}, 'ptc')
    const owner = await agent(ctx, undefined, null)
    const prompt = await ctx.systemPrompt.assemble({ agent: owner, scope: owner, toolStep: ToolStep.capture(ctx.tools, owner) })
    const sdk = prompt.sections.find(section => section.name === 'tools:sdk')?.text
    expect(sdk).not.toContain('change_host')
    expect(sdk).not.toContain('list_host')
    // A program of that Session is bound to neither tool.
    const runtime = ctx.get('ptcRuntime') as FakeRuntime
    const offered: string[] = []
    runtime.behavior = (request) => {
      offered.push(...Object.keys(request.bindings[0]!.functions))
      return Promise.resolve({ output: [] })
    }
    await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId('run-single'), name: RUN_CODE_NAME, arguments: JSON.stringify({ code: 'program', description: 'run' }) }],
      signal: new AbortController().signal, agent: owner,
    })
    expect(offered).not.toContain('change_host')
    expect(offered).not.toContain('list_host')
  })

  it('applies to the Agents that exist when the plugin loads, and lifts its restrictions when it unloads', async () => {
    const ctx = await boot()
    const single = await agent(ctx, undefined, null)
    const several = await agent(ctx)
    await plugin!.dispose()
    // A tool of another plugin under the same name is no longer hidden from the Agent.
    const dispose = ctx.tools.register(defineTool({
      name: 'change_host', description: 'Another tool.', parameters: {},
      output: { schema: { type: 'null' }, render: () => [] }, execute: () => Promise.resolve(null),
    }))
    expect(ctx.tools.get('change_host', single)).toBeDefined()
    dispose()
    await ctx.plugin(ExecHostPolicy, ExecHostPolicy.Config({}))
    expect(ctx.tools.get('change_host', single)).toBeUndefined()
    expect(ctx.tools.get('change_host', several)).toBeDefined()
  })

  it('refuses a call on a machine the Session may not use, naming the allowed ones', async () => {
    const ctx = await boot()
    const bound = probe(ctx, 'bound_probe', 'bound')
    registerInProcessExecHost(ctx, 'gpu', 'GPU')
    const single = await agent(ctx, undefined, null)
    // A selection the list does not hold.
    single.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: '/' } })
    const refused = await call(ctx, 'bound_probe', {}, single)
    expect(refused.isError && refused.error.info).toEqual({ name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED' })
    expect(refused.isError && refused.error.message).toBe('Tool calls of this session cannot run on host "build". Allowed hosts: "local".')

    const several = await agent(ctx, undefined, [LOCAL_HOST, { kind: 'exec-host', id: 'gpu', cwd: '/' }])
    several.session.append('workspace-root/change', { cwd: LOCAL, host: { id: 'build', cwd: '/' } })
    const guided = await call(ctx, 'bound_probe', {}, several)
    expect(guided.isError && guided.error.message).toBe('Tool calls of this session cannot run on host "build". Allowed hosts: "local", "gpu". Select one with change_host.')
    // change_host and list_host name the Session's hosts only.
    const unknown = await call(ctx, 'change_host', { host: 'build' }, several)
    expect(unknown.isError && unknown.error.message).toBe('invalid arguments: unknown host "build"; available hosts: "local", "gpu"')
    expect((await call(ctx, 'list_host', {}, several)).value).toEqual([
      { host: 'local', displayName: 'Local machine' }, { host: 'gpu', displayName: 'GPU' },
    ])

    const remote = await remoteOnly(ctx)
    remote.session.append('workspace-root/change', { cwd: LOCAL })
    const local = await call(ctx, 'bound_probe', {}, remote)
    expect(local.isError && local.error.message).toBe('Tool calls of this session cannot run on the local machine, host "local". Allowed hosts: "build".')
    // A Session whose only allowed host is not registered has no machine to run a call on.
    const stranded = await agent(ctx, undefined, [{ kind: 'exec-host', id: 'gone', cwd: '/' }])
    const nowhere = await call(ctx, 'bound_probe', {}, stranded)
    expect(nowhere.isError && nowhere.error.message).toBe('Tool calls of this session cannot run on the local machine, host "local". None of its allowed hosts is available.')
    expect(bound).toEqual([])
  })

  /** Call one program entry as a model step does, with the program text a runtime would run. */
  const runProgram = async (ctx: Context, owner: Agent, name: string = RUN_CODE_NAME, args: Record<string, unknown> = {}) => {
    const program = JSON.stringify({ code: 'program', description: 'run', ...args })
    const { results } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId(`program-${++nextId}`), name, arguments: program }],
      signal: new AbortController().signal, agent: owner,
    })
    return results[0]!.result
  }

  it.each(['switch', 'parameter'] as const)('runs a program of a Session that may not use the local machine, whose calls reach its host, in the %s style', async (style) => {
    const ctx = await boot({ style }, 'ptc')
    const runtime = ctx.get('ptcRuntime') as FakeRuntime
    const hosts: (ToolHostTarget | undefined)[] = []
    const bound = probe(ctx, 'bound_probe', 'bound')
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.bound_probe!({})
      hosts.push(bound.at(-1))
      return { output: [] }
    }
    const remote = await remoteOnly(ctx)
    // A program's code runs in this process; its tool calls inherit the target of the run_code call, here the host.
    // In the parameter style an omitted host names the local machine, which the Session may not use, so each call
    // names the listed host; a name outside the list fails before a program starts.
    const attempts = style === 'parameter' ? [{ host: 'build' }, { host: 'nowhere' }] : [{}, {}]
    const errors: (string | false)[] = []
    for (const args of attempts) {
      const ran = await runProgram(ctx, remote, RUN_CODE_NAME, args)
      errors.push(ran.isError ? text(ran) : false)
    }
    expect(errors).toEqual(style === 'parameter'
      ? [false, 'Error: invalid arguments: unknown host "nowhere"; available hosts: "build"']
      : [false, false])
    // A call refused before the program starts records no host.
    expect(hosts).toEqual(style === 'parameter'
      ? [{ id: 'build', cwd: await realpath(process.cwd()) }]
      : [{ id: 'build', cwd: await realpath(process.cwd()) }, { id: 'build', cwd: await realpath(process.cwd()) }])

    // A Session that may also use the local machine runs the program, whose call reaches the host its call targets.
    const both = await agent(ctx)
    await ctx.execHostPolicy.setCurrentHost(both, await buildHost())
    const named = style === 'parameter' ? { host: 'build' } : {}
    expect((await runProgram(ctx, both, RUN_CODE_NAME, named)).isError).toBe(false)
    expect(hosts.at(-1)).toEqual({ id: 'build', cwd: await realpath(process.cwd()) })
  })

  it('starts no program of a nested registry, whose entry runs on the local machine alone', async () => {
    const ctx = await boot()
    const runtime = new FakeRuntime(ctx)
    const runs = vi.fn(() => Promise.resolve({ output: [] }))
    runtime.behavior = runs
    await ctx.plugin(Object.assign((owner: Context) => {
      owner.tools.include(new PtcToolRegistry(owner, { name: 'nested_code', description: 'Run a nested program.', runtime }))
    }, { inject: ['tools'] }))
    const remote = await remoteOnly(ctx)
    // The entry declares no host support, so its call fails on the Session's host and may not run on this machine.
    const onHost = await runProgram(ctx, remote, 'nested_code')
    expect(onHost.isError && onHost.error.info).toEqual({ name: 'HostUnsupportedError', code: 'HOST_UNSUPPORTED' })
    remote.session.append('workspace-root/change', { cwd: LOCAL })
    const onLocal = await runProgram(ctx, remote, 'nested_code')
    expect(onLocal.isError && onLocal.error.info).toEqual({ name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED' })
    expect(runs).not.toHaveBeenCalled()
    expect((await runProgram(ctx, await agent(ctx, undefined, null), 'nested_code')).isError).toBe(false)
    expect(runs).toHaveBeenCalledTimes(1)
  })

  it('selects a host for the first time in the directory the Session was given there', async () => {
    const ctx = await boot()
    const owner = await agent(ctx, undefined, [LOCAL_HOST, { kind: 'exec-host', id: 'build', cwd: directory! }])
    expect((await call(ctx, 'change_host', { host: 'build' }, owner)).value).toMatchObject({ host: 'build', cwd: directory })
  })

  it('keeps a Session that may not use the local machine on its host when its local directory would move', async () => {
    const ctx = await boot()
    const build = await buildHost()
    const { mkdir } = await import('node:fs/promises')
    const moved = join(directory!, 'moved')
    await mkdir(moved)
    const owner = await agent(ctx, undefined, null)
    // The local directory moves while the Session may use the local machine.
    await ctx.workingDirectory.set(owner, moved)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [build])
    await ctx.execHostPolicy.setCurrentHost(owner, build)

    await expect(ctx.workingDirectory.set(owner, directory!)).rejects.toMatchObject({
      name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED',
      message: 'The local directory of this session cannot change: its tool calls cannot run on the local machine. Allowed hosts: "build".',
    })
    // A request for the directory the Session is in moves nothing, under any spelling the filesystem resolves to it.
    for (const same of [moved, '.', `${moved}${sep}`, join('..', 'moved')]) {
      await expect(ctx.workingDirectory.set(owner, same)).resolves.toBe(moved)
    }
    await expect(ctx.workingDirectory.ensure(owner)).resolves.toBe(moved)
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' })
    // A relative path to another directory is a move, and a path the filesystem cannot resolve is the service's to report.
    await expect(ctx.workingDirectory.set(owner, '..')).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' })
    await expect(ctx.workingDirectory.set(owner, join('..', 'missing'))).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' })
    await expect(ctx.workingDirectory.set(owner, 'bad\0path')).rejects.not.toMatchObject({ code: 'HOST_NOT_ALLOWED' })
    await expect(ctx.workingDirectory.set(owner, '')).rejects.toMatchObject({ code: 'WORKING_DIRECTORY_INVALID' })
    expect(ctx.workingDirectory.get(owner.session)).toBe(moved)

    // An Agent that is not the registered one is being placed by its creator, which selects its host afterwards.
    const placed = { ...owner }
    await expect(ctx.workingDirectory.set(placed, directory!)).resolves.toBe(directory)
    await expect(ctx.workingDirectory.set(placed, moved)).resolves.toBe(moved)
    await ctx.execHostPolicy.setCurrentHost(owner, build)

    // Once the list holds this machine again, the Session may leave a directory that no longer exists.
    await rm(moved, { recursive: true })
    expect(ctx.workingDirectory.get(owner.session)).toBe(moved)
    const moved2 = join(directory!, 'moved2')
    await mkdir(moved2)
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST, build])
    await expect(ctx.workingDirectory.set(owner, moved2)).resolves.toBe(moved2)
    expect(ctx.workingDirectory.host(owner.session)).toBeUndefined()
    const changes = owner.session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)
    expect(changes.at(-1)).toEqual({ cwd: moved2 })
  })

  it('records nothing when a restore fails because the original project is gone', async () => {
    const ctx = await boot()
    const build = await buildHost()
    const owner = await remoteOnly(ctx)
    // The Session's directory disappears, and the original project is gone too, so no directory can be restored.
    await rm(directory!, { recursive: true })
    const changes = () => selections(owner)
    const before = changes()
    await expect(ctx.workingDirectory.ensure(owner)).rejects.toMatchObject({ code: 'WORKING_DIRECTORY_UNAVAILABLE' })
    expect(changes()).toEqual(before)
    expect(ctx.workingDirectory.host(owner.session)).toEqual({ id: 'build', cwd: build.kind === 'exec-host' ? build.cwd : '' })
  })

  it('names no host and refuses a move of a Session whose only allowed machines are unregistered', async () => {
    const ctx = await boot()
    // The list names an execution host that is not registered, so the refusal has no name to quote.
    const owner = await agent(ctx, undefined, [{ kind: 'exec-host', id: 'gone', cwd: '/' }])
    const moved = join(directory!, 'moved')
    await mkdir(moved)
    await expect(ctx.workingDirectory.set(owner, moved)).rejects.toMatchObject({
      name: 'HostNotAllowedError', code: 'HOST_NOT_ALLOWED',
      message: 'The local directory of this session cannot change: its tool calls cannot run on the local machine. None of its allowed hosts is available.',
    })
    // A recorded directory the filesystem cannot resolve counts as another directory, so the request is a move: it
    // is refused while the list lacks the local machine and recorded once the list holds it.
    const invalid = `bad${String.fromCharCode(0)}path`
    owner.session.append('workspace-root/change', { cwd: invalid })
    await expect(ctx.workingDirectory.set(owner, moved)).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' })
    ctx.execHostPolicy.setAllowedHosts(owner.session, [LOCAL_HOST])
    await expect(ctx.workingDirectory.set(owner, moved)).resolves.toBe(moved)
    expect(owner.session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)).toEqual([
      { cwd: invalid }, { cwd: moved },
    ])
  })

  it('reports no available host name to a Session whose list holds none of the registered hosts', async () => {
    const ctx = await boot()
    // Both machines are unregistered, so the list holds two and the model sees both host tools, yet neither name is
    // available to it.
    const owner = await agent(ctx, undefined, [{ kind: 'exec-host', id: 'gone', cwd: '/' }, { kind: 'exec-host', id: 'lost', cwd: '/' }])
    const refused = await call(ctx, 'change_host', { host: 'nowhere' }, owner)
    expect(refused.isError && refused.error.message).toBe('invalid arguments: unknown host "nowhere"; available hosts: none')
  })

  it('restricts every Agent of a Host that has no Agent registry', async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-policy-')))
    const ctx = new Context()
    context = ctx
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ExecHostRegistry)
    await ctx.plugin(LocalFileSystem, { cwd: directory })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: directory })
    await ctx.plugin(NativeRoot)
    await ctx.plugin(ExecHostPolicy, ExecHostPolicy.Config({}))
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('no-agent-registry') })
    const build = await buildHost()
    ctx.execHostPolicy.setAllowedHosts(session, [build])
    // No registry can exempt an Agent being placed, so the Session's move to another local directory is refused.
    const moved = join(directory, 'moved')
    await mkdir(moved)
    await expect(ctx.workingDirectory.set(agentFor(ctx, session), moved)).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' })
  })

  it('offers the local machine alone to a prefix query for a scope that no Agent registry holds', async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-policy-')))
    const ctx = new Context()
    context = ctx
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ExecHostRegistry)
    await ctx.plugin(LocalFileSystem, { cwd: directory })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: directory })
    await ctx.plugin(NativeRoot)
    await ctx.plugin(ExecHostPolicy, ExecHostPolicy.Config({ style: 'prefix' }))
    registerInProcessExecHost(ctx, 'build', 'Build box')
    probe(ctx, 'bound_probe', 'bound')
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('no-agent-prefix') })
    ctx.execHostPolicy.setAllowedHosts(session, [LOCAL_HOST, await buildHost()])
    // The Host mounts no Agent registry, so the scope is no Agent whose list the query could read and it returns no
    // prefixed copy.
    expect(ctx.tools.getAll(session).map(entry => entry.name)).toEqual(['bound_probe'])
  })
})
