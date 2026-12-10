/** When a Session gains and loses the other directories of the environment it follows, and when its log records that environment. */
import { mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import * as sessionEnvironment from '../src/index.ts'
import { announced, cleanup, compose, contextOf, extraRoots, mountEnvironments, mountRegistry, proposeStep, recordsOf, scratch } from './harness.ts'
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
  await ctx.plugin(sessionEnvironment)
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
  it('may write them, and the model context names them after the working directory; other Sessions and agentless calls gain nothing', async () => {
    const f = await mounted()
    const { ctx, web, api, wiki } = f
    const { agent } = await follower(f, web, 'follower', [api, wiki])
    const single = await announced(ctx, web, 'single')

    expect(ctx.sandboxPolicy.resolve({ session: agent.session })).toEqual({
      mode: 'workspace-write', workspaceRoot: web, additionalWritableRoots: [api, wiki], sessionId: agent.session.id,
    })
    const context = await contextOf(ctx, agent)
    // Its own paragraph, between the working directory and the file policy.
    expect(context).toContain(
      `Current working directory: ${JSON.stringify(web)}.\n\nOther directories of this session: ${JSON.stringify([api, wiki])}.\n\nCurrent DSH file policy:`,
    )
    expect(context).toContain(`Additional writable directories: ${JSON.stringify([api, wiki])}.`)
    expect(extraRoots(ctx, single.agent)).toBeUndefined()
    expect(await otherDirectories(ctx, single.agent)).toBeUndefined()
    // A Session without other directories receives the context it had without this plugin.
    expect(await contextOf(ctx, single.agent)).toContain(`Current working directory: ${JSON.stringify(web)}.\n\nCurrent DSH file policy:`)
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

  it('names them when optional runtime context is suppressed, as the working directory is', async () => {
    const f = await mounted()
    const { agent } = await follower(f, f.web, 'suppressed', [f.api])
    f.ctx.systemPrompt.suppressRuntimeContext()
    const context = await contextOf(f.ctx, agent)
    expect(context).toContain(`Current working directory: ${JSON.stringify(f.web)}.`)
    expect(context).toContain(`Other directories of this session: ${JSON.stringify([f.api])}.`)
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

  it('grants nothing where no workspace registry is mounted', async () => {
    const base = await scratch('web', 'api')
    const ctx = await compose(base)
    await ctx.plugin(sessionEnvironment)
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    const { agent } = await announced(ctx, join(base, 'web'), 'no-registry', 'stored-elsewhere')
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: 'stored-elsewhere' }])
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('ends the grants in the step that records another environment; the next step of the same turn grants the directories of that one', async () => {
    const f = await mounted()
    const { ctx, environments, web, api, wiki } = f
    const { agent } = await follower(f, web, 'switching', [api])
    environments.store('other', [web, wiki])
    const seen: Array<readonly string[] | undefined> = []
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'environment/change') seen.push(extraRoots(ctx, agent))
    })
    const resolve = vi.spyOn(ctx.fs, 'resolve')

    ctx.workingDirectory.setEnvironment(agent.session, { id: 'other' })
    // Another observer of the same event already resolves a policy without the earlier environment's directory.
    expect(seen).toEqual([undefined])
    // The event itself inspects no directory.
    expect(resolve).not.toHaveBeenCalled()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([wiki])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([wiki]))
  })

  it('keeps the grants across a move of the Session', async () => {
    const f = await mounted('web/worktree')
    const { agent } = await follower(f, f.web, 'moving', [f.api])
    await f.ctx.workingDirectory.set(agent, join(f.web, 'worktree'))
    expect(extraRoots(f.ctx, agent)).toEqual([f.api])
    expect(await otherDirectories(f.ctx, agent)).toBe(JSON.stringify([f.api]))
  })

  it('ignores the events of a Session that has no Agent', async () => {
    const f = await mounted()
    const { agent, dispose } = await follower(f, f.web, 'ended', [f.api])
    await dispose()
    f.environments.store('other', [f.web, f.wiki])
    f.ctx.workingDirectory.setEnvironment(agent.session, { id: 'other' })
    expect(extraRoots(f.ctx, agent)).toBeUndefined()
  })

  it('grants nothing from a read during which the log named another environment; a later read decides', async () => {
    const f = await mounted()
    const { ctx, environments, web, api, wiki } = f
    const { agent } = await follower(f, web, 'overtaken', [])
    environments.store('overtaken', [web, api])
    environments.store('other', [web, wiki])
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
    ctx.workingDirectory.setEnvironment(agent.session, { id: 'other' })
    released.open()
    await inspecting
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 3)
    expect(extraRoots(ctx, agent)).toEqual([wiki])
  })
})

describe('the lifetime of the registrations', () => {
  it('ends them when the Agent is disposed and registers again for a later Agent, since nothing is stored', async () => {
    const f = await mounted()
    const { ctx, api } = f
    const first = await follower(f, f.web, 'resumed', [api])
    await first.dispose()
    expect(extraRoots(ctx, first.agent)).toBeUndefined()

    const scope = ctx.plugin(() => {})
    const second = { ...first.agent, ctx: scope.ctx }
    const registration = ctx.agents.register(second)
    await registration
    expect(extraRoots(ctx, second)).toEqual([api])
    await registration()
  })

  it('hands them to an Agent that replaces another on the same Session, and the earlier Agent\'s end changes nothing', async () => {
    const f = await mounted()
    const { ctx, api } = f
    const first = await follower(f, f.web, 'replaced', [api])
    const grant = vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot')
    const replacement = { ...first.agent, ctx: ctx.plugin(() => {}).ctx }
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
    await ctx.plugin(sessionEnvironment)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([join(base, 'api')])
  })

  it('registers nothing for reads that were queued when the Agent was disposed', async () => {
    const base = await scratch('web', 'api', 'wiki')
    const ctx = await compose(base)
    const environments = mountEnvironments(ctx)
    const plugin = await ctx.plugin(sessionEnvironment)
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
    const plugin = await ctx.plugin(sessionEnvironment)
    const { agent } = await follower({ ctx, environments }, join(base, 'web'), 'unloaded', [join(base, 'api')])
    expect(extraRoots(ctx, agent)).toEqual([join(base, 'api')])
    await plugin.dispose()
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
  })

  it('registers nothing for a read that the plugin\'s unload or the caller cancelled', async () => {
    const base = await scratch('web', 'api')
    const ctx = await compose(base)
    const environments = mountEnvironments(ctx)
    const plugin = await ctx.plugin(sessionEnvironment)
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
    // A failure outside the registrations themselves rejects the read; the next step reads again.
    const environment = ctx.workingDirectory.environment.bind(ctx.workingDirectory)
    vi.spyOn(ctx.workingDirectory, 'environment').mockImplementationOnce(() => { throw new Error('projection unavailable') })
      .mockImplementation(environment)
    await proposeStep(ctx, agent, 4)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not read the directories of Session "failed-read"; its registrations stay as they are: Error: projection unavailable'))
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
    const plugin = await ctx.plugin(sessionEnvironment)
    return { ctx, plugin, base, web: join(base, 'web'), api: join(base, 'api'), wiki: join(base, 'wiki') }
  }

  /** Account a Session the way a registry that held it before this plugin's listener existed does: without the join announcement. */
  async function accountedBeforeMount(name: string, resources: (dirs: { web: string; api: string; wiki: string }) => string[]) {
    const base = await scratch('web', 'api', 'wiki')
    const dirs = { web: join(base, 'web'), api: join(base, 'api'), wiki: join(base, 'wiki') }
    const ctx = await compose(base)
    await mountRegistry(ctx)
    const { agent } = await announced(ctx, dirs.web, name)
    const workspace = await ctx.workspaceRegistry.create(dirs.web)
    await workspace.attachSession(agent.session.id)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, resources(dirs))
    const plugin = await ctx.plugin(sessionEnvironment)
    return { ctx, plugin, agent, workspace, ...dirs }
  }

  it('records the environment of a live Session when it joins a workspace, before its first turn', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const { agent } = await announced(ctx, web, 'joining')
    await workspace.attachSession(agent.session.id)
    // The attach resolves after the record is written; no turn has started.
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    // The record grants nothing by itself: the read before the first model request does.
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await workspace.attachSession(agent.session.id)
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toHaveLength(1)
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
  })

  it('keeps following the environment recorded at the join after its main directory changed, and takes its directories when a turn starts', async () => {
    const { ctx, web, api, wiki } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const { agent } = await announced(ctx, web, 'main-moved')
    await workspace.attachSession(agent.session.id)
    // The environment's main directory is no longer the directory the Session started in.
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [api, web])
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    expect(extraRoots(ctx, agent)).toEqual([api])

    // A resource change writes nothing to the log: the running turn keeps its directories and the next turn takes the new ones.
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [api, web, wiki])
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([api])
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(recordsOf(agent)).toHaveLength(1)
  })

  it('leaves a Session with its own directory after its workspace and the environment were deleted', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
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

  it('records nothing at the join for a Session that has no Agent, that started elsewhere, or whose log already names an environment', async () => {
    const { ctx, web, api, wiki } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const resolve = vi.spyOn(ctx.fs, 'resolve')

    const ended = await announced(ctx, web, 'no-agent')
    await ended.dispose()
    await workspace.attachSession(ended.agent.session.id)
    expect(recordsOf(ended.agent)).toEqual([])
    expect(resolve).not.toHaveBeenCalled()

    const elsewhere = await announced(ctx, wiki, 'started-elsewhere')
    await workspace.attachSession(elsewhere.agent.session.id)
    expect(recordsOf(elsewhere.agent)).toEqual([])

    const recorded = await announced(ctx, web, 'already-recorded', 'recorded-earlier')
    const calls = resolve.mock.calls.length
    await workspace.attachSession(recorded.agent.session.id)
    expect(recordsOf(recorded.agent)).toEqual([{ id: 'recorded-earlier' }])
    expect(resolve).toHaveBeenCalledTimes(calls)
  })

  it('records the join that a turn overtook only once, and nothing once the Agent ended or the plugin unloads', async () => {
    const { ctx, plugin, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const original = ctx.fs.resolve.bind(ctx.fs)
    const held = (): { entered: Promise<void>; release: () => void } => {
      const entered = gate()
      const released = gate()
      vi.spyOn(ctx.fs, 'resolve').mockImplementationOnce(async (...args) => {
        entered.open()
        await released.promise
        return original(...args)
      })
      return { entered: entered.promise, release: released.open }
    }

    // A first turn records the environment while the join still inspects the main folder.
    const overtaken = await announced(ctx, web, 'overtaken-join')
    const first = held()
    const joining = workspace.attachSession(overtaken.agent.session.id)
    await first.entered
    await proposeStep(ctx, overtaken.agent, 1)
    first.release()
    await joining
    expect(recordsOf(overtaken.agent)).toHaveLength(1)

    // The Agent ends during the inspection.
    const ended = await announced(ctx, web, 'ended-join')
    const second = held()
    const late = workspace.attachSession(ended.agent.session.id)
    await second.entered
    await ended.dispose()
    second.release()
    await late
    expect(recordsOf(ended.agent)).toEqual([])

    // The unload waits for a join in flight, which then writes nothing.
    const unloaded = await announced(ctx, web, 'unloaded-join')
    const third = held()
    const last = workspace.attachSession(unloaded.agent.session.id)
    await third.entered
    const unloading = plugin.dispose()
    third.release()
    await Promise.all([unloading, last])
    expect(recordsOf(unloaded.agent)).toEqual([])
  })

  it('reports a record that cannot be written at the join; the attach succeeds and the first turn records it', async () => {
    const { ctx, web, api } = await registered()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const { agent } = await announced(ctx, web, 'unwritable-join')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const write = ctx.workingDirectory.setEnvironment.bind(ctx.workingDirectory)
    vi.spyOn(ctx.workingDirectory, 'setEnvironment').mockImplementationOnce(() => { throw new Error('log closed') }).mockImplementation(write)
    await workspace.attachSession(agent.session.id)
    expect(workspace.sessionIds).toContain(agent.session.id)
    expect(recordsOf(agent)).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not record the environment of Session "unwritable-join"; it follows none until a later turn records it: Error: log closed'))
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    expect(extraRoots(ctx, agent)).toEqual([api])
  })

  it('makes the unload wait for the first step that is reading the main folder, and reports and records nothing after it', async () => {
    // The Session joins before the plugin is mounted, so its first step is what reads the main folder.
    const { ctx, plugin, agent } = await accountedBeforeMount('unloaded-first-step', dirs => [dirs.web, dirs.api])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const entered = gate()
    const released = gate()
    vi.spyOn(ctx.fs, 'resolve').mockImplementation(async (_path, options) => {
      entered.open()
      await released.promise
      throw options?.signal?.reason ?? new Error('read failed')
    })
    const step = proposeStep(ctx, agent, 1)
    await entered.promise
    let unloaded = false
    const unloading = plugin.dispose().then(() => { unloaded = true })
    await new Promise(resolve => setImmediate(resolve))
    // The read the step started is still inspecting the main folder.
    expect(unloaded).toBe(false)
    released.open()
    await unloading
    await step
    // The unload cancelled the read, so nothing is reported as unreadable and nothing is recorded or granted.
    expect(warn).not.toHaveBeenCalled()
    expect(recordsOf(agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('skips the record and the registration of a step whose turn is already cancelled', async () => {
    const { ctx, agent } = await accountedBeforeMount('cancelled-turn', dirs => [dirs.web, dirs.api])
    const controller = new AbortController()
    controller.abort(new Error('turn cancelled'))
    await proposeStep(ctx, agent, 1, controller.signal)
    expect(recordsOf(agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('adopts the environment at the first turn for a Session whose join this plugin did not observe, once', async () => {
    const { ctx, agent, workspace, api } = await accountedBeforeMount('adopting', dirs => [dirs.web, dirs.api])

    // Only the first step of a turn records an environment.
    await proposeStep(ctx, agent, 2)
    expect(recordsOf(agent)).toEqual([])
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    // The same step already grants and lists the directories of what it recorded.
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toHaveLength(1)
  })

  it('records an environment of one resource and inspects nothing for it afterwards', async () => {
    const { ctx, web } = await registered()
    const { agent } = await announced(ctx, web, 'single-folder')
    const workspace = await ctx.workspaceRegistry.create(web)
    await workspace.attachSession(agent.session.id)
    expect(recordsOf(agent)).toEqual([{ id: workspace.defaultEnvironmentId }])
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toHaveLength(1)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('leaves a Session alone that started elsewhere or belongs to no workspace', async () => {
    const { ctx, web, api } = await registered()
    const elsewhere = await announced(ctx, api, 'elsewhere')
    const unowned = await announced(ctx, web, 'unowned')
    const workspace = await ctx.workspaceRegistry.create(web)
    await workspace.attachSession(elsewhere.agent.session.id)
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, unowned.agent, 1)
    expect(resolve).not.toHaveBeenCalled()
    await proposeStep(ctx, elsewhere.agent, 1)
    expect(recordsOf(elsewhere.agent)).toEqual([])
    expect(recordsOf(unowned.agent)).toEqual([])
  })

  it('follows the environment its log names although no workspace accounts the Session', async () => {
    const { ctx, web, api, wiki } = await registered()
    const { defaultEnvironmentId } = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(defaultEnvironmentId, [web, api, wiki])
    const { agent } = await announced(ctx, web, 'unaccounted', defaultEnvironmentId)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    await ctx.workspaceRegistry.environments.setResources(defaultEnvironmentId, [web, wiki])
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([{ id: defaultEnvironmentId }])
    expect(extraRoots(ctx, agent)).toEqual([wiki])
  })

  it('records nothing for a join announced where no workspace registry is mounted', async () => {
    const base = await scratch('web')
    const ctx = await compose(base)
    await ctx.plugin(sessionEnvironment)
    const { agent } = await announced(ctx, join(base, 'web'), 'no-registry-join')
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await ctx.parallel('workspace/session-attached', { workspaceId: brandString<WorkspaceId>('elsewhere'), sessionId: agent.session.id })
    await proposeStep(ctx, agent, 1)
    expect(recordsOf(agent)).toEqual([])
    expect(resolve).not.toHaveBeenCalled()
  })
})
