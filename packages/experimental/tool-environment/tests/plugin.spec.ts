/**
 * The plugin in a hand-built composition with an in-process environment: `change_host`, the selection it
 * records, the prompt context while a non-local host is selected,
 * the files provider, and the roots it adds to.
 */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { PtcInspectableValue, PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@deepseek-ai/dsh-ptc-runtime'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool, projectToolSchema, RUN_CODE_NAME, type ToolEnvironmentId, type ToolEnvironmentTarget, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import * as PtcRoot from '@deepseek-ai/dsh-tool-registry-ptc'
import * as ToolEnvironment from '../src/index.ts'
import { resolveDirectory } from '../src/change-host.ts'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { registerInProcessEnvironment } from './fixtures/in-process-environment.ts'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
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
async function boot(config: Partial<ToolEnvironment.Config> = {}, root: 'native' | 'ptc' | 'none' = 'native'): Promise<Context> {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-tool-environment-')))
  const ctx = new Context()
  context = ctx
  await ctx.plugin(MemorySessionDataService)
  LOCAL = directory
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(EnvironmentRegistry)
  registerInProcessEnvironment(ctx, 'build', 'Build box')
  await ctx.plugin(LocalFileSystem, { cwd: directory })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: directory })
  if (root === 'native') await (rootPlugin = ctx.plugin(NativeRoot))
  if (root === 'ptc') {
    await ctx.plugin(FakeRuntime)
    await (rootPlugin = ctx.plugin(PtcRoot, PtcRoot.Config({})))
  }
  plugin = ctx.plugin(ToolEnvironment, ToolEnvironment.Config({ allowHostSwitch: true, ...config }))
  await plugin
  return ctx
}

async function agent(ctx: Context, seed?: readonly SessionEvent[]): Promise<Agent> {
  const id = brandString<SessionId>(`tool-environment-agent-${++nextId}`)
  const session = await createUnpublishedSession(ctx, { id, ...seed === undefined ? {} : { seed } })
  const value: Agent = {
    id, options: {}, session, model: unsupportedModel(), inbox: unsupportedInbox(),
    status: 'idle', ctx: ctx.plugin(() => {}).ctx,
    followup: () => {}, steer: () => {}, inject: () => {}, send: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(value)
  return value
}

const call = (ctx: Context, name: string, args: Record<string, unknown>, owner?: Agent) => executeToolFixture(ctx, {
  name, callId: ToolCallId(`call-${++nextId}`), arguments: args, signal: new AbortController().signal,
  ...owner === undefined ? {} : { agent: owner },
})

const text = (result: { content: { type: string; text?: string }[] }): string => result.content.map(block => block.text ?? '').join('')

/** The selections an Agent's Session recorded, as `{ environment, cwd }`; null fields select the local environment. */
const selections = (owner: Agent) => owner.session.snapshotEvents().flatMap((event) => {
  if (event.type !== 'workspace-root/change') return []
  const { environment } = event.data
  return [environment === undefined ? { environment: null, cwd: null } : { environment: environment.id, cwd: environment.cwd }]
})

/** A tool recording the environment of each call. */
function probe(ctx: Context, name: string, environment?: 'bound' | 'explicit'): (ToolEnvironmentTarget | undefined)[] {
  const seen: (ToolEnvironmentTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name, description: name, parameters: {}, ...environment === undefined ? {} : { environment },
    output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'ok' }] },
    execute: (_args, exec) => { seen.push(exec.environment); return Promise.resolve(null) },
  }))
  return seen
}

/** The text of the plugin's prompt context; empty text contributes nothing to the request. */
async function contextText(ctx: Context, owner: Agent): Promise<string> {
  const assembly = await ctx.systemPrompt.assemble({ agent: owner, scope: owner })
  return assembly.contexts.find(entry => entry.name === 'tool-environment:current')?.text ?? ''
}

describe('list_host', () => {
  it('reads live host names without opening a connection or changing a remote selection', async () => {
    const ctx = await boot({ localAlias: 'here' })
    const owner = await agent(ctx)
    const open = vi.fn(() => Promise.reject(new Error('host is down')))
    const remove = ctx.environments.register({ handle: ctx.environments.handle('down'), displayName: 'Offline host' }, { open })
    owner.session.append('workspace-root/change', { cwd: LOCAL, environment: { id: 'down', cwd: '/' } })

    const listed = await call(ctx, 'list_host', {}, owner)
    expect(listed.value).toEqual([
      { host: 'here', displayName: 'Local machine' }, { host: 'build', displayName: 'Build box' }, { host: 'down', displayName: 'Offline host' },
    ])
    expect(text(listed)).toBe('Available hosts:\n"here" ("Local machine")\n"build" ("Build box")\n"down" ("Offline host")')
    expect(open).not.toHaveBeenCalled()
    expect(selections(owner)).toEqual([{ environment: 'down', cwd: '/' }])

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
      + 'Tools that do not support the selected host fail; select the local host to use them again. '
      + 'Called from a run_code program, the selection applies from the next run_code call, and the program keeps running on its current host.',
    )
    expect(schema.parameters).toHaveProperty('properties.host.description', 'Host to run the following tool calls on. Use list_host to find host names.')
    registerInProcessEnvironment(ctx, 'gpu', 'GPU')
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
    expect(selections(owner)).toEqual([{ environment: 'build', cwd: await realpath(process.cwd()) }, { environment: null, cwd: null }])
    // Each selection keeps the Session's local directory.
    expect(owner.session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data.cwd)).toEqual([LOCAL, LOCAL])
  })

  it('applies a selection made inside a program from the next root call', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    const parent = { token: Symbol('run_code') as ToolExecution['token'], environment: undefined }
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
    const parent = { token: Symbol('run_code') as ToolExecution['token'], environment: { id: 'build' as ToolEnvironmentId, cwd: directory as string } }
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
    const parent = { token: Symbol('run_code') as ToolExecution['token'], environment: undefined }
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
      { environment: 'build', cwd: directory }, { environment: 'build', cwd: join(directory!, 'sub') },
      { environment: null, cwd: null }, { environment: 'build', cwd: join(directory!, 'sub') },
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
    const owner = await agent(ctx)
    ctx.environments.register({ handle: ctx.environments.handle('down'), displayName: 'Down' }, {
      open: () => Promise.reject(new Error('host is down')),
    })
    const result = await call(ctx, 'change_host', { host: 'down' }, owner)
    expect(text(result)).toContain('host is down')
    // A permission failure is not a missing directory.
    const blocked = await call(ctx, 'change_host', { host: 'build', cwd: '/\0' }, owner)
    expect(blocked.isError).toBe(true)
    expect(selections(owner)).toEqual([])
  })

  it('resolves directories in the environment, and passes on failures other than a missing path', async () => {
    await boot()
    const env = { fs, path, cwd: directory! }
    await writeFile(join(directory!, 'file.txt'), '')
    await expect(resolveDirectory({ base: null, path: null }, env)).resolves.toEqual({ kind: 'directory', path: directory })
    await expect(resolveDirectory({ base: directory!, path: '..' }, env)).resolves.toEqual({ kind: 'directory', path: await realpath(tmpdir()) })
    await expect(resolveDirectory({ base: null, path: 'missing' }, env)).resolves.toEqual({ kind: 'missing', path: join(directory!, 'missing') })
    await expect(resolveDirectory({ base: null, path: 'file.txt' }, env)).resolves.toEqual({ kind: 'not-directory', path: join(directory!, 'file.txt') })
    await expect(resolveDirectory({ base: null, path: 'file.txt/below' }, env)).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('fails change_host when an environment has the name of the local host, and leaves that environment out of list_host', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    registerInProcessEnvironment(ctx, 'local')
    expect((await call(ctx, 'list_host', {}, owner)).value).toEqual([
      { host: 'local', displayName: 'Local machine' }, { host: 'build', displayName: 'Build box' },
    ])
    const result = await call(ctx, 'change_host', { host: 'build' }, owner)
    expect(result.isError && result.error.info).toEqual({ name: 'EnvironmentAliasConflictError', code: 'ENVIRONMENT_ALIAS_CONFLICT' })
    expect(text(result)).toContain('environment "local" has the name of the local environment')
  })

  it('offers no prefixed copies for an environment that has the name of the local host', async () => {
    const ctx = await boot({ style: 'prefix' })
    probe(ctx, 'bound_probe', 'bound')
    registerInProcessEnvironment(ctx, 'local')
    expect(ctx.tools.getAll().map(entry => entry.name)).toEqual(['bound_probe', 'build_bound_probe'])
  })

  it('keeps the host and directory of a run_code call for its program calls, and applies a selection inside it from the next one', async () => {
    const ctx = await boot({}, 'ptc')
    const owner = await agent(ctx)
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(directory!, 'a'))
    await mkdir(join(directory!, 'b'))
    const bound = probe(ctx, 'bound_probe', 'bound')
    owner.session.append('workspace-root/change', { cwd: LOCAL, environment: { id: 'build', cwd: join(directory!, 'a') } })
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
    expect(refused.isError && refused.error.info).toEqual({ name: 'EnvironmentUnsupportedError', code: 'ENVIRONMENT_UNSUPPORTED' })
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
    expect((await ctx.systemPrompt.assemble()).contexts.find(entry => entry.name === 'tool-environment:current')?.text ?? '').toBe('')
  })

  it.each(['switch', 'parameter'] as const)('does not notify tool changes when hosts come and go in the %s style', async (style) => {
    const ctx = await boot({ style })
    const notify = vi.fn()
    ctx.on('tools/change', notify)
    const dispose = registerInProcessEnvironment(ctx, 'gpu', 'GPU')
    dispose()
    expect(notify).not.toHaveBeenCalled()
  })

  it('notifies tool changes when environments are registered or removed in the prefix style', async () => {
    const ctx = await boot({ style: 'prefix' })
    probe(ctx, 'bound_probe', 'bound')
    let changes = 0
    ctx.on('tools/change', () => { changes++ })
    const dispose = registerInProcessEnvironment(ctx, 'gpu', 'GPU')
    expect(ctx.tools.getAll().map(entry => entry.name)).toContain('gpu_bound_probe')
    dispose()
    expect(changes).toBe(2)
    expect(ctx.tools.getAll().map(entry => entry.name)).not.toContain('gpu_bound_probe')
  })

  it('names a removed host by its handle', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const dispose = registerInProcessEnvironment(ctx, 'gone', 'Gone')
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
    expect(plain && 'resolveEnvironment' in plain).toBe(false)
    // Without the plugin, the prompt context no longer names a host.
    expect(await contextText(ctx, owner)).toBe('')
    // The plugin mounts again in the same scope.
    await ctx.plugin(ToolEnvironment, ToolEnvironment.Config({ allowHostSwitch: true }))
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
    expect(entry.resolveEnvironment!({}, exec)).toBeUndefined()
    owner.session.append('workspace-root/change', { cwd: LOCAL, environment: { id: 'build', cwd: '/' } })
    expect(entry.resolveEnvironment!({}, exec)).toEqual({ id: 'build', cwd: '/' })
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
    owner.session.append('workspace-root/change', { cwd: LOCAL, environment: { id: 'build', cwd: '/' } })
    await rootPlugin!.dispose()
    expect(() => ctx.tools.get(RUN_CODE_NAME, owner)).toThrow('selected tool registry is unavailable')
    await ctx.plugin(PtcRoot, PtcRoot.Config({}))
    const entry = ctx.tools.get(RUN_CODE_NAME, owner)!
    expect(entry.origin?.name).toBe(RUN_CODE_NAME)
    const exec = { name: RUN_CODE_NAME, callId: ToolCallId('reloaded'), arguments: {}, signal: new AbortController().signal, agent: owner }
    expect(entry.resolveEnvironment!({}, exec)).toEqual({ id: 'build', cwd: '/' })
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
    const bound = probe(ctx, 'bound_probe', 'bound')
    expect(ctx.tools.get('change_host')).toBeUndefined()
    expect(ctx.tools.get('list_host')).toBeUndefined()
    expect(ctx.tools.get('bound_probe')?.parameters).toMatchObject({ properties: { on: { type: 'string' } } })
    expect((await call(ctx, 'bound_probe', { on: 'build' })).isError).toBe(false)
    expect(bound).toEqual([{ id: 'build' }])
  })

  it('targets the directory last used on the named host in the parameter style', async () => {
    const ctx = await boot({ style: 'parameter' })
    const owner = await agent(ctx)
    const bound = probe(ctx, 'bound_probe', 'bound')
    await call(ctx, 'bound_probe', { host: 'build' }, owner)
    owner.session.append('workspace-root/change', { cwd: LOCAL, environment: { id: 'build', cwd: '/srv/app' } })
    await call(ctx, 'bound_probe', { host: 'build' }, owner)
    expect(bound).toEqual([{ id: 'build' }, { id: 'build', cwd: '/srv/app' }])
  })

  it('offers bound tools under prefixed names with the configured separator in the prefix style, without change_host', async () => {
    const ctx = await boot({ style: 'prefix', separator: '__' })
    const bound = probe(ctx, 'bound_probe', 'bound')
    expect(ctx.tools.getAll().map(entry => entry.name)).toEqual(['bound_probe', 'build__bound_probe'])
    expect((await call(ctx, 'build__bound_probe', {})).isError).toBe(false)
    expect(bound).toEqual([{ id: 'build' }])
  })
})

describe('after the worktree plugin was used', () => {
  const refusal = { name: 'WorktreeSessionError', code: 'HOST_SWITCH_AFTER_WORKTREE' }
  const message = 'This Session has used the worktree plugin and cannot switch hosts. Start a new Session to use `change_host`.'
  const created = { path: '/checkouts/dsh-a', branch: 'dsh-a', baseCommit: 'abc', repositoryRoot: LOCAL }

  /** Boot with the worktree plugin installed beside this one. */
  async function bootWithWorktree(): Promise<Context> {
    const ctx = await boot()
    await ctx.plugin(LocalSubprocess)
    await ctx.plugin(LocalSandbox)
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
    await ctx.plugin(WorktreeService)
    return ctx
  }

  /** Assert that change_host was refused without contacting a host or recording a selection. */
  async function expectRefused(ctx: Context, owner: Agent, host = 'watched'): Promise<void> {
    const before = selections(owner)
    let opened = 0
    const dispose = ctx.environments.register({ handle: ctx.environments.handle('watched'), displayName: 'Watched' }, {
      open: () => { opened++; return Promise.reject(new Error('unreachable')) },
    })
    const result = await call(ctx, 'change_host', { host, cwd: '/nowhere' }, owner)
    dispose()
    expect(result.isError && result.error.info).toEqual(refusal)
    expect(text(result)).toContain(message)
    expect(selections(owner)).toEqual(before)
    expect(opened).toBe(0)
  }

  it('switches hosts while the worktree plugin is installed but unused', async () => {
    const ctx = await bootWithWorktree()
    const owner = await agent(ctx)
    expect(ctx.get('worktrees')).toBeDefined()
    expect((await call(ctx, 'change_host', { host: 'build' }, owner)).isError).toBe(false)
    expect(selections(owner)).toHaveLength(1)
  })

  it('refuses every switch after a checkout was created, including back to the local host and an unknown host', async () => {
    const ctx = await bootWithWorktree()
    const owner = await agent(ctx)
    appendPluginRecord(owner.session, 'plugin:worktree/created', created)
    await expectRefused(ctx, owner)
    await expectRefused(ctx, owner, 'local')
    await expectRefused(ctx, owner, 'nowhere')
  })

  it('refuses a switch after a checkout was entered and then left', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    appendPluginRecord(owner.session, 'plugin:worktree/entered', { path: '/checkouts/dsh-b', repositoryRoot: LOCAL })
    owner.session.append('workspace-root/change', { cwd: LOCAL })
    await expectRefused(ctx, owner)
  })

  it('refuses a switch in a Session resumed from a log that records worktree use', async () => {
    const ctx = await boot()
    const first = await agent(ctx)
    appendPluginRecord(first.session, 'plugin:worktree/created', created)
    const resumed = await agent(ctx, first.session.snapshotEvents())
    await expectRefused(ctx, resumed)
  })

  it('refuses a switch called from a run_code program', async () => {
    const ctx = await boot({}, 'ptc')
    const owner = await agent(ctx)
    appendPluginRecord(owner.session, 'plugin:worktree/created', created)
    const runtime = ctx.get('ptcRuntime') as FakeRuntime
    const errors: string[] = []
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.change_host!({ host: 'build' }).catch((error: unknown) => { errors.push((error as Error).message) })
      return { output: [] }
    }
    const result = (await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId('run-worktree'), name: RUN_CODE_NAME, arguments: JSON.stringify({ code: 'program', description: 'run' }) }],
      signal: new AbortController().signal, agent: owner,
    })).results[0]!.result
    expect(result.isError).toBe(false)
    expect(errors).toEqual([expect.stringContaining(message)])
    // The refused call recorded no host; a plain directory move of the local host may precede it.
    expect(selections(owner).filter(selection => selection.environment !== null)).toEqual([])
  })
})
