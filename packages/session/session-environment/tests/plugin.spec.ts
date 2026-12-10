/** When a Session gains and loses the other directories its log records, and when it copies its environment. */
import { mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import * as sessionEnvironment from '../src/index.ts'
import { announced, changesOf, cleanup, compose, contextOf, ENV, extraRoots, mountRegistry, proposeStep, scratch } from './harness.ts'

afterEach(cleanup)
afterEach(() => { vi.restoreAllMocks() })

/** A promise with its resolver, for holding one filesystem read open. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

async function mounted(...names: string[]): Promise<{ ctx: Context; base: string; web: string; api: string; wiki: string }> {
  const base = await scratch('web', 'api', 'wiki', ...names)
  const ctx = await compose(base)
  await ctx.plugin(sessionEnvironment)
  return { ctx, base, web: join(base, 'web'), api: join(base, 'api'), wiki: join(base, 'wiki') }
}

/** The sentence that lists a Session's other directories, or undefined when the context has none. */
async function otherDirectories(ctx: Context, agent: Parameters<typeof contextOf>[1]): Promise<string | undefined> {
  return /Other directories of this session: (\[.*?\])\./.exec(await contextOf(ctx, agent))?.[1]
}

describe('a Session whose log records other directories', () => {
  it('may write them, and the model context names them after the working directory; other Sessions and agentless calls gain nothing', async () => {
    const { ctx, web, api, wiki } = await mounted()
    const { agent } = await announced(ctx, web, 'follower', [api, wiki])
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
    const { ctx, web, api } = await mounted()
    const { agent } = await announced(ctx, web, 'read-only', [api])
    setSandboxMode(agent.session, 'read-only')
    const context = await contextOf(ctx, agent)
    expect(context).toContain(`Other directories of this session: ${JSON.stringify([api])}.`)
    expect(context).toContain('Current DSH file policy: read-only.')
    expect(context).not.toContain('Additional writable directories')
  })

  it('gains nothing for a directory that is missing, relative, a symlink, inside its main folder, or inside another one', async () => {
    const { ctx, base, web, api, wiki } = await mounted('web/packages/ui', 'api/src')
    await symlink(wiki, join(base, 'wiki-link'))
    const recorded = [join(base, 'missing'), 'wiki', join(base, 'wiki-link'), join(web, 'packages', 'ui'), web, join(api, 'src'), api]
    const { agent } = await announced(ctx, web, 'filtered', recorded)
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
    // The log keeps the list as recorded.
    expect(ctx.workingDirectory.environment(agent.session)?.additionalRoots).toEqual(recorded)
  })

  it('may write a recorded directory that contains its main folder', async () => {
    const { ctx, base, web, api } = await mounted()
    const { agent } = await announced(ctx, web, 'outer', [api, base])
    expect(extraRoots(ctx, agent)).toEqual([base])
  })

  it('compares with the physical main folder when its header records a symlink', async () => {
    const { ctx, base, web, api } = await mounted('web/docs')
    await symlink(web, join(base, 'web-link'))
    const { agent } = await announced(ctx, join(base, 'web-link'), 'linked-main', [join(web, 'docs'), api])
    expect(extraRoots(ctx, agent)).toEqual([api])
  })

  it('keeps a recorded directory while its main folder is gone and when its header records no directory', async () => {
    const { ctx, base, web, api } = await mounted()
    const gone = await announced(ctx, join(base, 'gone'), 'gone-main', [api])
    expect(extraRoots(ctx, gone.agent)).toEqual([api])
    const headerless = await announced(ctx, undefined, 'headerless', [web, api])
    expect(extraRoots(ctx, headerless.agent)).toEqual([web, api])
  })

  it('loses a directory that disappeared at the next step and regains it once it is back, without any event', async () => {
    const { ctx, web, api, wiki } = await mounted()
    const { agent } = await announced(ctx, web, 'vanishing', [api, wiki])
    const recorded = changesOf(agent)

    await rm(api, { recursive: true })
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    await expect(proposeStep(ctx, agent, 2)).resolves.toEqual({ kind: 'enter', messages: [] })
    expect(extraRoots(ctx, agent)).toEqual([wiki])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([wiki]))

    await mkdir(api)
    await proposeStep(ctx, agent, 3)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api, wiki]))
    expect(changesOf(agent)).toEqual(recorded)
  })

  it('names them when optional runtime context is suppressed, as the working directory is', async () => {
    const { ctx, web, api } = await mounted()
    const { agent } = await announced(ctx, web, 'suppressed', [api])
    ctx.systemPrompt.suppressRuntimeContext()
    const context = await contextOf(ctx, agent)
    expect(context).toContain(`Current working directory: ${JSON.stringify(web)}.`)
    expect(context).toContain(`Other directories of this session: ${JSON.stringify([api])}.`)
  })

  it('names a directory whose name reads like a prompt variable as it is', async () => {
    const { ctx, base, web } = await mounted('{{name}}')
    const literal = join(base, '{{name}}')
    const { agent } = await announced(ctx, web, 'literal', [literal])
    // Under read-only the file policy names no directory, so this sentence is the only one that carries the name.
    setSandboxMode(agent.session, 'read-only')
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([literal]))
  })

  it('keeps one grant per directory across steps that change nothing', async () => {
    const { ctx, web, api } = await mounted()
    const grant = vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot')
    const { agent } = await announced(ctx, web, 'steady', [api])
    await proposeStep(ctx, agent, 1)
    await proposeStep(ctx, agent, 2)
    expect(grant).toHaveBeenCalledTimes(1)
  })

  it('reads no directory for a Session that records none', async () => {
    const { ctx, web } = await mounted()
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    const { agent } = await announced(ctx, web, 'plain')
    await proposeStep(ctx, agent, 1)
    await proposeStep(ctx, agent, 2)
    expect(resolve).not.toHaveBeenCalled()
  })
})

describe('a change of the recorded directories', () => {
  it('ends the grant of a directory that left the record in the step that commits it, and grants one that joined', async () => {
    const { ctx, web, api, wiki } = await mounted()
    const { agent } = await announced(ctx, web, 'changing', [api, wiki])
    const seen: Array<readonly string[] | undefined> = []
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'workspace-root/change') seen.push(extraRoots(ctx, agent))
    })

    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [wiki] })
    // Another observer of the same event already resolves a policy without the removed directory.
    expect(seen).toEqual([[wiki]])
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [wiki, api] })
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([wiki, api])

    // An environment that lists no other directory leaves the Session with none.
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [] })
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
  })

  it.each([
    ['a writer that does not know the member wrote', {}],
    // That release stored the selected execution host under the member that now holds the saved environment.
    ['release 0.2.3-alpha.4 wrote with an execution host selection', { environment: { id: 'ssh-build-box', cwd: '/srv/app' } }],
  ])('ends the grants at an event that %s, which records no saved environment', async (_writer, members) => {
    const { ctx, web, api } = await mounted()
    const { agent } = await announced(ctx, web, 'no-environment-event', [api])
    expect(extraRoots(ctx, agent)).toEqual([api])
    agent.session.append('workspace-root/change', { cwd: web, ...members })
    expect(extraRoots(ctx, agent)).toBeUndefined()
    // No later step restores a directory that the log no longer records.
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
  })

  it('reads no directory at the event; the step before the next model request grants one that joined', async () => {
    const { ctx, web, api } = await mounted()
    const { agent } = await announced(ctx, web, 'joined', [])
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [api] })
    await ctx.workingDirectory.set(agent, web)
    expect(resolve.mock.calls.map(([path]) => path)).not.toContain(api)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
  })

  it('keeps the grants across a move of the Session, whose event repeats the record', async () => {
    const { ctx, web, api } = await mounted('web/worktree')
    const { agent } = await announced(ctx, web, 'moving', [api])
    await ctx.workingDirectory.set(agent, join(web, 'worktree'))
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
  })

  it('ignores the events of a Session that has no Agent', async () => {
    const { ctx, web, api } = await mounted()
    const { agent, dispose } = await announced(ctx, web, 'ended', [api])
    await dispose()
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [] })
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('grants nothing from a record that was replaced while its read was inspecting directories; a later read decides', async () => {
    const { ctx, web, api, wiki } = await mounted()
    const { agent } = await announced(ctx, web, 'overtaken', [])
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [api] })
    const entered = gate()
    const released = gate()
    const original = ctx.fs.resolve.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'resolve').mockImplementationOnce(async (...args) => {
      entered.open()
      await released.promise
      return original(...args)
    })
    const inspecting = proposeStep(ctx, agent, 2)
    await entered.promise
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [wiki] })
    released.open()
    await inspecting
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 3)
    expect(extraRoots(ctx, agent)).toEqual([wiki])
  })
})

describe('the lifetime of the registrations', () => {
  it('ends them when the Agent is disposed and registers again for a later Agent, since nothing is stored', async () => {
    const { ctx, web, api } = await mounted()
    const first = await announced(ctx, web, 'resumed', [api])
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
    const { ctx, web, api } = await mounted()
    const first = await announced(ctx, web, 'replaced', [api])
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
    const { agent } = await announced(ctx, join(base, 'web'), 'earlier', [join(base, 'api')])
    await ctx.plugin(sessionEnvironment)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([join(base, 'api')])
  })

  it('registers nothing for reads that were queued when the Agent was disposed', async () => {
    const base = await scratch('web', 'api', 'wiki')
    const ctx = await compose(base)
    const plugin = await ctx.plugin(sessionEnvironment)
    const { agent, dispose } = await announced(ctx, join(base, 'web'), 'disposed-early', [])
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [join(base, 'api'), join(base, 'wiki')] })
    const grant = vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot')
    const entered = gate()
    const released = gate()
    const original = ctx.fs.resolve.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'resolve').mockImplementationOnce(async (...args) => {
      entered.open()
      await released.promise
      return original(...args)
    })
    const inspecting = proposeStep(ctx, agent, 2)
    await entered.promise
    const queued = proposeStep(ctx, agent, 3)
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
    const plugin = await ctx.plugin(sessionEnvironment)
    const { agent } = await announced(ctx, join(base, 'web'), 'unloaded', [join(base, 'api')])
    expect(extraRoots(ctx, agent)).toEqual([join(base, 'api')])
    await plugin.dispose()
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
  })

  it('registers nothing for a read that the plugin\'s unload or the caller cancelled', async () => {
    const base = await scratch('web', 'api')
    const ctx = await compose(base)
    const plugin = await ctx.plugin(sessionEnvironment)
    const { agent } = await announced(ctx, join(base, 'web'), 'cancelled', [])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const entered = gate()
    const released = gate()
    vi.spyOn(ctx.fs, 'resolve').mockImplementation(async (_path, options) => {
      entered.open()
      await released.promise
      throw options?.signal?.reason ?? new Error('read failed')
    })
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [join(base, 'api')] })
    const inspecting = proposeStep(ctx, agent, 2)
    await entered.promise
    const unloaded = plugin.dispose()
    released.open()
    await unloaded
    expect(extraRoots(ctx, agent)).toBeUndefined()
    // A cancelled read reports no directory as unreadable.
    expect(warn).not.toHaveBeenCalled()
    await inspecting
  })

  it('skips the copy and the registration of a step whose turn is already cancelled', async () => {
    const { ctx, web, api, wiki } = await mounted()
    await mountRegistry(ctx)
    // The Session starts outside the environment's main directory, so its join records nothing.
    const { agent } = await announced(ctx, wiki, 'cancelled-turn')
    const workspace = await ctx.workspaceRegistry.create(web)
    await workspace.attachSession(agent.session.id)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [wiki, web, api])
    const controller = new AbortController()
    controller.abort(new Error('turn cancelled'))
    await proposeStep(ctx, agent, 1, controller.signal)
    expect(changesOf(agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('logs, grants nothing, and names nothing when a grant is refused, as during its own unload', async () => {
    const { ctx, web, api, wiki } = await mounted()
    const debug = vi.spyOn(ctx.logger, 'debug').mockImplementation(() => {})
    const original = ctx.sandboxPolicy.registerWritableRoot.bind(ctx.sandboxPolicy)
    vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot').mockImplementation((session, directory) => {
      if (directory === wiki) throw new Error('inactive context')
      return original(session, directory)
    })
    const { agent } = await announced(ctx, web, 'refused', [api, wiki])
    // The directory granted before the refusal is released with it, and the model is told of none.
    expect(extraRoots(ctx, agent)).toBeUndefined()
    expect(await otherDirectories(ctx, agent)).toBeUndefined()
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('could not register the directories of Session "refused"'))
  })

  it('keeps the registrations and reports a read that fails', async () => {
    const { ctx, web, api, wiki } = await mounted()
    const { agent } = await announced(ctx, web, 'failed-read', [api])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const register = ctx.sandboxPolicy.registerWritableRoot.bind(ctx.sandboxPolicy)
    vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot').mockImplementationOnce(() => { throw new Error('policy unavailable') })
      .mockImplementation(register)
    ctx.workingDirectory.setEnvironment(agent.session, { id: ENV, additionalRoots: [api, wiki] })
    // The refused grant releases the others with it; the next step registers the whole list.
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await proposeStep(ctx, agent, 3)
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
    const { ctx, web, api, wiki } = await mounted()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const original = ctx.fs.resolve.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'resolve').mockImplementation(async (path, options) => {
      if (path === api) throw new Error('EACCES: permission denied')
      return original(path, options)
    })
    const { agent } = await announced(ctx, web, 'unreadable', [api, wiki])
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([wiki])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`could not inspect ${JSON.stringify(api)} for Session "unreadable"; it is treated as missing: Error: EACCES`))
  })
})

describe('following a saved environment at the start of a turn', () => {
  async function followed(...names: string[]) {
    const fixture = await mounted(...names)
    await mountRegistry(fixture.ctx)
    return fixture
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
    await ctx.plugin(sessionEnvironment)
    return { ctx, agent, workspace, ...dirs }
  }

  it('records the environment of a live Session when it joins a workspace, before its first turn', async () => {
    const { ctx, web, api } = await followed()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const { agent } = await announced(ctx, web, 'joining')
    await workspace.attachSession(agent.session.id)
    // The attach resolves after the record is written; no turn has started.
    expect(changesOf(agent)).toEqual([{ cwd: web, environment: { id: workspace.defaultEnvironmentId, additionalRoots: [api] } }])
    // The record grants nothing by itself: the read before the first model request does.
    expect(extraRoots(ctx, agent)).toBeUndefined()
    await workspace.attachSession(agent.session.id)
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toHaveLength(1)
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
  })

  it('keeps following the environment recorded at the join after its main directory or its workspace changed before the first turn', async () => {
    const { ctx, web, api } = await followed()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const moved = await announced(ctx, web, 'main-moved')
    await workspace.attachSession(moved.agent.session.id)
    // The environment's main directory is no longer the directory the Session started in.
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [api, web])
    await proposeStep(ctx, moved.agent, 1)
    expect(changesOf(moved.agent)).toEqual([{ cwd: web, environment: { id: workspace.defaultEnvironmentId, additionalRoots: [api] } }])
    expect(extraRoots(ctx, moved.agent)).toEqual([api])

    const orphaned = await announced(ctx, web, 'workspace-deleted')
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    await workspace.attachSession(orphaned.agent.session.id)
    await ctx.workspaceRegistry.delete(workspace.id)
    await proposeStep(ctx, orphaned.agent, 1)
    expect(changesOf(orphaned.agent)).toHaveLength(1)
    expect(extraRoots(ctx, orphaned.agent)).toEqual([api])
  })

  it('records nothing at the join for a Session that has no Agent, that started elsewhere, or whose log already names an environment', async () => {
    const { ctx, web, api, wiki } = await followed()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const resolve = vi.spyOn(ctx.fs, 'resolve')

    const ended = await announced(ctx, web, 'no-agent')
    await ended.dispose()
    await workspace.attachSession(ended.agent.session.id)
    expect(changesOf(ended.agent)).toEqual([])
    expect(resolve).not.toHaveBeenCalled()

    const elsewhere = await announced(ctx, wiki, 'started-elsewhere')
    await workspace.attachSession(elsewhere.agent.session.id)
    expect(changesOf(elsewhere.agent)).toEqual([])

    const recorded = await announced(ctx, web, 'already-recorded', [wiki])
    const calls = resolve.mock.calls.length
    await workspace.attachSession(recorded.agent.session.id)
    expect(changesOf(recorded.agent)).toEqual([{ cwd: web, environment: { id: ENV, additionalRoots: [wiki] } }])
    expect(resolve).toHaveBeenCalledTimes(calls)
  })

  it('records the join that a turn overtook only once, and nothing once the Agent ended or the plugin unloads', async () => {
    const base = await scratch('web', 'api')
    const web = join(base, 'web')
    const ctx = await compose(base)
    const plugin = await ctx.plugin(sessionEnvironment)
    await mountRegistry(ctx)
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, join(base, 'api')])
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
    expect(changesOf(overtaken.agent)).toHaveLength(1)

    // The Agent ends during the inspection.
    const ended = await announced(ctx, web, 'ended-join')
    const second = held()
    const late = workspace.attachSession(ended.agent.session.id)
    await second.entered
    await ended.dispose()
    second.release()
    await late
    expect(changesOf(ended.agent)).toEqual([])

    // The unload waits for a join in flight, which then writes nothing.
    const unloaded = await announced(ctx, web, 'unloaded-join')
    const third = held()
    const last = workspace.attachSession(unloaded.agent.session.id)
    await third.entered
    const unloading = plugin.dispose()
    third.release()
    await Promise.all([unloading, last])
    expect(changesOf(unloaded.agent)).toEqual([])
  })

  it('reports a record that cannot be written at the join; the attach succeeds and the first turn records it', async () => {
    const { ctx, web, api } = await followed()
    const workspace = await ctx.workspaceRegistry.create(web)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const { agent } = await announced(ctx, web, 'unwritable-join')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const write = ctx.workingDirectory.setEnvironment.bind(ctx.workingDirectory)
    vi.spyOn(ctx.workingDirectory, 'setEnvironment').mockImplementationOnce(() => { throw new Error('log closed') }).mockImplementation(write)
    await workspace.attachSession(agent.session.id)
    expect(workspace.sessionIds).toContain(agent.session.id)
    expect(changesOf(agent)).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not record the environment of Session "unwritable-join"'))
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toEqual([{ cwd: web, environment: { id: workspace.defaultEnvironmentId, additionalRoots: [api] } }])
  })

  it('makes the unload wait for the first step that is reading the main folder, and reports and records nothing after it', async () => {
    const base = await scratch('web', 'api')
    const web = join(base, 'web')
    const ctx = await compose(base)
    await mountRegistry(ctx)
    const { agent } = await announced(ctx, web, 'unloaded-first-step')
    const workspace = await ctx.workspaceRegistry.create(web)
    // The Session joins before the plugin is mounted, so its first step is what reads the main folder.
    await workspace.attachSession(agent.session.id)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, join(base, 'api')])
    const plugin = await ctx.plugin(sessionEnvironment)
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
    expect(changesOf(agent)).toEqual([])
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('adopts the environment at the first turn for a Session whose join this plugin did not observe, once', async () => {
    const { ctx, agent, workspace, web, api } = await accountedBeforeMount('adopting', dirs => [dirs.web, dirs.api])

    // Only the first step of a turn copies the environment.
    await proposeStep(ctx, agent, 2)
    expect(changesOf(agent)).toEqual([])
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toEqual([{ cwd: web, environment: { id: workspace.defaultEnvironmentId, additionalRoots: [api] } }])
    // The same step already grants and lists what it recorded.
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([api]))
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toHaveLength(1)
  })

  it('inspects the main folder and each other directory once in the step that records the environment', async () => {
    const { ctx, web, api, wiki } = await followed()
    const { agent } = await announced(ctx, web, 'inspected-once')
    const workspace = await ctx.workspaceRegistry.create(web)
    await workspace.attachSession(agent.session.id)
    await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api, wiki])
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, agent, 1)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    expect(resolve.mock.calls.map(([path]) => path)).toEqual([web, api, wiki])
    // A later step of the turn copies nothing and inspects the three directories again, once each.
    resolve.mockClear()
    await proposeStep(ctx, agent, 2)
    expect(resolve.mock.calls.map(([path]) => path)).toEqual([web, api, wiki])
  })

  it('records an environment of one resource with no other directory', async () => {
    const { ctx, web } = await followed()
    const { agent } = await announced(ctx, web, 'single-folder')
    const workspace = await ctx.workspaceRegistry.create(web)
    await workspace.attachSession(agent.session.id)
    expect(changesOf(agent)).toEqual([{ cwd: web, environment: { id: workspace.defaultEnvironmentId, additionalRoots: [] } }])
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toHaveLength(1)
    expect(extraRoots(ctx, agent)).toBeUndefined()
  })

  it('leaves a Session alone that started elsewhere or belongs to no workspace', async () => {
    const { ctx, web, api } = await followed()
    const elsewhere = await announced(ctx, api, 'elsewhere')
    const unowned = await announced(ctx, web, 'unowned')
    const workspace = await ctx.workspaceRegistry.create(web)
    await workspace.attachSession(elsewhere.agent.session.id)
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await proposeStep(ctx, unowned.agent, 1)
    expect(resolve).not.toHaveBeenCalled()
    await proposeStep(ctx, elsewhere.agent, 1)
    expect(changesOf(elsewhere.agent)).toEqual([])
    expect(changesOf(unowned.agent)).toEqual([])
  })

  it('copies a resource change of the environment at the next turn, although no workspace accounts the Session', async () => {
    const { ctx, web, api, wiki } = await followed()
    const { defaultEnvironmentId } = await ctx.workspaceRegistry.create(web)
    const stack = await ctx.workspaceRegistry.environments.setResources(defaultEnvironmentId, [web, api, wiki])
    const { agent } = await announced(ctx, web, 'syncing', [api, wiki])
    ctx.workingDirectory.setEnvironment(agent.session, { id: stack.id, additionalRoots: [api, wiki] })
    const recorded = changesOf(agent).length

    // A new order alone, and a new main directory, change nothing for the Session.
    await ctx.workspaceRegistry.environments.setResources(stack.id, [wiki, api, web])
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toHaveLength(recorded)

    await ctx.workspaceRegistry.environments.setResources(stack.id, [web, wiki])
    // The running turn keeps what it started with.
    await proposeStep(ctx, agent, 2)
    expect(extraRoots(ctx, agent)).toEqual([api, wiki])
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent).at(-1)).toEqual({ cwd: web, environment: { id: stack.id, additionalRoots: [wiki] } })
    expect(extraRoots(ctx, agent)).toEqual([wiki])
    expect(await otherDirectories(ctx, agent)).toBe(JSON.stringify([wiki]))
  })

  it('keeps the recorded directories after the workspace and its environment were deleted', async () => {
    const { ctx, web, api } = await followed()
    const workspace = await ctx.workspaceRegistry.create(web)
    const stack = await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const { agent } = await announced(ctx, web, 'orphaned')
    ctx.workingDirectory.setEnvironment(agent.session, { id: stack.id, additionalRoots: [api] })
    await ctx.workspaceRegistry.delete(workspace.id)
    const recorded = changesOf(agent)
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toEqual(recorded)
    expect(extraRoots(ctx, agent)).toEqual([api])
  })

  it('records nothing for a join announced where no workspace registry is mounted', async () => {
    const { ctx, web } = await mounted()
    const { agent } = await announced(ctx, web, 'no-registry-join')
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    await ctx.parallel('workspace/session-attached', { workspaceId: brandString<WorkspaceId>('elsewhere'), sessionId: agent.session.id })
    expect(changesOf(agent)).toEqual([])
    expect(resolve).not.toHaveBeenCalled()
  })

  it('copies nothing where no workspace registry is mounted', async () => {
    const { ctx, web, api } = await mounted()
    const { agent } = await announced(ctx, web, 'no-registry', [api])
    const recorded = changesOf(agent)
    await proposeStep(ctx, agent, 1)
    expect(changesOf(agent)).toEqual(recorded)
    expect(extraRoots(ctx, agent)).toEqual([api])
  })

  it('starts the turn with the recorded directories when the new record cannot be written', async () => {
    const { ctx, web, api, wiki } = await followed()
    const workspace = await ctx.workspaceRegistry.create(web)
    const stack = await ctx.workspaceRegistry.environments.setResources(workspace.defaultEnvironmentId, [web, api])
    const { agent } = await announced(ctx, web, 'unwritable')
    ctx.workingDirectory.setEnvironment(agent.session, { id: stack.id, additionalRoots: [api] })
    await ctx.workspaceRegistry.environments.setResources(stack.id, [web, wiki])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    vi.spyOn(ctx.workingDirectory, 'setEnvironment').mockImplementation(() => { throw new Error('log closed') })

    await expect(proposeStep(ctx, agent, 1)).resolves.toEqual({ kind: 'enter', messages: [] })
    expect(extraRoots(ctx, agent)).toEqual([api])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not record the environment of Session "unwritable"'))
  })
})
