/**
 * The `toolEnvironments` service a Host plugin uses to list hosts and select the host of a Session, and the
 * `allowHostSwitch` setting that decides whether the model also reaches `change_host`.
 */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-experimental-worktree'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool, type ToolEnvironmentTarget } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as ToolEnvironment from '../src/index.ts'
import { registerInProcessEnvironment } from './fixtures/in-process-environment.ts'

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

async function boot(config: Partial<ToolEnvironment.Config> = {}): Promise<Context> {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-tool-environments-')))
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
  await ctx.plugin(NativeRoot)
  await ctx.plugin(ToolEnvironment, ToolEnvironment.Config(config))
  return ctx
}

async function agent(ctx: Context): Promise<Agent> {
  const id = brandString<SessionId>(`tool-environments-agent-${++nextCall}`)
  const value: Agent = {
    id, options: {}, session: await createUnpublishedSession(ctx, { id }), model: unsupportedModel(), inbox: unsupportedInbox(),
    status: 'idle', ctx: ctx.plugin(() => {}).ctx,
    followup: () => {}, steer: () => {}, inject: () => {}, send: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(value)
  return value
}

/** A tool that records the target of each call. */
function probe(ctx: Context): (ToolEnvironmentTarget | undefined)[] {
  const seen: (ToolEnvironmentTarget | undefined)[] = []
  ctx.tools.register(defineTool({
    name: 'bound_probe', description: 'Probe.', parameters: {}, environment: 'bound',
    output: { schema: { type: 'null' }, render: () => [] },
    execute: (_args, exec) => { seen.push(exec.environment); return Promise.resolve(null) },
  }))
  return seen
}

const callProbe = (ctx: Context, owner: Agent) => executeToolFixture(ctx, {
  name: 'bound_probe', callId: ToolCallId(`call-${++nextCall}`), arguments: {}, signal: new AbortController().signal, agent: owner,
})

const selections = (owner: Agent) => owner.session.snapshotEvents().flatMap((event) => {
  if (event.type !== 'workspace-root/change') return []
  const { environment } = event.data
  return [environment === undefined ? { environment: null } : { environment: environment.id, cwd: environment.cwd }]
})

describe('allowHostSwitch', () => {
  it('offers neither model tool by default while keeping Host selection available', async () => {
    const ctx = await boot()
    expect(ctx.tools.get('change_host')).toBeUndefined()
    expect(ctx.tools.get('list_host')).toBeUndefined()
    expect(ctx.get('toolEnvironments')).toBeDefined()
  })

  it('offers both model tools when enabled', async () => {
    const ctx = await boot({ allowHostSwitch: true })
    expect(ctx.tools.get('change_host')).toBeDefined()
    expect(ctx.tools.get('list_host')).toBeDefined()
  })
})

describe('toolEnvironments service', () => {
  it('lists the local host first with its platform, then the registered hosts', async () => {
    const ctx = await boot()
    expect(ctx.toolEnvironments.hosts()).toEqual([
      { handle: 'local', displayName: 'Local machine', local: true, platform: process.platform },
      { handle: 'build', displayName: 'Build box', local: false },
    ])
  })

  it('reads no selection before one is recorded, and adopts the selection a Host plugin records', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx)
    expect(ctx.toolEnvironments.selectionOf(owner.session)).toBeUndefined()
    await callProbe(ctx, owner)
    await expect(ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: directory! })).resolves.toEqual({ host: 'build', cwd: directory })
    expect(ctx.toolEnvironments.selectionOf(owner.session)).toEqual({ host: 'build', cwd: directory })
    await callProbe(ctx, owner)
    expect(bound).toEqual([undefined, { id: 'build', cwd: directory }])
    // The local host keeps the Session's local directory in the event.
    expect(selections(owner)).toEqual([{ environment: 'build', cwd: directory }])
  })

  it('returns to the local host with undefined, recording only an effective change', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx)
    await expect(ctx.toolEnvironments.set(owner.session, undefined)).resolves.toBeUndefined()
    expect(selections(owner)).toEqual([])
    await ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: directory! })
    await expect(ctx.toolEnvironments.set(owner.session, undefined)).resolves.toBeUndefined()
    expect(ctx.toolEnvironments.selectionOf(owner.session)).toBeUndefined()
    await callProbe(ctx, owner)
    expect(bound).toEqual([undefined])
    expect(selections(owner)).toEqual([{ environment: 'build', cwd: directory }, { environment: null }])
  })

  it('records one event when a Host plugin selects the same host and directory twice', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    await expect(ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: directory! })).resolves.toEqual({ host: 'build', cwd: directory })
    await expect(ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: directory! })).resolves.toEqual({ host: 'build', cwd: directory })
    expect(ctx.toolEnvironments.selectionOf(owner.session)).toEqual({ host: 'build', cwd: directory })
    expect(selections(owner)).toEqual([{ environment: 'build', cwd: directory }])
  })

  it('returns to the local host when the Host moves the Session directory, and keeps the saved environment the Session follows', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const bound = probe(ctx)
    const moved = join(directory!, 'moved')
    await mkdir(moved)
    const envProfile = { id: 'env-a', additionalRoots: ['/x', '/y'] }
    ctx.workingDirectory.setEnvProfile(owner.session, envProfile)
    await ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: directory! })
    await callProbe(ctx, owner)
    await ctx.workingDirectory.set(owner, moved)
    expect(ctx.toolEnvironments.selectionOf(owner.session)).toBeUndefined()
    await callProbe(ctx, owner)
    expect(bound).toEqual([{ id: 'build', cwd: directory }, undefined])
    // A selection after the move keeps the directory the Session moved to.
    await ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: directory! })
    expect(owner.session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])).toEqual([
      { cwd: LOCAL, envProfile },
      { cwd: LOCAL, environment: { id: 'build', cwd: directory }, envProfile },
      { cwd: moved, envProfile },
      { cwd: moved, environment: { id: 'build', cwd: directory }, envProfile },
    ])
  })

  it('refuses a relative directory, an unknown host, the local host, and a directory the host does not have', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const cases = [
      [{ host: 'build', cwd: 'relative/dir' }, 'directory "relative/dir" of host "build" must be absolute'],
      [{ host: 'nowhere', cwd: '/srv' }, 'unknown host "nowhere"; available hosts: "local", "build"'],
      [{ host: 'local', cwd: '/srv' }, 'host "local" is the local machine, which keeps the Session working directory; select undefined instead'],
      [{ host: 'build', cwd: join(directory!, 'missing') }, `${JSON.stringify(join(directory!, 'missing'))} does not exist on host "build"`],
    ] as const
    for (const [target, message] of cases) {
      await expect(ctx.toolEnvironments.set(owner.session, target)).rejects.toEqual(expect.objectContaining({
        name: 'ToolEnvironmentSelectionError', code: 'TOOL_ENVIRONMENT_SELECTION_INVALID', message: expect.stringContaining(message) as string,
      }))
    }
    expect(selections(owner)).toEqual([])
    expect(ctx.toolEnvironments.selectionOf(owner.session)).toBeUndefined()
  })

  it('reports a regular file as a directory that is not one', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    const { writeFile } = await import('node:fs/promises')
    const file = join(directory!, 'file.txt')
    await writeFile(file, 'text')
    await expect(ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: file }))
      .rejects.toThrow(`${JSON.stringify(file)} is not a directory on host "build"`)
  })

  it('refuses a Session that used the worktree plugin, and fails loud on a conflicting host name', async () => {
    const ctx = await boot()
    const owner = await agent(ctx)
    appendPluginRecord(owner.session, 'plugin:worktree/created', { path: '/checkouts/a', branch: 'a', baseCommit: 'b', repositoryRoot: LOCAL })
    await expect(ctx.toolEnvironments.set(owner.session, { host: 'build', cwd: directory! })).rejects.toEqual(expect.objectContaining({
      name: 'WorktreeSessionError', code: 'HOST_SWITCH_AFTER_WORKTREE',
    }))
    expect(selections(owner)).toEqual([])
    // A registered handle equal to the local alias leaves that environment out of the host list.
    registerInProcessEnvironment(ctx, 'local')
    expect(ctx.toolEnvironments.hosts().map(host => host.handle)).toEqual(['local', 'build'])
    const other = await agent(ctx)
    await expect(ctx.toolEnvironments.set(other.session, { host: 'build', cwd: directory! }))
      .rejects.toThrow('environment "local" has the name of the local environment')
    expect(ctx.toolEnvironments.hosts()).toHaveLength(2)
  })

  it('is removed with the plugin', async () => {
    const ctx = await boot()
    await context!.fiber.dispose()
    context = undefined
    expect(ctx.get('toolEnvironments')).toBeUndefined()
  })
})
