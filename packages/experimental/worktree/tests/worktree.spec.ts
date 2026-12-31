import { existsSync } from 'node:fs'
import { access, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { FsError } from '@deepseek-ai/dsh-fs'
import WorktreeService from '../src/index.ts'
import type { RestoreWorktreeRequest } from '../src/index.ts'
import { contents, forkedAgent, git, harness, hostedAgent, repository, testAgent } from './harness.ts'

let ctx: Context | undefined
const roots: string[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function repo(): Promise<string> {
  const root = await repository()
  roots.push(root)
  return root
}

describe('creating and entering retained worktrees', () => {
  it('pins HEAD, preserves source edits and index, enters the new branch, and ignores its new pool', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const baseCommit = await git(root, 'rev-parse', 'HEAD')
    await writeFile(join(root, 'tracked.txt'), 'staged\n')
    await git(root, 'add', 'tracked.txt')
    await writeFile(join(root, 'tracked.txt'), 'unstaged\n')
    await writeFile(join(root, 'untracked.txt'), 'local\n')
    const before = await git(root, 'status', '--porcelain')

    const result = await ctx.worktrees.create(agent, { name: 'topic' })
    expect(result).toEqual({ path: join(root, '.agents/worktrees/topic'), branch: 'topic', baseCommit, repositoryRoot: root })
    expect(ctx.workingDirectory.get(agent.session)).toBe(result.path)
    const events = agent.session.snapshotEvents()
    const created = events.findIndex(event => pluginRecordOf(event)?.type === 'plugin:worktree/created')
    expect(created).toBeGreaterThan(events.findIndex(event => event.type === 'workspace-root/change'))
    expect(pluginRecordOf(events[created]!)?.data).toEqual(result)
    expect(await git(result.path, 'symbolic-ref', '--short', 'HEAD')).toBe('topic')
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('initial\n')
    expect(await git(root, 'show', ':tracked.txt')).toBe('staged')
    expect(await contents(join(root, 'tracked.txt'))).toBe('unstaged\n')
    expect(await git(root, 'status', '--porcelain')).toBe(before)
    expect(await contents(join(root, '.agents/worktrees/.gitignore'))).toBe('*\n')
    expect(await git(root, 'check-ignore', '.agents/worktrees/.gitignore')).toBe('.agents/worktrees/.gitignore')

    await expect(ctx.worktrees.exit(agent)).resolves.toEqual(result)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(await git(root, 'rev-parse', 'topic')).toBe(baseCommit)
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('initial\n')
  })

  it('exits a nested worktree to the worktree it was created in, then to the source checkout, and refuses outside one', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const outer = await ctx.worktrees.create(agent, { name: 'outer' })
    const inner = await ctx.worktrees.create(agent, { name: 'inner' })
    expect(inner.repositoryRoot).toBe(outer.path)

    await expect(ctx.worktrees.exit(agent, new AbortController().signal)).resolves.toEqual(inner)
    expect(ctx.workingDirectory.get(agent.session)).toBe(outer.path)
    await expect(ctx.worktrees.exit(agent)).resolves.toEqual(outer)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    await expect(ctx.worktrees.exit(agent)).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_NOT_ENTERED',
      message: `cannot exit a worktree: no recorded worktree contains the working directory ${JSON.stringify(root)}`,
    })
    expect(existsSync(inner.path)).toBe(true)
    expect(await git(root, 'rev-parse', '--verify', 'refs/heads/inner')).toBe(inner.baseCommit)
  })

  it('exits a worktree from one of its subdirectories', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await mkdir(join(created.path, 'src'))
    await ctx.workingDirectory.set(agent, join(created.path, 'src'))
    await expect(ctx.worktrees.exit(agent)).resolves.toEqual(created)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
  })

  it('enters an existing worktree of the pool by name, records the entry, and exits to the checkout it entered from', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const path = join(root, '.agents/worktrees/other')
    await git(root, 'worktree', 'add', '-b', 'other', path)
    await writeFile(join(path, 'local.txt'), 'kept\n')
    const before = await git(root, 'worktree', 'list', '--porcelain')

    const entered = await ctx.worktrees.enter(agent, { name: 'other' }, new AbortController().signal)
    expect(entered).toEqual({ path, branch: 'other', repositoryRoot: root })
    expect(ctx.workingDirectory.get(agent.session)).toBe(path)
    const events = agent.session.snapshotEvents()
    const record = events.findIndex(event => pluginRecordOf(event)?.type === 'plugin:worktree/entered')
    expect(record).toBeGreaterThan(events.findIndex(event => event.type === 'workspace-root/change'))
    expect(pluginRecordOf(events[record]!)?.data).toEqual(entered)
    expect(events.some(event => pluginRecordOf(event)?.type === 'plugin:worktree/created')).toBe(false)
    expect(await git(root, 'worktree', 'list', '--porcelain')).toBe(before)
    expect(await contents(join(path, 'local.txt'))).toBe('kept\n')

    await expect(ctx.worktrees.exit(agent)).resolves.toEqual(entered)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    await expect(ctx.worktrees.exit(agent)).rejects.toMatchObject({ code: 'WORKTREE_NOT_ENTERED' })
  })

  it('enters a worktree again after leaving it, reporting its creation on exit, and lets another Session enter it', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await ctx.worktrees.exit(agent)
    const entered = { path: created.path, branch: 'topic', repositoryRoot: root }
    await expect(ctx.worktrees.enter(agent, { name: 'topic' })).resolves.toEqual(entered)
    await expect(ctx.worktrees.enter(agent, { name: 'topic' })).rejects.toMatchObject({ code: 'WORKTREE_NOT_FOUND' })
    expect(ctx.workingDirectory.get(agent.session)).toBe(created.path)
    await expect(ctx.worktrees.exit(agent)).resolves.toEqual(created)

    const other = await testAgent(ctx, root, 'second-session')
    await ctx.worktrees.enter(other, { name: 'topic' })
    await ctx.worktrees.exit(other)
    await ctx.worktrees.enter(other, { name: 'topic' })
    expect(other.session.snapshotEvents().filter(event => pluginRecordOf(event)?.type === 'plugin:worktree/entered')).toHaveLength(2)
    await expect(ctx.worktrees.exit(other)).resolves.toEqual(entered)
    expect(ctx.workingDirectory.get(other.session)).toBe(root)
  })

  it('enters a detached worktree without a branch, and a nested worktree only from the checkout that holds it', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const detached = join(root, '.agents/worktrees/detached')
    await git(root, 'worktree', 'add', '--detach', detached)
    const entered = await ctx.worktrees.enter(agent, { name: 'detached' })
    expect(entered).toEqual({ path: detached, repositoryRoot: root })
    expect(entered).not.toHaveProperty('branch')
    await ctx.worktrees.exit(agent)

    const outer = await ctx.worktrees.create(agent, { name: 'outer' })
    const inner = await ctx.worktrees.create(agent, { name: 'inner' })
    await ctx.worktrees.exit(agent)
    await expect(ctx.worktrees.enter(agent, { name: 'outer' })).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_NOT_FOUND',
      message: `cannot enter worktree "outer": ${join(outer.path, '.agents/worktrees')} holds no registered worktree of that name`,
    })
    await expect(ctx.worktrees.enter(agent, { name: 'inner' })).resolves.toEqual({ path: inner.path, branch: 'inner', repositoryRoot: outer.path })
    await expect(ctx.worktrees.exit(agent)).resolves.toEqual(inner)
    expect(ctx.workingDirectory.get(agent.session)).toBe(outer.path)
  })

  it('refuses a name outside the pool, an unregistered directory, and a link that leaves the pool, without moving', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const pool = join(root, '.agents/worktrees')
    await mkdir(join(pool, 'plain'), { recursive: true })
    const outside = join(root, 'elsewhere')
    await git(root, 'worktree', 'add', '-b', 'elsewhere', outside)
    await symlink(outside, join(pool, 'redirect'), 'junction')

    for (const name of ['', '.', '..', '../elsewhere', 'plain/../redirect', '/elsewhere', 'a\\b', 'c:d']) {
      await expect(ctx.worktrees.enter(agent, { name })).rejects.toMatchObject({
        name: 'WorktreeError', code: 'WORKTREE_INVALID_ARGUMENT', message: 'worktree name must be a relative path inside the worktree pool',
      })
    }
    for (const name of ['missing', 'plain', 'redirect']) {
      await expect(ctx.worktrees.enter(agent, { name })).rejects.toMatchObject({
        name: 'WorktreeError', code: 'WORKTREE_NOT_FOUND',
        message: `cannot enter worktree ${JSON.stringify(name)}: ${pool} holds no registered worktree of that name`,
      })
    }
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(agent.session.snapshotEvents().some(event => event.type === 'workspace-root/change' || pluginRecordOf(event) !== undefined)).toBe(false)
  })

  it('refuses to create a worktree while the Session\'s tool calls run on an execution host, before running a command', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await hostedAgent(ctx, root, { id: 'build', cwd: '/srv/app' })
    // No child process runs: the refusal precedes every Git command and the directory allocation.
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const before = agent.session.snapshotEvents().length
    const refused = {
      name: 'WorktreeError',
      code: 'WORKTREE_HOST_UNSUPPORTED',
      message: 'A worktree is a directory on the local machine, and this session\'s tool calls run on host "build". '
        + 'Create or enter a worktree while its tool calls run on the local machine.',
    }
    await expect(ctx.worktrees.create(agent, { name: 'topic' })).rejects.toMatchObject(refused)
    // The refusal also precedes the validation of the request.
    await expect(ctx.worktrees.create(agent, { name: '../escape' })).rejects.toMatchObject(refused)
    expect(existsSync(join(root, '.agents/worktrees/topic'))).toBe(false)
    await expect(git(root, 'rev-parse', '--verify', 'refs/heads/topic')).rejects.toThrow('Needed a single revision')
    expect(agent.session.snapshotEvents()).toHaveLength(before)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(ctx.workingDirectory.host(agent.session)).toEqual({ id: 'build', cwd: '/srv/app' })
    expect(spawn).not.toHaveBeenCalled()
    // Once the Session's tool calls run here again, the same name allocates the checkout.
    await ctx.workingDirectory.set(agent, root, undefined, null)
    await expect(ctx.worktrees.create(agent, { name: 'topic' })).resolves.toMatchObject({ branch: 'topic' })
    expect(spawn).toHaveBeenCalled()
    spawn.mockRestore()
  })

  it('refuses to enter a worktree while the Session\'s tool calls run on an execution host', async () => {
    const root = await repo()
    ctx = await harness(root)
    await git(root, 'worktree', 'add', '-b', 'other', join(root, '.agents/worktrees/other'))
    const agent = await hostedAgent(ctx, root, { id: 'build', cwd: '/srv/app' })
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const before = agent.session.snapshotEvents().length
    const refused = { name: 'WorktreeError', code: 'WORKTREE_HOST_UNSUPPORTED' }
    await expect(ctx.worktrees.enter(agent, { name: 'other' })).rejects.toMatchObject(refused)
    // The refusal precedes the validation of the request and every Git command.
    await expect(ctx.worktrees.enter(agent, { name: '../escape' })).rejects.toMatchObject(refused)
    expect(spawn).not.toHaveBeenCalled()
    spawn.mockRestore()
    expect(agent.session.snapshotEvents()).toHaveLength(before)
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    await ctx.workingDirectory.set(agent, root, undefined, null)
    await expect(ctx.worktrees.enter(agent, { name: 'other' })).resolves.toMatchObject({ branch: 'other' })
  })

  it('rejects an entry cancelled before it starts, and every entry after service disposal, without changing the directory', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    await git(root, 'worktree', 'add', '-b', 'other', join(root, '.agents/worktrees/other'))
    await expect(ctx.worktrees.enter(agent, { name: 'other' }, AbortSignal.abort(new Error('caller left')))).rejects.toThrow('caller left')
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    const worktrees = ctx.worktrees
    await ctx.fiber.dispose()
    ctx = undefined
    await expect(worktrees.enter(agent, { name: 'other' })).rejects.toMatchObject({ name: 'WorktreeError', code: 'WORKTREE_UNAVAILABLE', message: 'worktree service disposed' })
  })

  it('rejects an exit cancelled before it starts, and every exit after service disposal, without changing the directory', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await expect(ctx.worktrees.exit(agent, AbortSignal.abort(new Error('caller left')))).rejects.toThrow('caller left')
    expect(ctx.workingDirectory.get(agent.session)).toBe(created.path)
    const worktrees = ctx.worktrees
    await ctx.fiber.dispose()
    ctx = undefined
    await expect(worktrees.exit(agent)).rejects.toMatchObject({ name: 'WorktreeError', code: 'WORKTREE_UNAVAILABLE', message: 'worktree service disposed' })
  })

  it('reports the prepare stage, then the checkout stage, before each begins', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const phases: string[] = []

    const result = await ctx.worktrees.create(agent, { name: 'staged' }, undefined, (phase) => {
      phases.push(`${phase}:${String(ctx?.workingDirectory.get(agent.session) === root)}`)
    })

    expect(phases).toEqual(['prepare:true', 'checkout:true'])
    expect(ctx.workingDirectory.get(agent.session)).toBe(result.path)
  })

  it('uses current cwd for repository discovery and accepts an annotated local tag', async () => {
    const original = await repo()
    const root = await repo()
    await mkdir(join(root, 'nested'))
    await git(root, 'tag', '-a', 'baseline', '-m', 'baseline')
    const baseCommit = await git(root, 'rev-parse', 'HEAD')
    await writeFile(join(root, 'tracked.txt'), 'later\n')
    await git(root, 'commit', '-am', 'later')
    ctx = await harness(original)
    const agent = await testAgent(ctx, original)
    await ctx.workingDirectory.set(agent, join(root, 'nested'))

    const result = await ctx.worktrees.create(agent, { name: 'topic/nested', from: 'baseline' })
    expect(result).toEqual({ path: join(root, '.agents/worktrees/topic/nested'), branch: 'topic/nested', baseCommit, repositoryRoot: root })
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('initial\n')
    expect(await git(original, 'branch', '--list', 'topic/nested')).toBe('')
  })

  it('keeps existing pool files and honors configured location and generated-name prefix', async () => {
    const root = await repo()
    await mkdir(join(root, 'checkouts'))
    await writeFile(join(root, 'checkouts/.gitignore'), 'custom\n')
    ctx = await harness(root, { directory: 'checkouts', namePrefix: 'task-' })
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent)
    expect(created.branch).toMatch(/^task-[0-9a-f]{8}$/)
    expect(created.path).toBe(join(root, 'checkouts', created.branch))
    expect(await contents(join(root, 'checkouts/.gitignore'))).toBe('custom\n')
  })

  it('names a generated worktree after the UUID in the Session id', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root, 'session-6B1F02C4-61de-44ee-813f-1191894bc2c5')
    const created = await ctx.worktrees.create(agent)
    expect(created.branch).toMatch(/^dsh-6b1f02c4-[0-9a-f]{4}$/)
    expect(created.path).toBe(join(root, '.agents/worktrees', created.branch))
  })

  it('creates from a linked checkout using its own commit and default pool', async () => {
    const root = await repo()
    const linked = join(root, 'linked')
    await git(root, 'worktree', 'add', '-b', 'linked', linked)
    await writeFile(join(linked, 'tracked.txt'), 'linked revision\n')
    await git(linked, 'commit', '-am', 'linked revision')
    const baseCommit = await git(linked, 'rev-parse', 'HEAD')
    ctx = await harness(linked)
    const agent = await testAgent(ctx, linked)

    const result = await ctx.worktrees.create(agent, { name: 'from-linked' })

    expect(result).toEqual({
      path: join(linked, '.agents/worktrees/from-linked'),
      branch: 'from-linked', baseCommit, repositoryRoot: linked,
    })
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('linked revision\n')
    expect(await contents(join(root, 'tracked.txt'))).toBe('initial\n')
    expect(await git(result.path, 'symbolic-ref', '--short', 'HEAD')).toBe('from-linked')
    expect(await git(linked, 'symbolic-ref', '--short', 'HEAD')).toBe('linked')
    expect(await git(root, 'worktree', 'list', '--porcelain')).toContain(`worktree ${result.path.split(sep).join('/')}`)
    expect(ctx.workingDirectory.get(agent.session)).toBe(result.path)
  })

  it.each(['preflight', 'allocation'] as const)('refuses a regular file at the pool path during %s without replacing it or creating a branch', async (stage) => {
    const root = await repo()
    const pool = join(root, 'checkouts')
    ctx = await harness(root, { directory: 'checkouts' })
    const agent = await testAgent(ctx, root)
    if (stage === 'preflight') {
      await writeFile(pool, 'retain this file\n')
    } else {
      // Other services inspect paths during creation too; only the service's check of the new checkout path is hooked.
      const inspect = ctx.fs.lstat.bind(ctx.fs)
      vi.spyOn(ctx.fs, 'lstat').mockImplementation(async (...args) => {
        const found = await inspect(...args)
        if (basename(args[0]) === 'blocked') await writeFile(pool, 'retain this file\n')
        return found
      })
    }

    await expect(ctx.worktrees.create(agent, { name: 'blocked' })).rejects.toThrow(stage === 'preflight'
      ? 'a parent path segment is not a directory' : 'EEXIST')

    expect(await contents(pool)).toBe('retain this file\n')
    expect(await git(root, 'branch', '--list', 'blocked')).toBe('')
    expect((await git(root, 'worktree', 'list', '--porcelain')).split('\n').filter(line => line.startsWith('worktree ')))
      .toEqual([`worktree ${root.split(sep).join('/')}`])
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
  })

  it('keeps the resolved commit when HEAD advances before checkout allocation', async () => {
    const root = await repo()
    const baseCommit = await git(root, 'rev-parse', 'HEAD')
    ctx = await harness(root)
    const original = ctx.fs.lstat.bind(ctx.fs)
    vi.spyOn(ctx.fs, 'lstat').mockImplementation(async (...args) => {
      const value = await original(...args)
      if (basename(args[0]) === 'pinned') {
        await writeFile(join(root, 'tracked.txt'), 'advanced\n')
        await git(root, 'commit', '-am', 'advance')
      }
      return value
    })
    const result = await ctx.worktrees.create(await testAgent(ctx, root), { name: 'pinned' })
    expect(result.baseCommit).toBe(baseCommit)
    expect(await git(root, 'rev-parse', 'HEAD')).not.toBe(baseCommit)
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('initial\n')
  })

  it('refuses missing partial-clone objects without fetching from the available local remote', async () => {
    const source = await repo()
    await git(source, 'config', 'uploadpack.allowFilter', 'true')
    const partial = join(source, 'partial')
    await git(source, 'clone', '--filter=blob:none', '--no-checkout', pathToFileURL(source).href, partial)
    const missing = await git(partial, 'rev-list', '--objects', '--missing=print', 'HEAD')
    expect(missing.split('\n').filter(line => line.startsWith('?'))).toHaveLength(1)
    ctx = await harness(partial)
    const agent = await testAgent(ctx, partial)

    await expect(ctx.worktrees.create(agent, { name: 'local-only' })).rejects.toMatchObject({
      code: 'WORKTREE_COMMAND_FAILED', message: expect.stringContaining('worktree command failed') as string,
    })

    expect(await git(partial, 'rev-list', '--objects', '--missing=print', 'HEAD')).toBe(missing)
    expect(ctx.workingDirectory.get(agent.session)).toBe(partial)
  })

  it('aborts pending commands and waits for their settlement before service disposal completes', async () => {
    const root = await repo()
    ctx = await harness(root)
    const service = ctx.worktrees
    const [fiber] = [...ctx[Context.components].get(WorktreeService)!.fibers]
    const entered = Promise.withResolvers<AbortSignal>()
    const aborted = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const resolveExecutable = ctx.subprocess.resolveExecutable.bind(ctx.subprocess)
    const probe = vi.spyOn(ctx.subprocess, 'resolveExecutable').mockImplementationOnce(async (command, env, signal) => {
      if (signal === undefined) throw new Error('worktree commands require cancellation')
      signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
      entered.resolve(signal)
      await release.promise
      signal.throwIfAborted()
      return resolveExecutable(command, env, signal)
    })
    const operation = service.create(await testAgent(ctx, root), { name: 'cancelled' })
    const rejection = expect(operation).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_UNAVAILABLE', message: 'worktree service disposed',
    })
    let disposal: Promise<void> | undefined
    try {
      const signal = await entered.promise
      let disposed = false
      disposal = fiber!.dispose().then(() => { disposed = true })
      expect(await Promise.race([
        aborted.promise.then(() => 'aborted'),
        disposal.then(() => 'disposed'),
      ])).toBe('aborted')
      expect(signal.aborted).toBe(true)
      expect(disposed).toBe(false)
      release.resolve(undefined)
      await rejection
      await disposal
      expect(disposed).toBe(true)
      expect(await readdir(root)).toEqual(['.git', 'tracked.txt'])
      await expect(service.create(await testAgent(ctx, root, 'after-disposal'))).rejects.toMatchObject({
        name: 'WorktreeError', code: 'WORKTREE_UNAVAILABLE', message: 'worktree service disposed',
      })
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([operation, rejection, disposal])
      probe.mockRestore()
    }
  })

  it('claims one checkout when concurrent callers choose the same new name', async () => {
    const root = await repo()
    ctx = await harness(root)
    const first = await testAgent(ctx, root, 'first')
    const second = await testAgent(ctx, root, 'second')
    const original = ctx.fs.lstat.bind(ctx.fs)
    let observed = 0
    let release!: () => void
    const bothAbsent = new Promise<void>((resolve) => { release = resolve })
    vi.spyOn(ctx.fs, 'lstat').mockImplementation(async (...args) => {
      const value = await original(...args)
      observed++
      if (observed === 2) release()
      await bothAbsent
      return value
    })
    const results = await Promise.allSettled([
      ctx.worktrees.create(first, { name: 'shared' }),
      ctx.worktrees.create(second, { name: 'shared' }),
    ])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect([ctx.workingDirectory.get(first.session), ctx.workingDirectory.get(second.session)].sort())
      .toEqual([root, join(root, '.agents/worktrees/shared')].sort())
    expect(await contents(join(root, '.agents/worktrees/shared/tracked.txt'))).toBe('initial\n')
  })

  it('leaves an existing pool without a gitignore unchanged', async () => {
    const root = await repo()
    await mkdir(join(root, '.agents/worktrees'), { recursive: true })
    ctx = await harness(root)
    await ctx.worktrees.create(await testAgent(ctx, root), { name: 'topic' })
    expect(await readdir(join(root, '.agents/worktrees'))).toEqual(['topic'])
  })

  it('refuses branch or destination reuse and invalid local revisions before changing cwd', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    await git(root, 'branch', 'existing')
    await mkdir(join(root, '.agents/worktrees/occupied'), { recursive: true })
    await expect(ctx.worktrees.create(agent, { name: 'existing' })).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_ALREADY_EXISTS', message: expect.stringContaining('branch already exists') as string,
    })
    await expect(ctx.worktrees.create(agent, { name: 'occupied' })).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_ALREADY_EXISTS', message: expect.stringContaining('path already exists') as string,
    })
    await expect(ctx.worktrees.create(agent, { name: 'missing', from: 'unavailable' })).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_COMMAND_FAILED',
    })
    await expect(ctx.worktrees.create(agent, { name: '../escape' })).rejects.toMatchObject({
      code: 'WORKTREE_INVALID_ARGUMENT', message: expect.stringContaining('relative Git branch') as string,
    })
    await expect(ctx.worktrees.create(agent, { name: 'invalid name' })).rejects.toMatchObject({
      code: 'WORKTREE_INVALID_ARGUMENT', message: 'worktree name must be a valid Git branch name',
    })
    await expect(ctx.worktrees.create(agent, { from: '' })).rejects.toMatchObject({
      code: 'WORKTREE_INVALID_ARGUMENT', message: expect.stringContaining('from must name') as string,
    })
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(await git(root, 'worktree', 'list', '--porcelain')).not.toContain('/occupied')
    expect(await readdir(join(root, '.agents/worktrees'))).toEqual(['occupied'])
  })

  it.each([
    ['an unclassified failure', new Error('directory publication failed'), { name: 'Error' }],
    ['a classified failure', new FsError('directory publication failed', 'FS_NOT_FOUND'), { name: 'FsError', code: 'FS_NOT_FOUND' }],
  ])('retains the checkout and branch if publishing the new cwd fails with %s', async (_label, failure, identity) => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    await ctx.workingDirectory.ensure(agent)
    vi.spyOn(ctx.workingDirectory, 'set').mockRejectedValueOnce(failure)
    await expect(ctx.worktrees.create(agent, { name: 'retained' })).rejects.toMatchObject({
      ...identity, message: expect.stringContaining('Any created checkout and branch are retained') as string,
    })
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(await git(root, 'branch', '--list', 'retained')).toContain('retained')
    expect(await contents(join(root, '.agents/worktrees/retained/tracked.txt'))).toBe('initial\n')
  })

  it('does not spawn Git when the sandbox refuses the standing workspace-write policy', async () => {
    const root = await repo()
    ctx = await harness(root, {}, 'workspace-write')
    const agent = await testAgent(ctx, root)
    const failure = new Error('fixture sandbox refused confinement')
    const confine = vi.spyOn(ctx.sandbox, 'confine').mockRejectedValue(failure)
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')

    await expect(ctx.worktrees.create(agent, { name: 'denied-confinement' })).rejects.toBe(failure)

    expect(confine).toHaveBeenCalledOnce()
    expect(confine.mock.calls[0]?.[1]).toMatchObject({ mode: 'workspace-write', workspaceRoot: root })
    expect(spawn).not.toHaveBeenCalled()
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(await readdir(root)).toEqual(['.git', 'tracked.txt'])
  })

  it('does not reset the dirty source when shared Git configuration points at it', async () => {
    const root = await repo()
    await git(root, 'config', 'core.worktree', root)
    await writeFile(join(root, 'tracked.txt'), 'dirty source\n')
    const config = await contents(join(root, '.git/config'))
    ctx = await harness(root)
    const result = await ctx.worktrees.create(await testAgent(ctx, root), { name: 'configured' })
    expect(await contents(join(root, 'tracked.txt'))).toBe('dirty source\n')
    expect(await contents(join(root, '.git/config'))).toBe(config)
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('initial\n')
    expect(await git(result.path, 'rev-parse', '--show-toplevel')).toBe(result.path.split(sep).join('/'))
  })

  it('rejects cancellation and invalid deployment config before allocating a checkout', async () => {
    const root = await repo()
    for (const config of [{ directory: '../escape' }, { namePrefix: '-bad' }, { gitCommand: '' }, { timeoutMs: 0 }]) {
      await expect(harness(root, config)).rejects.toThrow('worktree:')
    }
    ctx = await harness(root)
    await expect(ctx.worktrees.create(await testAgent(ctx, root), {}, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
    expect(await readdir(root)).toEqual(['.git', 'tracked.txt'])
  })

  it('refuses truncated Git metadata before allocating a checkout', async () => {
    const root = await repo()
    ctx = await harness(root, { maxOutputBytes: 1 })
    const agent = await testAgent(ctx, root)
    await expect(ctx.worktrees.create(agent, { name: 'bounded' })).rejects.toMatchObject({
      code: 'WORKTREE_OUTPUT_TOO_LARGE', message: 'worktree command output exceeds maxOutputBytes',
    })
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(await readdir(root)).toEqual(['.git', 'tracked.txt'])
  })

  it('reports an elapsed command deadline as a timeout', async () => {
    const root = await repo()
    ctx = await harness(root, { timeoutMs: 20 })
    const agent = await testAgent(ctx, root)
    vi.spyOn(ctx.subprocess, 'resolveExecutable').mockImplementation((_command, _env, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
    }))
    await expect(ctx.worktrees.create(agent, { name: 'slow' })).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_TIMEOUT', message: 'worktree command exceeded 20ms; inspect the repository before retrying',
    })
    expect(await readdir(root)).toEqual(['.git', 'tracked.txt'])
  })

  it.each([
    ['a separate AbortError', () => new DOMException('publication aborted', 'AbortError'), 'AbortError'],
    ['a distinct failure', () => new Error('publication failed during cancellation'), 'Error'],
  ])('classifies %s thrown after caller cancellation', async (_label, failure, name) => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    await ctx.workingDirectory.ensure(agent)
    const controller = new AbortController()
    vi.spyOn(ctx.workingDirectory, 'set').mockImplementationOnce(() => {
      controller.abort('caller stopped')
      return Promise.reject(failure())
    })
    await expect(ctx.worktrees.create(agent, { name: 'cancelled-publication' }, controller.signal)).rejects.toMatchObject({
      name, message: expect.stringContaining('Any created checkout and branch are retained') as string,
    })
  })

  it('retains a caller cancellation reason when allocation is cancelled before its child starts', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const controller = new AbortController()
    const resolveExecutable = ctx.subprocess.resolveExecutable.bind(ctx.subprocess)
    const probe = vi.spyOn(ctx.subprocess, 'resolveExecutable').mockImplementation(async (command, env, signal) => {
      if (command === 'node') controller.abort('caller stopped')
      return resolveExecutable(command, env, signal)
    })
    try {
      await expect(ctx.worktrees.create(agent, { name: 'cancelled-allocation' }, controller.signal)).rejects.toMatchObject({
        name: 'AbortError', message: expect.stringContaining('caller stopped') as string,
      })
      expect(ctx.workingDirectory.get(agent.session)).toBe(root)
      expect(await readdir(root)).toEqual(['.git', 'tracked.txt'])
    } finally {
      probe.mockRestore()
    }
  })
})

describe('keeping the tool calls of a Session in a worktree on this machine', () => {
  const host = { id: 'build', cwd: '/srv/app' }
  /** The directory changes and host selections a Session recorded, in log order. */
  const changes = (agent: Agent) => agent.session.snapshotEvents().flatMap(event => event.type === 'workspace-root/change' ? [event.data] : [])

  it.each(['created', 'entered'] as const)('refuses an execution host while the Session is in a worktree it %s, and selects it after the Session left', async (record) => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const path = join(root, '.agents/worktrees/topic')
    if (record === 'created') {
      await ctx.worktrees.create(agent, { name: 'topic' })
    } else {
      await git(root, 'worktree', 'add', '-b', 'topic', path)
      await ctx.worktrees.enter(agent, { name: 'topic' })
    }
    await mkdir(join(path, 'src'))
    const refusal = {
      name: 'WorktreeError', code: 'WORKTREE_HOST_UNSUPPORTED',
      message: `Tool calls of this session cannot run on host "build" while its working directory is in the worktree ${JSON.stringify(path)}, whose files are on the local machine. Leave the worktree first, then select the host.`,
    }
    const recorded = changes(agent)
    await expect(ctx.workingDirectory.setHost(agent, host)).rejects.toMatchObject(refusal)
    // A move that names the host is refused when it stays in the worktree, under an absolute or a relative path.
    await expect(ctx.workingDirectory.set(agent, path, undefined, host)).rejects.toMatchObject(refusal)
    await expect(ctx.workingDirectory.set(agent, join(path, 'src'), undefined, host)).rejects.toMatchObject(refusal)
    await expect(ctx.workingDirectory.set(agent, 'src', undefined, host)).rejects.toMatchObject(refusal)
    expect(changes(agent)).toEqual(recorded)
    expect(ctx.workingDirectory.host(agent.session)).toBeUndefined()
    // A path the filesystem cannot resolve is the working-directory service's to report.
    await expect(ctx.workingDirectory.set(agent, 'bad\0path', undefined, host)).rejects.toBeInstanceOf(FsError)
    await expect(ctx.workingDirectory.set(agent, '', undefined, host)).rejects.toMatchObject({ code: 'WORKING_DIRECTORY_INVALID' })

    // The local machine and a move that names no host are not refused, also in a subdirectory of the worktree.
    await ctx.workingDirectory.setHost(agent, null)
    await expect(ctx.workingDirectory.set(agent, 'src')).resolves.toBe(join(path, 'src'))
    await expect(ctx.workingDirectory.setHost(agent, host)).rejects.toMatchObject(refusal)
    await expect(ctx.workingDirectory.set(agent, path, undefined, null)).resolves.toBe(path)
    expect(changes(agent)).toEqual([...recorded, { cwd: join(path, 'src') }, { cwd: path }])

    await ctx.worktrees.exit(agent)
    await ctx.workingDirectory.setHost(agent, host)
    expect(ctx.workingDirectory.host(agent.session)).toEqual(host)
    expect(changes(agent).at(-1)).toEqual({ cwd: root, host })
  })

  it('moves a Session out of its worktree to a directory outside every recorded worktree with an execution host', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await expect(ctx.workingDirectory.set(agent, root, undefined, host)).resolves.toBe(root)
    expect(ctx.workingDirectory.host(agent.session)).toEqual(host)
    // The pool that holds the worktree is not a recorded worktree.
    await expect(ctx.workingDirectory.set(agent, join(root, '.agents/worktrees'), undefined, host)).resolves.toBe(join(root, '.agents/worktrees'))
    await expect(ctx.workingDirectory.set(agent, created.path, undefined, host)).rejects.toMatchObject({ code: 'WORKTREE_HOST_UNSUPPORTED' })
    // On the host, entering the worktree is refused with the same code.
    await expect(ctx.worktrees.enter(agent, { name: 'topic' })).rejects.toMatchObject({ code: 'WORKTREE_HOST_UNSUPPORTED' })
    expect(ctx.workingDirectory.get(agent.session)).toBe(join(root, '.agents/worktrees'))
  })

  it('refuses an execution host in a fork whose inherited log records the worktree it works in, and selects it after the fork left', async () => {
    const root = await repo()
    ctx = await harness(root)
    const source = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(source, { name: 'topic' })
    const fork = await forkedAgent(ctx, root, source)
    // The creation record lies in the prefix the fork inherits.
    expect(fork.session.inheritedEventCount).toBe(source.session.snapshotEvents().length)
    expect(ctx.workingDirectory.get(fork.session)).toBe(created.path)
    const inherited = changes(fork)
    await expect(ctx.workingDirectory.setHost(fork, host)).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_HOST_UNSUPPORTED',
      message: `Tool calls of this session cannot run on host "build" while its working directory is in the worktree ${JSON.stringify(created.path)}, whose files are on the local machine. Leave the worktree first, then select the host.`,
    })
    expect(changes(fork)).toEqual(inherited)
    await expect(ctx.worktrees.exit(fork)).resolves.toEqual(created)
    await ctx.workingDirectory.setHost(fork, host)
    expect(changes(fork).at(-1)).toEqual({ cwd: root, host })
    // The Session it forked stays in the worktree, where the host is refused.
    await expect(ctx.workingDirectory.setHost(source, host)).rejects.toMatchObject({ code: 'WORKTREE_HOST_UNSUPPORTED' })
  })

  it('refuses a move with an execution host whose path reaches a recorded worktree through a symbolic link or a `..` segment', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await mkdir(join(created.path, 'src'))
    await ctx.worktrees.exit(agent)
    const link = join(root, 'link')
    await symlink(created.path, link, 'junction')
    const recorded = changes(agent)
    const spellings = [
      link,
      join(link, 'src'),
      `${join(created.path, 'src')}${sep}..`,
      ['.agents', 'worktrees', 'topic', 'src', '..'].join(sep),
    ]
    for (const spelling of spellings) {
      await expect(ctx.workingDirectory.set(agent, spelling, undefined, host), spelling).rejects.toMatchObject({
        name: 'WorktreeError', code: 'WORKTREE_HOST_UNSUPPORTED',
        message: `Tool calls of this session cannot run on host "build" while its working directory is in the worktree ${JSON.stringify(created.path)}, whose files are on the local machine. Leave the worktree first, then select the host.`,
      })
    }
    expect(changes(agent)).toEqual(recorded)
    expect(ctx.workingDirectory.host(agent.session)).toBeUndefined()
  })

  it('refuses nothing once the plugin is unloaded', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await expect(ctx.workingDirectory.setHost(agent, host)).rejects.toMatchObject({ code: 'WORKTREE_HOST_UNSUPPORTED' })
    const [fiber] = [...ctx[Context.components].get(WorktreeService)!.fibers]
    await fiber!.dispose()
    await ctx.workingDirectory.setHost(agent, host)
    expect(changes(agent).at(-1)).toEqual({ cwd: created.path, host })
  })
})

describe('fetching the remote base branch first', () => {
  /** A clone of a new repository, which then gains a commit, a tag, and a branch that the clone has not fetched. */
  async function behindClone(origin = 'origin'): Promise<{ upstream: string; clone: string; fetched: string }> {
    const upstream = await repo()
    const clone = join(upstream, 'clone')
    await git(upstream, 'clone', '--origin', origin, pathToFileURL(upstream).href, clone)
    // As `repository` does: a runner's global newline conversion would otherwise rewrite the files a worktree checks out.
    await git(clone, 'config', 'core.autocrlf', 'false')
    await writeFile(join(upstream, 'tracked.txt'), 'remote\n')
    await git(upstream, 'commit', '-am', 'remote')
    await git(upstream, 'tag', 'v1')
    await git(upstream, 'branch', 'other')
    return { upstream, clone, fetched: await git(upstream, 'rev-parse', 'HEAD') }
  }

  it('fetches only the chosen branch, without tags, then pins and checks out the fetched commit without an upstream', async () => {
    const { clone, fetched } = await behindClone()
    ctx = await harness(clone)
    const agent = await testAgent(ctx, clone)
    const phases: string[] = []

    const result = await ctx.worktrees.create(agent, { name: 'fresh', from: 'refs/remotes/origin/main', fetch: true }, undefined, (phase) => {
      phases.push(phase)
    })

    expect(phases).toEqual(['fetch', 'prepare', 'checkout'])
    expect(result.baseCommit).toBe(fetched)
    expect(await git(clone, 'rev-parse', 'refs/remotes/origin/main')).toBe(fetched)
    expect(await contents(join(result.path, 'tracked.txt'))).toBe('remote\n')
    expect(await git(clone, 'tag', '--list')).toBe('')
    expect(await git(clone, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/other')).toBe('')
    expect(existsSync(join(clone, '.git', 'FETCH_HEAD'))).toBe(false)
    await expect(git(clone, 'config', '--get', 'branch.fresh.merge')).rejects.toThrow()
  })

  it('fetches from the longest configured remote name that owns the branch', async () => {
    const { upstream, clone, fetched } = await behindClone('team/fork')
    // Newer `git remote add` refuses a name nested with another remote's, but configuration written earlier or by hand
    // can hold both.
    await git(clone, 'config', 'remote.team.url', join(upstream, 'missing.git'))
    await git(clone, 'config', 'remote.team.fetch', '+refs/heads/*:refs/remotes/team/*')
    ctx = await harness(clone)
    const agent = await testAgent(ctx, clone)

    const result = await ctx.worktrees.create(agent, { name: 'forked', from: 'refs/remotes/team/fork/main', fetch: true })

    expect(result.baseCommit).toBe(fetched)
    expect(await git(clone, 'rev-parse', 'refs/remotes/team/fork/main')).toBe(fetched)
  })

  it('refuses a base that is not a remote-tracking branch of a configured remote', async () => {
    const { clone } = await behindClone()
    ctx = await harness(clone)
    const agent = await testAgent(ctx, clone)
    const phases: string[] = []
    const record = (phase: string): void => { phases.push(phase) }

    await expect(ctx.worktrees.create(agent, { name: 'local', from: 'main', fetch: true }, undefined, record))
      .rejects.toMatchObject({ code: 'WORKTREE_INVALID_ARGUMENT' })
    expect(phases).toEqual([])
    for (const from of ['refs/remotes/gone/main', 'refs/remotes/origin/']) {
      await expect(ctx.worktrees.create(agent, { name: 'stray', from, fetch: true }, undefined, record))
        .rejects.toMatchObject({ code: 'WORKTREE_INVALID_ARGUMENT', message: expect.stringContaining(from) as string })
    }
    expect(phases).toEqual(['fetch', 'fetch'])
    expect(ctx.workingDirectory.get(agent.session)).toBe(clone)
    expect(await git(clone, 'branch', '--list', 'stray')).toBe('')
  })

  it('reports a failed fetch without creating a branch, a checkout, or the pool', async () => {
    const { upstream, clone } = await behindClone()
    await git(clone, 'remote', 'set-url', 'origin', join(upstream, 'missing.git'))
    ctx = await harness(clone)
    const agent = await testAgent(ctx, clone)
    const phases: string[] = []

    await expect(ctx.worktrees.create(agent, { name: 'offline', from: 'refs/remotes/origin/main', fetch: true }, undefined, (phase) => {
      phases.push(phase)
    })).rejects.toMatchObject({ code: 'WORKTREE_COMMAND_FAILED' })

    expect(phases).toEqual(['fetch'])
    expect(await git(clone, 'branch', '--list', 'offline')).toBe('')
    expect(existsSync(join(clone, '.agents'))).toBe(false)
    expect(ctx.workingDirectory.get(agent.session)).toBe(clone)
  })
})

describe('restoring removed worktrees', () => {
  /** The checkout directories Git registers for `root`, in Git's notation. */
  async function registered(root: string): Promise<string[]> {
    return (await git(root, 'worktree', 'list', '--porcelain')).split('\n')
      .filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length))
  }

  /** `path` in the notation Git prints. */
  function gitPath(path: string): string {
    return path.split(sep).join('/')
  }

  /** Commit one new file on the branch checked out at `checkout`. */
  async function commitIn(checkout: string, file: string): Promise<string> {
    await writeFile(join(checkout, file), `${file}\n`)
    await git(checkout, 'add', file)
    await git(checkout, 'commit', '-m', file)
    return await git(checkout, 'rev-parse', 'HEAD')
  }

  it('checks the branch out again at its latest commit after removing only its stale registration, without entering the checkout', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    const tip = await commitIn(created.path, 'later.txt')
    const abandoned = await ctx.worktrees.create(await testAgent(ctx, root, 'abandoned'), { name: 'abandoned' })
    await ctx.workingDirectory.set(agent, root)
    await rm(created.path, { recursive: true, force: true })
    await rm(abandoned.path, { recursive: true, force: true })

    const phases: string[] = []
    const restored = await ctx.worktrees.restore(agent, created, undefined, (phase) => {
      phases.push(`${phase}:${String(existsSync(created.path))}`)
    })

    expect(phases).toEqual(['prepare:false', 'checkout:true'])
    expect(restored).toEqual({ path: created.path, branchRecreated: false })
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe('topic')
    expect(await git(created.path, 'rev-parse', 'HEAD')).toBe(tip)
    expect(await contents(join(created.path, 'later.txt'))).toBe('later.txt\n')
    expect(await git(created.path, 'status', '--porcelain')).toBe('')
    expect(await registered(root)).toEqual([gitPath(root), gitPath(abandoned.path), gitPath(created.path)])
    expect(await git(root, 'branch', '--list', 'abandoned')).toContain('abandoned')
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
  })

  it('finds the stale registration when the worktree listing exceeds maxOutputBytes', async () => {
    const root = await repo()
    ctx = await harness(root, { maxOutputBytes: 1_024 })
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await ctx.workingDirectory.set(agent, root)
    for (let index = 0; index < 8; index++) await git(root, 'worktree', 'add', '--detach', join(root, '.agents/worktrees', `extra-${index}`))
    expect((await git(root, 'worktree', 'list', '--porcelain', '-z')).length).toBeGreaterThan(1_024)
    await rm(created.path, { recursive: true, force: true })

    expect(await ctx.worktrees.restore(agent, created)).toEqual({ path: created.path, branchRecreated: false })

    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe('topic')
    expect(await registered(root)).toContain(gitPath(created.path))
  })

  it('creates a deleted branch again at its base commit, without the commits it had gained', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await commitIn(created.path, 'later.txt')
    await commitIn(root, 'advanced.txt')
    await git(root, 'worktree', 'remove', '--force', created.path)
    await git(root, 'branch', '-D', 'topic')

    const restored = await ctx.worktrees.restore(agent, created)

    expect(restored).toEqual({ path: created.path, branchRecreated: true })
    expect(await git(root, 'rev-parse', 'topic')).toBe(created.baseCommit)
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe('topic')
    expect(await contents(join(created.path, 'tracked.txt'))).toBe('initial\n')
    await expect(access(join(created.path, 'later.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(created.path, 'advanced.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(ctx.workingDirectory.get(agent.session)).toBe(created.path)
  })

  it('refuses a directory that exists before running any command', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')

    await expect(ctx.worktrees.restore(agent, created)).rejects.toMatchObject({
      code: 'WORKTREE_ALREADY_EXISTS', message: `worktree path already exists: ${created.path}`,
    })

    expect(spawn).not.toHaveBeenCalled()
  })

  it('rejects an unavailable recorded base before allocating files or removing registrations', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const path = join(root, '.agents/worktrees/vanished')
    const request: RestoreWorktreeRequest = { path, branch: 'vanished', baseCommit: 'f'.repeat(40), repositoryRoot: root }
    await expect(ctx.worktrees.restore(agent, request)).rejects.toMatchObject({
      code: 'WORKTREE_COMMAND_FAILED', message: expect.stringContaining('worktree command failed') as string,
    })
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await git(root, 'branch', '--list', 'vanished')).toBe('')
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
  })

  it.each([new Error('caller stopped'), 'caller stopped'])('retains cancellation reason %s when restoration is cancelled before its allocation starts', async (reason) => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await rm(created.path, { recursive: true, force: true })
    const controller = new AbortController()
    const resolveExecutable = ctx.subprocess.resolveExecutable.bind(ctx.subprocess)
    const probe = vi.spyOn(ctx.subprocess, 'resolveExecutable').mockImplementation(async (command, env, signal) => {
      if (command === 'node') controller.abort(reason)
      return resolveExecutable(command, env, signal)
    })
    try {
      await expect(ctx.worktrees.restore(agent, created, controller.signal))
        .rejects.toMatchObject({
          name: 'AbortError', message: `Could not restore worktree topic at ${created.path}. Any created checkout and branch are retained. caller stopped`,
        })
      await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      probe.mockRestore()
    }
  })

  it('rejects a cancelled restoration, and every restoration after service disposal, before running any command', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const request: RestoreWorktreeRequest = {
      path: join(root, '.agents/worktrees/topic'), branch: 'topic', baseCommit: await git(root, 'rev-parse', 'HEAD'), repositoryRoot: root,
    }
    const service = ctx.worktrees
    const [fiber] = [...ctx[Context.components].get(WorktreeService)!.fibers]
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')

    await expect(service.restore(agent, request, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
    await fiber!.dispose()
    await expect(service.restore(agent, request)).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_UNAVAILABLE', message: 'worktree service disposed',
    })

    expect(spawn).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual(['.git', 'tracked.txt'])
  })
})


describe('restoration validation', () => {
  it.each(['outside', 'traversal', 'branch', 'unsafe-branch', 'commit', 'root', 'nested-root'] as const)('rejects invalid %s before mutating the repository', async (kind) => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await rm(created.path, { recursive: true, force: true })
    const before = await git(root, 'worktree', 'list', '--porcelain')
    const request = { ...created }
    if (kind === 'outside') request.path = join(root, 'outside')
    if (kind === 'traversal') request.path = `${root}/.agents/worktrees/../../outside`
    if (kind === 'branch') request.branch = 'bad name'
    if (kind === 'unsafe-branch') request.branch = '../topic'
    if (kind === 'commit') request.baseCommit = 'HEAD'
    if (kind === 'root') request.repositoryRoot = join(root, '.agents')
    if (kind === 'nested-root') {
      request.repositoryRoot = join(root, '.agents')
      request.path = join(request.repositoryRoot, '.agents/worktrees/topic')
    }
    await expect(ctx.worktrees.restore(agent, request)).rejects.toMatchObject({ name: 'WorktreeError', code: 'WORKTREE_INVALID_ARGUMENT' })
    expect(await git(root, 'worktree', 'list', '--porcelain')).toBe(before)
    await expect(access(created.path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(root, 'outside'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves a locked missing worktree registration', async () => {
    const root = await repo()
    ctx = await harness(root)
    const agent = await testAgent(ctx, root)
    const created = await ctx.worktrees.create(agent, { name: 'topic' })
    await git(root, 'worktree', 'lock', created.path)
    await rm(created.path, { recursive: true, force: true })
    const before = await git(root, 'worktree', 'list', '--porcelain')
    await expect(ctx.worktrees.restore(agent, created)).rejects.toMatchObject({
      name: 'WorktreeError', code: 'WORKTREE_LOCKED', message: expect.stringContaining('worktree is locked') as string,
    })
    expect(await git(root, 'worktree', 'list', '--porcelain')).toBe(before)
  })
})


it('rejects a restore path redirected outside the pool by a symlink', async () => {
  const root = await repo()
  ctx = await harness(root)
  const agent = await testAgent(ctx, root)
  const created = await ctx.worktrees.create(agent, { name: 'topic' })
  await rm(created.path, { recursive: true, force: true })
  const outside = join(root, 'outside')
  const link = join(root, '.agents/worktrees/redirect')
  await mkdir(outside)
  await symlink(outside, link, 'junction')
  const before = await git(root, 'worktree', 'list', '--porcelain')
  await expect(ctx.worktrees.restore(agent, { ...created, path: join(link, 'topic') })).rejects.toMatchObject({
    code: 'WORKTREE_INVALID_ARGUMENT', message: expect.stringContaining('configured pool') as string,
  })
  expect(await readdir(outside)).toEqual([])
  expect(await git(root, 'worktree', 'list', '--porcelain')).toBe(before)
})


it('does not remove a registration when its directory reappears during restoration validation', async () => {
  const root = await repo()
  ctx = await harness(root)
  const agent = await testAgent(ctx, root)
  const created = await ctx.worktrees.create(agent, { name: 'topic' })
  await rm(created.path, { recursive: true, force: true })
  const resolve = ctx.fs.resolve.bind(ctx.fs)
  const target = await resolve(created.path)
  let targetReads = 0
  const probe = vi.spyOn(ctx.fs, 'resolve').mockImplementation(async (path, options) => {
    const resolved = await resolve(path, options)
    if (resolved.targetKey === target.targetKey && ++targetReads === 2) await mkdir(created.path)
    return resolved
  })
  try {
    await expect(ctx.worktrees.restore(agent, created)).rejects.toThrow('worktree path already exists')
    expect(targetReads).toBe(2)
    expect(await git(root, 'worktree', 'list', '--porcelain')).toContain(`worktree ${created.path.split(sep).join('/')}`)
  } finally { probe.mockRestore() }
})
