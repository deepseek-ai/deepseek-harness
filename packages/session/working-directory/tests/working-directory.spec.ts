import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory, { type Config as WorkingDirectoryConfig } from '@deepseek-ai/dsh-working-directory'
import { createLiveSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'

async function fixture(config?: (root: string) => WorkingDirectoryConfig) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-working-directory-')))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { includeRuntimeContext: false } })
    await ctx.plugin(LocalFileSystem, { cwd: root })
    const directoryFiber = ctx.plugin(WorkingDirectory, config?.(root) ?? {})
    await directoryFiber
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(brandString<SessionId>('directory-owner'), {}, { cwd: root })
    return {
      ctx, root, agent, harness, directoryFiber,
      async [Symbol.asyncDispose]() {
        await ctx.fiber.dispose()
        await rm(root, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

describe('Session working directories', () => {
  it('keeps origin metadata and other Sessions independent while logging the changed directory', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const sibling = await f.harness.create(brandString<SessionId>('sibling'), {}, { cwd: f.root })
    await expect(f.ctx.workingDirectory.set(f.agent, 'child')).resolves.toBe(child)
    expect(f.ctx.workingDirectory.get(f.agent.session)).toBe(child)
    expect(f.ctx.workingDirectory.get(sibling.session)).toBe(f.root)
    expect(f.agent.session.header.cwd).toBe(f.root)
    expect(f.agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({
      type: 'workspace-root/change', data: { cwd: child },
    }))
    const messages = f.harness.claim(f.agent, 'next-step', 1)
    expect(messages).toEqual([expect.objectContaining({
      role: 'user',
      content: [{ type: 'text', text: `The working directory changed from ${JSON.stringify(f.root)} to ${JSON.stringify(child)}.` }],
    })])
  })

  it('restores directory state from the log', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    await f.ctx.workingDirectory.set(f.agent, child)
    const restored = await createLiveSession(f.ctx, {
      id: brandString<SessionId>('restored'),
      meta: { cwd: f.root }, seed: f.agent.session.snapshotEvents(),
    })
    expect(f.ctx.workingDirectory.get(restored)).toBe(child)
  })

  it('reads the execution host of the last change, which a Host move returns to the local host', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const { session } = f.agent
    expect(f.ctx.workingDirectory.host(session)).toBeUndefined()
    session.append('workspace-root/change', { cwd: f.root, host: { id: 'build', cwd: '/srv/app' } })
    const selected = f.ctx.workingDirectory.host(session)
    expect(selected).toEqual({ id: 'build', cwd: '/srv/app' })
    session.append('workspace-root/change', { cwd: f.root, host: { id: 'build', cwd: '/srv/app' } })
    expect(f.ctx.workingDirectory.host(session)).toBe(selected)
    session.append('workspace-root/change', { cwd: f.root, host: { id: 'build', cwd: '/srv/other' } })
    expect(f.ctx.workingDirectory.host(session)).toEqual({ id: 'build', cwd: '/srv/other' })
    // An open Session's client view carries the selection; a Session list row's summary does not.
    expect(f.ctx.sessionProjections.getProjections(session).values.workingDirectoryHost).toEqual({ id: 'build', cwd: '/srv/other' })
    expect(f.ctx.sessionProjections.summaryKeys()).not.toContain('workingDirectoryHost')
    const restored = await createLiveSession(f.ctx, {
      id: brandString<SessionId>('restored-selection'), meta: { cwd: f.root }, seed: session.snapshotEvents(),
    })
    expect(f.ctx.workingDirectory.host(restored)).toEqual({ id: 'build', cwd: '/srv/other' })
    await f.ctx.workingDirectory.set(f.agent, child)
    expect(f.ctx.workingDirectory.host(session)).toBeUndefined()
    expect(f.ctx.sessionProjections.getProjections(session).values.workingDirectoryHost).toBeNull()
  })

  it('records a directory move and an execution host in one change, and a selection alone when the directory stays', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const { session } = f.agent
    const changes = () => session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])
    await f.ctx.workingDirectory.set(f.agent, child, undefined, { id: 'build', cwd: '/srv/app' })
    expect(changes()).toEqual([{ cwd: child, host: { id: 'build', cwd: '/srv/app' } }])
    // The Session's tool calls use the host's directory from now on, so the local move queues no notice.
    expect(f.harness.claim(f.agent, 'next-step', 0)).toEqual([])
    // A host and directory the Session already has record nothing.
    await f.ctx.workingDirectory.set(f.agent, child, undefined, { id: 'build', cwd: '/srv/app' })
    expect(changes()).toHaveLength(1)
    // Another directory on the same host records the selection alone, without a directory notice.
    await f.ctx.workingDirectory.set(f.agent, child, undefined, { id: 'build', cwd: '/srv/other' })
    expect(changes()).toEqual([
      { cwd: child, host: { id: 'build', cwd: '/srv/app' } },
      { cwd: child, host: { id: 'build', cwd: '/srv/other' } },
    ])
    // The same directory on another host is a change too.
    await f.ctx.workingDirectory.set(f.agent, child, undefined, { id: 'ci', cwd: '/srv/other' })
    expect(changes().at(-1)).toEqual({ cwd: child, host: { id: 'ci', cwd: '/srv/other' } })
    expect(f.harness.claim(f.agent, 'next-step', 2)).toEqual([])
    await f.ctx.workingDirectory.set(f.agent, child, undefined, null)
    expect(f.ctx.workingDirectory.host(session)).toBeUndefined()
    // The local host alone records the selection that a directory move would also record.
    expect(changes().at(-1)).toEqual({ cwd: child })
    await f.ctx.workingDirectory.set(f.agent, child, undefined, null)
    expect(changes()).toHaveLength(4)
  })

  it('keeps the local directory of a change that selects an execution host', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    await f.ctx.workingDirectory.set(f.agent, child)
    f.agent.session.append('workspace-root/change', { cwd: child, host: { id: 'build', cwd: '/srv/app' } })
    expect(f.ctx.workingDirectory.get(f.agent.session)).toBe(child)
    await expect(f.ctx.workingDirectory.ensure(f.agent)).resolves.toBe(child)
    const restored = await createLiveSession(f.ctx, {
      id: brandString<SessionId>('restored-host'), meta: { cwd: f.root }, seed: f.agent.session.snapshotEvents(),
    })
    expect(f.ctx.workingDirectory.get(restored)).toBe(child)
  })

  it('selects an execution host without moving, re-selects in another directory, and selects the local host again', async () => {
    await using f = await fixture()
    const { session } = f.agent
    const changes = () => session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])
    // The local host is selected before any change, so selecting it records nothing.
    await f.ctx.workingDirectory.setHost(f.agent, null)
    expect(changes()).toEqual([])
    await expect(f.ctx.workingDirectory.setHost(f.agent, { id: 'build', cwd: '/srv/app' })).resolves.toBeUndefined()
    expect(changes()).toEqual([{ cwd: f.root, host: { id: 'build', cwd: '/srv/app' } }])
    expect(f.ctx.workingDirectory.get(session)).toBe(f.root)
    expect(f.ctx.workingDirectory.host(session)).toEqual({ id: 'build', cwd: '/srv/app' })
    // A selection queues no notice; only a directory move does.
    expect(f.harness.claim(f.agent, 'next-step', 1)).toEqual([])
    await f.ctx.workingDirectory.setHost(f.agent, { id: 'build', cwd: '/srv/other' })
    expect(changes().at(-1)).toEqual({ cwd: f.root, host: { id: 'build', cwd: '/srv/other' } })
    // The recorded selection is unchanged, so nothing is recorded.
    await f.ctx.workingDirectory.setHost(f.agent, { id: 'build', cwd: '/srv/other' })
    expect(changes()).toHaveLength(2)
    await f.ctx.workingDirectory.setHost(f.agent, null)
    expect(changes().at(-1)).toEqual({ cwd: f.root })
    expect(f.ctx.workingDirectory.host(session)).toBeUndefined()
    expect(f.harness.claim(f.agent, 'next-step', 1)).toEqual([])
  })

  it('selects an execution host while the Session\'s directory is missing, and records the directory as the log holds it', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    await f.ctx.workingDirectory.set(f.agent, child)
    await rm(child, { recursive: true })
    const build = { id: 'build', cwd: '/srv/app' }
    // A selection reads no file, so it neither fails on the missing directory nor restores another one.
    await f.ctx.workingDirectory.setHost(f.agent, build)
    expect(f.agent.session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : []))
      .toEqual([{ cwd: child }, { cwd: child, host: build }])
    expect(f.ctx.workingDirectory.get(f.agent.session)).toBe(child)
  })

  it('orders a selection with a concurrent directory move by call order', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const changes = () => f.agent.session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])
    await expect(Promise.all([
      f.ctx.workingDirectory.set(f.agent, child),
      f.ctx.workingDirectory.setHost(f.agent, { id: 'build', cwd: '/srv/app' }),
    ])).resolves.toEqual([child, undefined])
    expect(changes()).toEqual([
      { cwd: child },
      { cwd: child, host: { id: 'build', cwd: '/srv/app' } },
    ])
  })

  it('passes a selection through the access request with the machine it selects and no path', async () => {
    await using f = await fixture()
    const build = { id: 'build', cwd: '/srv/app' }
    const requests: unknown[] = []
    f.ctx.on('working-directory/access', (request, next) => {
      requests.push({ path: request.path, host: request.host })
      return next()
    })
    await f.ctx.workingDirectory.setHost(f.agent, build)
    await f.ctx.workingDirectory.setHost(f.agent, null)
    expect(requests).toEqual([{ path: null, host: build }, { path: null, host: null }])
  })

  it('records nothing when an access listener rejects a selection, or when the selection is cancelled', async () => {
    await using f = await fixture()
    const build = { id: 'build', cwd: '/srv/app' }
    const refusal = new Error('no execution host here')
    const dispose = f.ctx.on('working-directory/access', (request, next) => {
      if (request.host === undefined) return next()
      throw refusal
    })
    await expect(f.ctx.workingDirectory.setHost(f.agent, build)).rejects.toBe(refusal)
    await expect(f.ctx.workingDirectory.set(f.agent, f.root, undefined, build)).rejects.toBe(refusal)
    dispose()
    const cancelled = AbortSignal.abort(new Error('cancelled selection'))
    await expect(f.ctx.workingDirectory.setHost(f.agent, build, cancelled)).rejects.toThrow('cancelled selection')
    expect(f.ctx.workingDirectory.host(f.agent.session)).toBeUndefined()
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'workspace-root/change')).toEqual([])
  })

  it('exposes the current directory in wire observations after replay without an Agent', async () => {
    await using f = await fixture()
    const directory = join(f.root, 'moved')
    await mkdir(directory)
    const withoutOrigin = await createLiveSession(f.ctx, { id: brandString<SessionId>('wire-without-origin') })
    expect(f.ctx.sessionProjections.getProjections(withoutOrigin).values.workingDirectory).toBeNull()
    expect(f.ctx.sessionProjections.getProjections(f.agent.session).values.workingDirectory).toBe(f.root)
    await f.ctx.workingDirectory.set(f.agent, directory)
    const restored = await createLiveSession(f.ctx, {
      id: brandString<SessionId>('wire-restored'),
      meta: { cwd: f.root }, seed: f.agent.session.snapshotEvents(),
    })
    expect(f.ctx.agents.get(restored.id)).toBeUndefined()
    expect(f.ctx.sessionProjections.getProjections(restored).values.workingDirectory).toBe(directory)
    expect(restored.header.cwd).toBe(f.root)
  })

  it('serializes concurrent relative changes and recovers after a rejected change', async () => {
    await using f = await fixture()
    await mkdir(join(f.root, 'a', 'b'), { recursive: true })
    await expect(Promise.all([
      f.ctx.workingDirectory.set(f.agent, 'a'),
      f.ctx.workingDirectory.set(f.agent, 'b'),
    ])).resolves.toEqual([join(f.root, 'a'), join(f.root, 'a', 'b')])
    await expect(f.ctx.workingDirectory.set(f.agent, 'missing')).rejects.toThrow('directory does not exist')
    await expect(f.ctx.workingDirectory.set(f.agent, '..')).resolves.toBe(join(f.root, 'a'))
  })

  it('returns to the original project when the selected directory disappears and injects the recovery', async () => {
    await using f = await fixture()
    const child = join(f.root, 'temporary')
    await mkdir(child)
    await f.ctx.workingDirectory.set(f.agent, child)
    f.harness.claim(f.agent, 'next-step', 1)
    await rm(child, { recursive: true })
    await expect(f.ctx.workingDirectory.ensure(f.agent)).resolves.toBe(f.root)
    expect(f.harness.claim(f.agent, 'next-step', 1)).toEqual([expect.objectContaining({
      content: [{ type: 'text', text: `The working directory ${JSON.stringify(child)} is unavailable. The working directory is now ${JSON.stringify(f.root)}.` }],
    })])
  })

  it('reports a missing original project and permits an explicit directory change to recover', async () => {
    await using f = await fixture()
    const origin = join(f.root, 'original')
    await mkdir(origin)
    const agent = await f.harness.create(brandString<SessionId>('removed-origin'), {}, { cwd: origin })
    await rm(origin, { recursive: true })
    await expect(f.ctx.workingDirectory.ensure(agent)).rejects.toThrow('directory does not exist')
    await expect(f.ctx.workingDirectory.ensure(agent)).rejects.toMatchObject({
      name: 'WorkingDirectoryError',
      code: 'WORKING_DIRECTORY_UNAVAILABLE',
      message: expect.stringContaining('is also unavailable') as string,
    })
    await expect(f.ctx.workingDirectory.set(agent, f.root)).resolves.toBe(f.root)
  })

  it('rejects files, empty paths, and cancelled changes without changing state', async () => {
    await using f = await fixture()
    await writeFile(join(f.root, 'file'), '')
    await expect(f.ctx.workingDirectory.set(f.agent, 'file')).rejects.toThrow('directory does not exist')
    await expect(f.ctx.workingDirectory.set(f.agent, 'file')).rejects.toMatchObject({ name: 'WorkingDirectoryError', code: 'WORKING_DIRECTORY_NOT_FOUND' })
    await expect(f.ctx.workingDirectory.set(f.agent, '')).rejects.toThrow('path must not be empty')
    await expect(f.ctx.workingDirectory.set(f.agent, '')).rejects.toMatchObject({ name: 'WorkingDirectoryError', code: 'WORKING_DIRECTORY_INVALID' })
    const controller = new AbortController()
    controller.abort(new Error('cancelled directory change'))
    await expect(f.ctx.workingDirectory.set(f.agent, f.root, controller.signal)).rejects.toThrow('cancelled directory change')
    expect(f.ctx.workingDirectory.get(f.agent.session)).toBe(f.root)
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'workspace-root/change')).toEqual([])
  })

  it('carries the host an access would select in the access request', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const requests: ({ readonly host?: { readonly id: string; readonly cwd: string } | null })[] = []
    f.ctx.on('working-directory/access', (request, next) => {
      requests.push({ ...request })
      return next()
    })
    const selected = { id: 'build', cwd: '/srv/app' }
    await f.ctx.workingDirectory.set(f.agent, child, undefined, selected)
    // A request for the current directory names no host, and neither does the validation before a request.
    await f.ctx.workingDirectory.set(f.agent, child)
    await f.ctx.workingDirectory.ensure(f.agent)
    await f.ctx.workingDirectory.set(f.agent, child, undefined, null)
    expect(requests.map(request => request.host)).toEqual([selected, undefined, undefined, null])
  })

  it('keeps the selected execution host when it restores a directory that disappeared, without a notice', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const { session } = f.agent
    const selected = { id: 'build', cwd: '/srv/app' }
    await f.ctx.workingDirectory.set(f.agent, f.root, undefined, selected)
    // The Session works in the child directory, which its log records with the host its calls run on.
    session.append('workspace-root/change', { cwd: child, host: selected })
    await rm(child, { recursive: true })
    expect(f.ctx.workingDirectory.host(session)).toEqual(selected)
    await expect(f.ctx.workingDirectory.ensure(f.agent)).resolves.toBe(f.root)
    // One change restores the directory and keeps the host. Its tool calls use the host's own directory, so the
    // restore reports no local directory and queues no notice.
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)).toEqual([
      { cwd: f.root, host: selected },
      { cwd: child, host: selected },
      { cwd: f.root, host: selected },
    ])
    expect(f.ctx.workingDirectory.host(session)).toEqual(selected)
    expect(f.harness.claim(f.agent, 'next-step', 0)).toEqual([])
  })

  it('moves the local directory of a Session on an execution host without a notice, and reports a local move', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    const other = join(f.root, 'other')
    await mkdir(child)
    await mkdir(other)
    const { session } = f.agent
    const selected = { id: 'build', cwd: '/srv/app' }
    // Selecting an execution host moves nothing, so its own change queues no notice either.
    await f.ctx.workingDirectory.set(f.agent, f.root, undefined, selected)
    await f.ctx.workingDirectory.set(f.agent, other, undefined, selected)
    expect(f.ctx.workingDirectory.get(session)).toBe(other)
    expect(f.harness.claim(f.agent, 'next-step', 0)).toEqual([])
    // A move that selects the local machine reports the directory its tool calls use from then on.
    await f.ctx.workingDirectory.set(f.agent, child, undefined, null)
    expect(f.harness.claim(f.agent, 'next-step', 1)).toEqual([expect.objectContaining({
      content: [{ type: 'text', text: `The working directory changed from ${JSON.stringify(other)} to ${JSON.stringify(child)}.` }],
    })])
  })

  it('keeps the recorded spelling in a commit that moves no directory', async () => {
    await using f = await fixture()
    // The log records the directory with a trailing separator, as a Session header or a Host operation may spell it.
    const session = await createLiveSession(f.ctx, {
      id: brandString<SessionId>('spelled-commit'), seed: [], meta: { cwd: `${f.root}${sep}` },
    })
    const spelled = { ...f.agent, session, id: session.id }
    // A selection-only commit keeps the recorded spelling, which another reader may compare as a string.
    const selected = { id: 'build', cwd: '/srv/app' }
    await f.ctx.workingDirectory.set(spelled, f.root, undefined, selected)
    // A selection back to this machine records the directory alone, with the same spelling.
    await f.ctx.workingDirectory.set(spelled, f.root, undefined, null)
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data))
      .toEqual([{ cwd: `${f.root}${sep}`, host: selected }, { cwd: `${f.root}${sep}` }])
  })

  it('records nothing when a request names the directory the Session is in under a spelling the recorded one lacks', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const alias = join(f.root, 'alias')
    await symlink(f.root, alias, 'dir')
    // The log records the directory with a trailing separator, as a Session header or a Host operation may spell it.
    const session = await createLiveSession(f.ctx, {
      id: brandString<SessionId>('spelled-record'), seed: [], meta: { cwd: `${f.root}${sep}` },
    })
    const spelled = { ...f.agent, session, id: session.id }
    expect(f.ctx.workingDirectory.get(session)).toBe(`${f.root}${sep}`)
    for (const path of ['.', f.root, alias, join('..', f.root.split(sep).at(-1) ?? '')]) {
      await f.ctx.workingDirectory.set(spelled, path)
    }
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change')).toEqual([])
    // A directory the recorded spelling does not resolve to is a move.
    await f.ctx.workingDirectory.set(spelled, child)
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change')).toHaveLength(1)
    // A recorded directory that cannot be resolved counts as another one, so the request moves the Session. A removed
    // directory still resolves through its nearest ancestor; a regular file in place of its parent does not.
    const deep = join(child, 'deep')
    await mkdir(deep)
    await f.ctx.workingDirectory.set(f.agent, deep)
    await rm(child, { recursive: true })
    await writeFile(child, '')
    await mkdir(join(f.root, 'other'))
    await f.ctx.workingDirectory.set(f.agent, join(f.root, 'other'))
    expect(f.ctx.workingDirectory.get(f.agent.session)).toBe(join(f.root, 'other'))
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'workspace-root/change').at(-1)?.data).toEqual({ cwd: join(f.root, 'other') })
  })

  it('keeps unchanged reads and changes free of transition notices', async () => {
    await using f = await fixture()
    await f.ctx.workingDirectory.ensure(f.agent)
    await f.ctx.workingDirectory.set(f.agent, f.root)
    expect(f.harness.claim(f.agent, 'next-step', 1)).toEqual([])
  })

  it('uses and records the configured launch fallback for a Session without origin metadata', async () => {
    await using f = await fixture()
    const agent = await f.harness.create(brandString<SessionId>('without-origin'))
    const fallback = f.ctx.workingDirectory.defaultDirectory
    await expect(f.ctx.workingDirectory.ensure(agent)).resolves.toBe(fallback)
    expect(agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({
      type: 'workspace-root/change', data: { cwd: fallback },
    }))
  })

  it('rejects a relative deployment default before accepting Sessions', async () => {
    await expect(fixture(() => ({ defaultDirectory: 'relative/project' }))).rejects.toThrow('defaultDirectory must be absolute')
  })

  it('recovers a Session without origin metadata to its configured default', async () => {
    await using f = await fixture(root => ({ defaultDirectory: root }))
    const agent = await f.harness.create(brandString<SessionId>('fallback-recovery'))
    const temporary = join(f.root, 'temporary')
    await mkdir(temporary)
    await f.ctx.workingDirectory.set(agent, temporary)
    f.harness.claim(agent, 'next-step', 1)
    await rm(temporary, { recursive: true })
    await expect(f.ctx.workingDirectory.ensure(agent)).resolves.toBe(f.root)
    expect(agent.session.header.cwd).toBeUndefined()
    expect(f.harness.claim(agent, 'next-step', 1)).toEqual([expect.objectContaining({
      content: [{ type: 'text', text: `The working directory ${JSON.stringify(temporary)} is unavailable. The working directory is now ${JSON.stringify(f.root)}.` }],
    })])
  })

  it('does not commit a cancelled filesystem lookup and lets the next queued change proceed', async () => {
    await using f = await fixture()
    await mkdir(join(f.root, 'first'))
    await mkdir(join(f.root, 'second'))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const stat = f.ctx.fs.stat.bind(f.ctx.fs)
    const probe = vi.spyOn(f.ctx.fs, 'stat').mockImplementationOnce(async (target) => {
      const info = await stat(target)
      entered.resolve(undefined)
      await release.promise
      return info
    })
    const controller = new AbortController()
    const cancelled = f.ctx.workingDirectory.set(f.agent, 'first', controller.signal)
    const rejection = expect(cancelled).rejects.toThrow('cancelled while checking directory')
    try {
      await entered.promise
      const queued = f.ctx.workingDirectory.set(f.agent, 'second')
      controller.abort(new Error('cancelled while checking directory'))
      release.resolve(undefined)
      await rejection
      await expect(queued).resolves.toBe(join(f.root, 'second'))
      expect(f.agent.session.snapshotEvents().filter(event => event.type === 'workspace-root/change'))
        .toEqual([expect.objectContaining({ data: { cwd: join(f.root, 'second') } })])
      expect(f.harness.claim(f.agent, 'next-step', 1)).toHaveLength(1)
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([cancelled, rejection])
      probe.mockRestore()
    }
  })

  it.each(['ensure', 'set'] as const)('aborts and drains pending %s before disposal completes', async (operation) => {
    await using f = await fixture()
    const directories = f.ctx.workingDirectory
    const entered = Promise.withResolvers<AbortSignal>()
    const aborted = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const stat = f.ctx.fs.stat.bind(f.ctx.fs)
    const probe = vi.spyOn(f.ctx.fs, 'stat').mockImplementationOnce(async (target, signal) => {
      const info = await stat(target)
      if (signal === undefined) throw new Error('directory probe requires a cancellation signal')
      signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
      entered.resolve(signal)
      await release.promise
      return info
    })
    const pending = operation === 'ensure'
      ? directories.ensure(f.agent)
      : directories.set(f.agent, f.root)
    const rejection = expect(pending).rejects.toThrow('working-directory service disposed')
    let disposal: Promise<void> | undefined
    try {
      const signal = await entered.promise
      let disposed = false
      disposal = f.directoryFiber.dispose().then(() => { disposed = true })
      await aborted.promise
      // Flush disposal's promise reactions while the provider remains parked.
      await setImmediate()
      expect(signal.aborted).toBe(true)
      expect(disposed).toBe(false)
      release.resolve(undefined)
      await rejection
      await disposal
      expect(disposed).toBe(true)
      expect(f.agent.session.snapshotEvents().filter(event => event.type === 'workspace-root/change')).toEqual([])
      expect(f.harness.claim(f.agent, 'next-step', 1)).toEqual([])
      await expect(directories.ensure(f.agent)).rejects.toThrow('working-directory service disposed')
      await expect(directories.ensure(f.agent)).rejects.toMatchObject({ name: 'WorkingDirectoryError', code: 'WORKING_DIRECTORY_UNAVAILABLE' })
      expect(probe).toHaveBeenCalledOnce()
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([pending, rejection, disposal])
      probe.mockRestore()
    }
  })

  it('refuses an Agent disposed during directory inspection without publishing a change', async () => {
    await using f = await fixture()
    await mkdir(join(f.root, 'child'))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const stat = f.ctx.fs.stat.bind(f.ctx.fs)
    const probe = vi.spyOn(f.ctx.fs, 'stat').mockImplementationOnce(async (target) => {
      const info = await stat(target)
      entered.resolve(undefined)
      await release.promise
      return info
    })
    const pending = f.ctx.workingDirectory.set(f.agent, 'child')
    const rejection = expect(pending).rejects.toThrow('inactive context')
    try {
      await entered.promise
      await f.agent.ctx.fiber.dispose()
      release.resolve(undefined)
      await rejection
      expect(f.agent.session.snapshotEvents().filter(event => event.type === 'workspace-root/change')).toEqual([])
      await expect(f.ctx.workingDirectory.ensure(f.agent)).rejects.toThrow('inactive context')
      expect(probe).toHaveBeenCalledOnce()
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([pending, rejection])
      probe.mockRestore()
    }
  })

  it('returns committed state and warns when the notice cannot be queued', async () => {
    await using f = await fixture()
    const child = join(f.root, 'child')
    await mkdir(child)
    const inject = vi.spyOn(f.agent, 'inject').mockImplementation(() => { throw new Error('inbox unavailable') })
    const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
    try {
      await expect(f.ctx.workingDirectory.set(f.agent, child)).resolves.toBe(child)
      expect(f.ctx.workingDirectory.get(f.agent.session)).toBe(child)
      expect(warn).toHaveBeenCalledWith(`working-directory: committed ${JSON.stringify(child)}, but could not queue its notice: Error: inbox unavailable`)
      const restored = await createLiveSession(f.ctx, {
        id: brandString<SessionId>('notice-failure-restored'), meta: { cwd: f.root }, seed: f.agent.session.snapshotEvents(),
      })
      expect(f.ctx.workingDirectory.get(restored)).toBe(child)
    } finally {
      inject.mockRestore()
      warn.mockRestore()
    }
  })
})
