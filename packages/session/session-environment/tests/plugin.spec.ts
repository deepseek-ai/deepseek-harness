/** When a Session gains and loses the other directories of the environment it follows, and when its log records that environment. */
import { mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { checkpointRowsOf, createLiveSession, registerTestAgent, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import * as sessionEnvironment from '../src/index.ts'
import {
  announced, cleanup, compose, contextOf, directories, extraRoots, mountEnvironments, mountRegistry, proposeStep, recordsOf, scratch,
} from './harness.ts'
import type { SavedEnvironments } from './harness.ts'

afterEach(cleanup)
afterEach(() => { vi.restoreAllMocks() })

/** A promise with its resolver, for holding one filesystem read open. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

interface Mounted {
  ctx: Context
  environments: SavedEnvironments
  base: string
  web: string
  api: string
  wiki: string
}

/** The plugin beside saved environments that a test stores directly. */
async function mounted(...names: string[]): Promise<Mounted> {
  const base = await scratch('web', 'api', 'wiki', ...names)
  const ctx = await compose(base)
  const environments = mountEnvironments(ctx)
  await ctx.use(sessionEnvironment)
  return { ctx, environments, base, web: join(base, 'web'), api: join(base, 'api'), wiki: join(base, 'wiki') }
}

/**
 * An announced Agent whose Session follows an environment named after it: the directory the Session started
 * in, then `others`.
 */
async function follower({ ctx, environments }: Pick<Mounted, 'ctx' | 'environments'>, cwd: string | undefined, name: string, others: readonly string[]) {
  environments.store(name, cwd === undefined ? others : [cwd, ...others])
  return await announced(ctx, cwd, name, name)
}

/** The sentence that lists a Session's other directories, or undefined when the context has none. */
async function otherDirectories(ctx: Context, agent: Parameters<typeof contextOf>[1]): Promise<string | undefined> {
  return /Other directories of this session: (\[.*?\])\./.exec(await contextOf(ctx, agent))?.[1]
}

describe('a Session that follows an environment with other directories', () => {
  it('may write them, and the model context names them before the file policy; other Sessions and agentless calls gain nothing', async () => {
    const f = await mounted()
    const { ctx, web, api, wiki } = f
    const { agent } = await follower(f, web, 'follower', [api, wiki])
    const single = await announced(ctx, web, 'single')

    expect(ctx.sandboxPolicy.resolve({ session: agent.session })).toEqual({
      mode: 'workspace-write', workspaceRoot: web, additionalWritableRoots: [api, wiki], sessionId: agent.session.id,
    })
    const context = await contextOf(ctx, agent)
    // Its own paragraph, directly before the file policy.
    expect(context).toContain(`Other directories of this session: ${JSON.stringify([api, wiki])}.\n\nCurrent DSH file policy:`)
    expect(context).toContain(`Additional writable directories: ${JSON.stringify([api, wiki])}.`)
    expect(extraRoots(ctx, single.agent)).toBeUndefined()
    expect(await otherDirectories(ctx, single.agent)).toBeUndefined()
    // A Session without other directories receives the context it had without this plugin.
    expect(await contextOf(ctx, single.agent)).toMatch(/^Current DSH file policy:/m)
    expect(ctx.sandboxPolicy.resolve().additionalWritableRoots).toBeUndefined()
    expect(renderContextSnapshot(await ctx.systemPrompt.assemble())).not.toContain('Other directories')
  })

  it('names them under read-only too, where the policy grants no write', async () => {
    const f = await mounted()
    const { agent } = await follower(f, f.web, 'read-only', [f.api])
    setSandboxMode(agent.session, 'read-only')
    const context = await contextOf(f.ctx, agent)
    expect(context).toContain(`Other directories of this session: ${JSON.stringify([f.api])}.`)
    expect(context).toContain('Current DSH file policy: read-only.')
    expect(context).not.toContain('Additional writable directories')
  })

  it('gains nothing for a directory that is missing, relative, a symlink, inside its main folder, or inside another one', async () => {
    const f = await mounted('web/packages/ui', 'api/src')
    const { ctx, base, web, api, wiki } = f
    await symlink(wiki, join(base, 'wiki-link'))
    const listed = [join(base, 'missing'), 'wiki', join(base, 'wiki-link'), join(web, 'packages', 'ui'), join(api, 'src'), api]
    const { agent } = await follower(f, web, 'filtered', listed)
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
  })

  it('may write a directory of the environment that contains its main folder', async () => {
    const f = await mounted()
    const { agent } = await follower(f, f.web, 'outer', [f.api, f.base])
    expect(extraRoots(f.ctx, agent)).toEqual([f.base])
  })

  it('compares with the physical main folder when its header records a symlink', async () => {
    const f = await mounted('web/docs')
    const { ctx, environments, base, web, api } = f
    await symlink(web, join(base, 'web-link'))
    // The environment stores the physical directory, which the header's spelling does not equal.
    environments.store('linked-main', [web, join(web, 'docs'), api])
    const { agent } = await announced(ctx, join(base, 'web-link'), 'linked-main', 'linked-main')
    expect(extraRoots(ctx, agent)).toEqual([api])
  })

  it('keeps the directories while its main folder is gone and when its header records no directory', async () => {
    const f = await mounted()
    const { ctx, base, web, api } = f
    const gone = await follower(f, join(base, 'gone'), 'gone-main', [api])
    expect(extraRoots(ctx, gone.agent)).toEqual([api])
    const headerless = await follower(f, undefined, 'headerless', [web, api])
    expect(extraRoots(ctx, headerless.agent)).toEqual([web, api])
  })

  it('loses a directory that disappeared at the next step and regains it once it is back, without any event', async () => {
    const f = await mounted()
    const { ctx, web, api, wiki } = f
    const { agent } = await follower(f, web, 'vanishing', [api, wiki])
    const events = agent.session.snapshotEvents().length

    await rm(api, { recursive: true })
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    await expect(proposeStep(ctx, agent, 2)).resolves.toEqual({ kind: 'enter', messages: [] })
    expect(extraRoots(ctx, agent)).toEqual([wiki])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([wiki]))

    await mkdir(api)
    await proposeStep(ctx, agent, 3)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api, wiki]))
    expect(agent.session.snapshotEvents()).toHaveLength(events)
  })

  it('names them when optional runtime context is suppressed', async () => {
    const f = await mounted()
    const { agent } = await follower(f, f.web, 'suppressed', [f.api])
    f.ctx.systemPrompt.suppressRuntimeContext()
    expect(await contextOf(f.ctx, agent)).toContain(`Other directories of this session: ${JSON.stringify([f.api])}.`)
  })

  it('names a directory whose name reads like a prompt variable as it is', async () => {
    const f = await mounted('{{name}}')
    const literal = join(f.base, '{{name}}')
    const { agent } = await follower(f, f.web, 'literal', [literal])
    // Under read-only the file policy names no directory, so this sentence is the only one that carries the name.
    setSandboxMode(agent.session, 'read-only')
    expect(await otherDirectories(f.ctx, agent)).toBe(JSON.stringify([literal]))
  })

  it('keeps one grant per directory across steps that change nothing', async () => {
    const f = await mounted()
    const grant = vi.spyOn(f.ctx.sandboxPolicy, 'registerWritableRoot')
    const { agent } = await follower(f, f.web, 'steady', [f.api])
    await proposeStep(f.ctx, agent, 1)
    await proposeStep(f.ctx, agent, 2)
    expect(grant).toHaveBeenCalledTimes(1)
  })

  it('inspects its main folder and each other directory once per step', async () => {
    const f = await mounted()
    const { ctx, web, api, wiki } = f
    const { agent } = await follower(f, web, 'inspected-once', [api, wiki])
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, agent, 1)
    expect(resolve.mock.calls.map(([path]) => path)).toEqual([web, api, wiki])
    resolve.mockClear()
    await proposeStep(ctx, agent, 2)
    expect(resolve.mock.calls.map(([path]) => path)).toEqual([web, api, wiki])
  })

  it('reads no directory for a Session that follows no environment or whose environment lists only its own directory', async () => {
    const f = await mounted()
    const resolve = vi.spyOn(f.ctx.fs, 'resolve')
    const plain = await announced(f.ctx, f.web, 'plain')
    const alone = await follower(f, f.web, 'alone', [])
    for (const { agent } of [plain, alone]) {
      await proposeStep(f.ctx, agent, 1)
      await proposeStep(f.ctx, agent, 2)
      expect(extraRoots(f.ctx, agent)).toBeUndefined()
    }
    expect(resolve).not.toHaveBeenCalled()
  })
})

describe('a change of what the Session follows', () => {
  it('keeps the directories a turn started with while the environment changes, and takes the new list when the next turn starts, without any event', async () => {
    const f = await mounted()
    const { ctx, environments, web, api, wiki } = f
    const { agent } = await follower(f, web, 'changing', [api])
    const events = agent.session.snapshotEvents().length

    environments.store('changing', [web, wiki])
    // The running turn keeps what it started with.
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([api])
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([wiki])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([wiki]))

    // An environment that lists no other directory leaves the Session with none.
    environments.store('changing', [web])
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
    expect(agent.session.snapshotEvents()).toHaveLength(events)
  })

  it('leaves the Session with its own directory once the registry no longer stores the environment', async () => {
    const f = await mounted()
    const { ctx, environments, web, api } = f
    const { agent } = await follower(f, web, 'orphaned', [api])
    environments.remove('orphaned')
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    // The record stays, and nothing is inspected for it.
    expect(recordsOf(agent)).toEqual([{ id: 'orphaned' }])
    expect(resolve).not.toHaveBeenCalled()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
  })

  it('grants and records nothing where no workspace registry is mounted', async () => {
    const base = await scratch('web', 'api')
    const ctx = await compose(base)
    await ctx.use(sessionEnvironment)
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    const { agent } = await announced(ctx, join(base, 'web'), 'no-registry', 'stored-elsewhere')
    const unrecorded = await announced(ctx, join(base, 'web'), 'no-registry-unrecorded')
    await proposeStep(ctx, agent, 1)
    await proposeStep(ctx, unrecorded.agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: 'stored-elsewhere' }])
    expect(recordsOf(unrecorded.agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(resolve).not.toHaveBeenCalled()
  })
})

describe('the lifetime of the registrations', () => {
  it('ends them when the Agent is disposed and registers again for a later Agent, since nothing is stored', async () => {
    const f = await mounted()
    const { ctx, api } = f
    const first = await follower(f, f.web, 'resumed', [api])
    await first.dispose()
    expect(extraRoots(ctx, first.agent)).toBeUndefined()

    const scope = ctx.use(() => {})
    const second = { ...first.agent, ctx: scope.ctx }
    const registration = registerTestAgent(ctx, second)
    await registration
    expect(extraRoots(ctx, second)).toEqual([api])
    await registration()
  })

  it('hands them to an Agent that replaces another on the same Session, and the earlier Agent\'s end changes nothing', async () => {
    const f = await mounted()
    const { ctx, api } = f
    const first = await follower(f, f.web, 'replaced', [api])
    const grant = vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot')
    const replacement = { ...first.agent, ctx: ctx.use(() => {}).ctx }
    await ctx.parallel('agent/created', { agent: replacement, source: 'compact' })
    expect(grant).toHaveBeenCalledTimes(1)
    ctx.emit('agent/disposed', { agent: first.agent })
    expect(extraRoots(ctx, replacement)).toEqual([api])
    ctx.emit('agent/disposed', { agent: replacement })
    expect(extraRoots(ctx, replacement)).toBeUndefined()
  })

  it('registers at the next step for an Agent that existed before the plugin was mounted', async () => {
    const base = await scratch('web', 'api')
    const ctx = await compose(base)
    const environments = mountEnvironments(ctx)
    const { agent } = await follower({ ctx, environments }, join(base, 'web'), 'earlier', [join(base, 'api')])
    await ctx.use(sessionEnvironment)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([join(base, 'api')])
  })

  it('registers nothing for reads that were queued when the Agent was disposed', async () => {
    const base = await scratch('web', 'api', 'wiki')
    const ctx = await compose(base)
    const environments = mountEnvironments(ctx)
    const plugin = ctx.use(sessionEnvironment)
    await plugin
    const { agent, dispose } = await follower({ ctx, environments }, join(base, 'web'), 'disposed-early', [])
    environments.store('disposed-early', [join(base, 'web'), join(base, 'api'), join(base, 'wiki')])
    const grant = vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot')
    const entered = gate()
    const released = gate()
    const original = ctx.fs.resolve.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'resolve').mockImplementationOnce(async (...args) => {
      entered.open()
      await released.promise
      return original(...args)
    })
    const inspecting = proposeStep(ctx, agent, 1)
    await entered.promise
    const queued = proposeStep(ctx, agent, 2)
    await dispose()
    released.open()
    // The unload waits for both reads: the one that was inspecting and the one queued behind it.
    await plugin.dispose()
    expect(grant).not.toHaveBeenCalled()
    await Promise.all([inspecting, queued])
  })

  it('ends them when the plugin unloads, after the reads it started', async () => {
    const base = await scratch('web', 'api')
    const ctx = await compose(base)
    const environments = mountEnvironments(ctx)
    const plugin = ctx.use(sessionEnvironment)
    await plugin
    const { agent } = await follower({ ctx, environments }, join(base, 'web'), 'unloaded', [join(base, 'api')])
    expect(extraRoots(ctx, agent)).toEqual([join(base, 'api')])
    await plugin.dispose()
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
  })

  it('continues a step without reading the environment once unload starts', async () => {
    const base = await scratch('web')
    const ctx = await compose(base)
    const environments = mountEnvironments(ctx)
    const plugin = ctx.use(sessionEnvironment)
    await plugin
    const { agent } = await follower({ ctx, environments }, join(base, 'web'), 'late', [])
    const get = vi.spyOn(environments.source.environments, 'get')
    ctx.on('agent/pre-step', async (_event, next) => {
      const unloading = plugin.dispose()
      const result = await next()
      await unloading
      return result
    }, { prepend: true })
    await expect(proposeStep(ctx, agent, 1)).resolves.toMatchObject({ kind: 'enter' })
    expect(get).not.toHaveBeenCalled()
  })

  it('registers nothing for a read that the plugin\'s unload or the caller cancelled', async () => {
    const base = await scratch('web', 'api')
    const ctx = await compose(base)
    const environments = mountEnvironments(ctx)
    const plugin = ctx.use(sessionEnvironment)
    await plugin
    const { agent } = await follower({ ctx, environments }, join(base, 'web'), 'cancelled', [])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const entered = gate()
    const released = gate()
    vi.spyOn(ctx.fs, 'resolve').mockImplementation(async (_path, options) => {
      entered.open()
      await released.promise
      throw options?.signal?.reason ?? new Error('read failed')
    })
    environments.store('cancelled', [join(base, 'web'), join(base, 'api')])
    const inspecting = proposeStep(ctx, agent, 1)
    await entered.promise
    const unloaded = plugin.dispose()
    released.open()
    await unloaded
    expect(extraRoots(ctx, agent)).toBeUndefined()
    // A cancelled read reports no directory as unreadable.
    expect(warn).not.toHaveBeenCalled()
    await inspecting
  })

  it('logs, grants nothing, and names nothing when a grant is refused, as during its own unload', async () => {
    const f = await mounted()
    const { ctx, api, wiki } = f
    const debug = vi.spyOn(ctx.logger, 'debug').mockImplementation(() => {})
    const original = ctx.sandboxPolicy.registerWritableRoot.bind(ctx.sandboxPolicy)
    vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot').mockImplementation((session, directory) => {
      if (directory === wiki) throw new Error('inactive context')
      return original(session, directory)
    })
    const { agent } = await follower(f, f.web, 'refused', [api, wiki])
    // The directory granted before the refusal is released with it, and the model is told of none.
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('could not register the directories of Session "refused"'))
  })

  it('keeps the registrations and reports a read that fails', async () => {
    const f = await mounted()
    const { ctx, environments, web, api, wiki } = f
    const { agent } = await follower(f, web, 'failed-read', [api])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const register = ctx.sandboxPolicy.registerWritableRoot.bind(ctx.sandboxPolicy)
    vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot').mockImplementationOnce(() => { throw new Error('policy unavailable') })
      .mockImplementation(register)
    environments.store('failed-read', [web, api, wiki])
    // The refused grant releases the others with it; the next step registers the whole list.
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(warn).not.toHaveBeenCalled()
    // A failure outside the registrations themselves rejects the read; the next turn lists again.
    environments.store('failed-read', [web, wiki])
    vi.spyOn(environments.source.environments, 'get').mockImplementationOnce(() => { throw new Error('registry unavailable') })
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not apply the environment of Session "failed-read"; its registrations stay as they are: Error: registry unavailable'))
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([wiki])
  })

  it('treats a directory it cannot inspect as missing and reports it once', async () => {
    const f = await mounted()
    const { ctx, api, wiki } = f
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const original = ctx.fs.resolve.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'resolve').mockImplementation(async (path, options) => {
      if (path === api) throw new Error('EACCES: permission denied')
      return original(path, options)
    })
    const { agent } = await follower(f, f.web, 'unreadable', [api, wiki])
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([wiki])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`could not inspect ${JSON.stringify(api)} for Session "unreadable"; it is treated as missing: Error: EACCES`))
  })
})

describe('recording the environment a Session follows, beside a workspace registry', () => {
  async function registered(...names: string[]) {
    const base = await scratch('web', 'api', 'wiki', ...names)
    const ctx = await compose(base)
    await mountRegistry(ctx)
    await ctx.use(sessionEnvironment)
    return { ctx, base, web: join(base, 'web'), api: join(base, 'api'), wiki: join(base, 'wiki') }
  }

  it('records the default environment of the workspace that accounts the Session when its first turn starts, once', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(web, api))
    const { agent } = await announced(ctx, web, 'joining')
    await workspace.attachSession(agent.session.id)
    // Joining a workspace writes nothing, and only the first step of a turn records an environment.
    await proposeStep(ctx, agent, 2)
    expect(recordsOf(agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    // The same step already grants and lists the directories of what it recorded.
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toHaveLength(1)
  })

  it('records it for a Session that did not start in the environment\'s main directory', async () => {
    const { ctx, web, api, wiki } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    const member = await announced(ctx, web, 'started-in-earlier-main')
    const outside = await announced(ctx, wiki, 'started-outside')
    await workspace.attachSession(member.agent.session.id)
    await workspace.attachSession(outside.agent.session.id)
    // The main directory changes before either Session ran a turn.
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(api, web))
    await proposeStep(ctx, member.agent, 1)
    await proposeStep(ctx, outside.agent, 1)
    expect(recordsOf(member.agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    expect(extraRoots(ctx, member.agent)).toEqual([api])
    // A Session that started in none of the environment's directories gains all of them.
    expect(recordsOf(outside.agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    expect(extraRoots(ctx, outside.agent)).toEqual([api, web])
  })

  it('keeps following the recorded environment while its directories change, and takes them when a turn starts', async () => {
    const { ctx, web, api, wiki } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(web, api))
    const { agent } = await announced(ctx, web, 'main-moved')
    await workspace.attachSession(agent.session.id)
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([api])

    // A resource change writes nothing to the log: the running turn keeps its directories and the next turn takes the new ones.
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(api, web, wiki))
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([api])
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
  })

  it('leaves a Session with its own directory after its workspace and the environment were deleted', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(web, api))
    const { agent } = await announced(ctx, web, 'workspace-deleted')
    await workspace.attachSession(agent.session.id)
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([api])
    await ctx.workspaceRegistry.delete(workspace.id)
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
  })

  it('keeps the environment a log already names when a workspace accounts the Session', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(web, api))
    const { agent } = await announced(ctx, web, 'already-recorded', 'recorded-earlier')
    await workspace.attachSession(agent.session.id)
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: 'recorded-earlier' }])
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('reports a record that cannot be written and grants nothing; the next turn records it', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(web, api))
    const { agent } = await announced(ctx, web, 'unwritable')
    await workspace.attachSession(agent.session.id)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    vi.spyOn(agent.session, 'append').mockImplementationOnce(() => { throw new Error('log closed') })
    await expect(proposeStep(ctx, agent, 1)).resolves.toEqual({ kind: 'enter', messages: [] })
    expect(recordsOf(agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not apply the environment of Session "unwritable"; its registrations stay as they are: Error: log closed'))
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    expect(extraRoots(ctx, agent)).toEqual([api])
  })

  it('skips the record and the registration of a step whose turn is already cancelled', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, directories(web, api))
    const { agent } = await announced(ctx, web, 'cancelled-turn')
    await workspace.attachSession(agent.session.id)
    const controller = new AbortController()
    controller.abort(new Error('turn cancelled'))
    await proposeStep(ctx, agent, 1, controller.signal)
    expect(recordsOf(agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('records an environment of one resource and inspects nothing for it', async () => {
    const { ctx, web } = await registered()
    const { agent } = await announced(ctx, web, 'single-folder')
    const workspace = await ctx.workspaceRegistry.create(web)
    await workspace.attachSession(agent.session.id)
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('leaves a Session alone that no workspace accounts', async () => {
    const { ctx, web } = await registered()
    const { agent } = await announced(ctx, web, 'unowned')
    await ctx.workspaceRegistry.create(web)
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([])
    expect(resolve).not.toHaveBeenCalled()
  })

  it('follows the environment its log names although no workspace accounts the Session', async () => {
    const { ctx, web, api, wiki } = await registered()
    const { defaultEnvironmentId } = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(defaultEnvironmentId, directories(web, api, wiki))
    const { agent } = await announced(ctx, web, 'unaccounted', defaultEnvironmentId)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    await ctx.workspaceRegistry.environments.setResources(defaultEnvironmentId, directories(web, wiki))
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: defaultEnvironmentId }])
    expect(extraRoots(ctx, agent)).toEqual([wiki])
  })
})

describe('the record in the Session log', () => {
  it('reads the same from the whole log and from a checkpoint plus the events after it, and the last event answers', async () => {
    const base = await scratch('web')
    const ctx = await compose(base)
    await ctx.use(sessionEnvironment)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('checkpointed'), meta: { cwd: join(base, 'web') } })
    const before = checkpointRowsOf(ctx, session)
    session.append('environment/change', { id: 'env-first' })
    const middle = checkpointRowsOf(ctx, session)
    session.append('environment/change', { id: 'env-shop' })
    const source = {
      header: session.header, events: session.snapshotEvents(), inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen' as const,
    }
    expect(checkpointRowsOf(ctx, session).environment!.val).toEqual({ id: 'env-shop' })
    expect(restoreCheckpoint(ctx, middle, source).checkpoint.environment!.val).toEqual({ id: 'env-shop' })
    // Rows taken before any record fold the whole suffix from "follows none".
    expect(before.environment!.val).toBeNull()
    expect(restoreCheckpoint(ctx, before, source).checkpoint.environment!.val).toEqual({ id: 'env-shop' })
  })

  it('reads the whole log again when the checkpoint has no row, a row of another version, or a row its schema rejects', async () => {
    const base = await scratch('web')
    const ctx = await compose(base)
    await ctx.use(sessionEnvironment)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('unusable-checkpoint'), meta: { cwd: join(base, 'web') } })
    session.append('environment/change', { id: 'env-first' })
    session.append('environment/change', { id: 'env-shop' })
    const source = {
      header: session.header, events: session.snapshotEvents(), inheritedEventCount: SessionLogOffset(0), eventState: 'shared-frozen' as const,
    }
    // Each unusable row sits at the end of the log: a reader that kept it would apply no event and answer its value.
    const current = checkpointRowsOf(ctx, session).environment!
    const unusable = [
      {},
      { environment: { ...current, ver: current.ver + 1, val: { id: 'other-version' } } },
      { environment: { ...current, val: { id: '' } } },
      { environment: { ...current, val: { id: 1 } } },
    ]
    for (const rows of unusable) {
      expect(restoreCheckpoint(ctx, rows, source).checkpoint.environment).toEqual(current)
    }
  })
})

describe('the Session of a subagent', () => {
  it('records the environment the log of its live creator names when its first turn starts, and so does a subagent it creates', async () => {
    const f = await mounted()
    const { ctx, web, api } = f
    const creator = await follower(f, web, 'creator', [api])
    const child = await announced(ctx, web, 'child', undefined, { origin: 'subagent', parentSession: creator.agent.id })
    const grandchild = await announced(ctx, web, 'grandchild', undefined, { origin: 'subagent', parentSession: child.agent.id })
    // Creation records nothing.
    expect(recordsOf(child.agent)).toEqual([])
    await proposeStep(ctx, child.agent, 1)
    expect(recordsOf(child.agent)).toEqual([{ id: 'creator' }])
    expect(extraRoots(ctx, child.agent)).toEqual([api])
    expect(await otherDirectories(ctx, child.agent)).toBe(JSON.stringify([api]))
    await proposeStep(ctx, grandchild.agent, 1)
    expect(recordsOf(grandchild.agent)).toEqual([{ id: 'creator' }])
    await proposeStep(ctx, child.agent, 1)
    expect(recordsOf(child.agent)).toHaveLength(1)
  })

  it('records nothing while its creator follows none or has no live Agent', async () => {
    const f = await mounted()
    const { ctx, web, api } = f
    const plain = await announced(ctx, web, 'plain-creator')
    const ofPlain = await announced(ctx, web, 'child-of-plain', undefined, { origin: 'subagent', parentSession: plain.agent.id })
    const ended = await follower(f, web, 'ended-creator', [api])
    const ofEnded = await announced(ctx, web, 'child-of-ended', undefined, { origin: 'subagent', parentSession: ended.agent.id })
    await ended.dispose()
    for (const { agent } of [ofPlain, ofEnded]) {
      await proposeStep(ctx, agent, 1)
      expect(recordsOf(agent)).toEqual([])
      expect(extraRoots(ctx, agent)).toBeUndefined()
    }
  })

  it('leaves a Session that only names a source, as a side conversation does, without a record', async () => {
    const f = await mounted()
    const source = await follower(f, f.web, 'source', [f.api])
    const side = await announced(f.ctx, f.web, 'side', undefined, { origin: 'side', parentSession: source.agent.id })
    await proposeStep(f.ctx, side.agent, 1)
    expect(recordsOf(side.agent)).toEqual([])
  })
})
