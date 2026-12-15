import { access, mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { inspectSource, listWorktreeBases, parseWorktreeBases, remoteRepository } from '../src/checkout.ts'
import type { GitQuery, SourceCheckout } from '../src/checkout.ts'
import { git, repository } from './harness.ts'
import { commitAt, open, prompt, proposeStep, scratch } from './session-harness.ts'
import type { Opened, OpenOptions } from './session-harness.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const signal = new AbortController().signal

async function directory(): Promise<string> {
  const { path, remove } = await scratch('dsh-worktree-checkout-')
  cleanups.push(remove)
  return path
}

async function opening(cwd: string, options: OpenOptions = {}): Promise<Opened> {
  const opened = await open(cwd, options)
  cleanups.push(() => opened.ctx.fiber.dispose())
  return opened
}

/** A second Session of the composition, in `cwd`, without an Agent. */
async function sessionIn(opened: Opened, cwd: string, name: string): Promise<Session> {
  return await createLiveSession(opened.ctx, { id: brandString<SessionId>(`worktree-checkout-${name}`), meta: { cwd } })
}

/** Abbreviated commit object name Git prints for HEAD. */
const COMMIT: unknown = expect.stringMatching(/^[0-9a-f]{7,}$/)

describe('inspecting the checkout a Session works in as the source of a worktree', () => {
  it('reads the checked-out branch and commit from a subdirectory with read-only queries under the Session\'s policy', async () => {
    const repo = await repository(await directory())
    const nested = join(repo, 'src')
    await mkdir(nested)
    const opened = await opening(repo)
    const calls = opened.sandbox.calls.length
    const index = join(repo, '.git', 'index')
    const before = { content: await readFile(index), modified: (await stat(index)).mtimeMs }

    await expect(opened.ctx.worktrees.inspectSource(opened.session, signal)).resolves.toEqual({
      branch: 'main', commit: await git(repo, 'rev-parse', '--short', 'HEAD'), blocker: null,
    })
    const inside = await sessionIn(opened, nested, 'nested')
    const source = await opened.ctx.worktrees.inspectSource(inside, signal)

    expect(source).toMatchObject({ branch: 'main', commit: COMMIT })
    const queries = opened.sandbox.calls.slice(calls)
    expect(queries.map(call => call.argv.filter(argument => !argument.startsWith('core.') && argument !== '-c').slice(1, 3).join(' '))).toEqual([
      'rev-parse --show-toplevel', 'rev-parse --path-format=absolute', 'symbolic-ref --quiet', 'rev-parse --short',
      'rev-parse --show-toplevel', 'rev-parse --path-format=absolute', 'symbolic-ref --quiet', 'rev-parse --short',
    ])
    expect(queries.every(call => call.policy.mode === 'workspace-write')).toBe(true)
    expect({ content: await readFile(index), modified: (await stat(index)).mtimeMs }).toEqual(before)
    await expect(access(join(repo, '.git', 'index.lock'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports no checkout outside a Git checkout and inside a Git directory', async () => {
    const root = await directory()
    const repo = await repository(root)
    const opened = await opening(root)

    await expect(opened.ctx.worktrees.inspectSource(opened.session, signal)).resolves.toBeUndefined()
    await expect(opened.ctx.worktrees.inspectSource(await sessionIn(opened, join(repo, '.git'), 'git-directory'), signal)).resolves.toBeUndefined()
  })

  it('reports an unborn branch without a commit, and a detached HEAD without a branch', async () => {
    const root = await directory()
    await git(root, 'init', '-b', 'main', 'empty')
    const repo = await repository(root)
    await git(repo, 'checkout', '--detach')
    const opened = await opening(root)

    await expect(opened.ctx.worktrees.inspectSource(await sessionIn(opened, join(root, 'empty'), 'unborn'), signal))
      .resolves.toMatchObject({ branch: 'main', commit: null })
    await expect(opened.ctx.worktrees.inspectSource(await sessionIn(opened, repo, 'detached'), signal))
      .resolves.toMatchObject({ branch: null, commit: await git(repo, 'rev-parse', '--short', 'HEAD') })
  })

  it('names the checked-out branch while a tag shares its name, and no branch while HEAD names another ref', async () => {
    const repo = await repository(await directory())
    await git(repo, 'tag', 'main')
    const opened = await opening(repo)

    // `git symbolic-ref --short HEAD` prints `heads/main` here.
    await expect(opened.ctx.worktrees.inspectSource(opened.session, signal)).resolves.toMatchObject({ branch: 'main' })
    await git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(repo, 'symbolic-ref', 'HEAD', 'refs/remotes/origin/main')
    await expect(opened.ctx.worktrees.inspectSource(opened.session, signal)).resolves.toMatchObject({ branch: null, commit: COMMIT })
  })

  it('reports no checkout when Git prints no top-level directory', async () => {
    const opened = await opening(await directory())
    const silent: GitQuery = () => Promise.resolve({ stdout: '\n', exitCode: 0 })

    await expect(inspectSource(opened.ctx, silent, '/work/repo', signal)).resolves.toBeUndefined()
  })

  it('stops when the caller aborts, and fails with what the sandbox threw', async () => {
    const opened = await opening(await repository(await directory()))
    const caller = new AbortController()
    caller.abort(new Error('closed'))
    const failure = new Error('sandbox unavailable')

    await expect(opened.ctx.worktrees.inspectSource(opened.session, caller.signal)).rejects.toThrow('closed')
    opened.sandbox.failure = failure
    await expect(opened.ctx.worktrees.inspectSource(opened.session, signal)).rejects.toBe(failure)
  })

  it('inspects under full access on a host whose sandbox is unavailable, without widening any other mode', async () => {
    const opened = await opening(await repository(await directory()))
    const failure = new Error('sandbox unavailable')
    opened.sandbox.failure = failure

    setSandboxMode(opened.session, 'danger-full-access')
    const full = await opened.ctx.worktrees.inspectSource(opened.session, signal)
    setSandboxMode(opened.session, 'read-only')

    expect(full).toEqual({ branch: 'main', commit: COMMIT, blocker: null })
    await expect(opened.ctx.worktrees.inspectSource(opened.session, signal)).rejects.toBe(failure)
    expect(opened.sandbox.calls).toEqual([])
  })

  it('bounds each query by queryTimeoutMs, while a creation keeps its own deadline', async () => {
    const repo = await repository(await directory())
    const opened = await opening(repo, { config: { queryTimeoutMs: 50 } })
    await opened.ctx.worktrees.request(opened.session, null, null, signal)
    opened.sandbox.gate = () => new Promise((resolve) => { setTimeout(resolve, 150) })

    await expect(opened.ctx.worktrees.inspectSource(opened.session, signal)).rejects.toMatchObject({ code: 'WORKTREE_TIMEOUT' })
    opened.sandbox.gate = argv => argv.includes('check-ref-format') ? new Promise((resolve) => { setTimeout(resolve, 150) }) : undefined
    await proposeStep(opened.ctx, opened.agent, { turn: 1, step: 1, messages: [prompt('go')] })

    expect(opened.ctx.worktrees.sessionState(opened.session).created).toMatchObject({ repositoryRoot: repo })
  })
})

describe('whether a Session\'s sandbox lets a worktree be created', () => {
  it('blocks a worktree while the Session is read-only, and never under full access', async () => {
    const opened = await opening(await repository(await directory()))

    setSandboxMode(opened.session, 'read-only')
    const readOnly = await opened.ctx.worktrees.inspectSource(opened.session, signal)
    setSandboxMode(opened.session, 'danger-full-access')
    const full = await opened.ctx.worktrees.inspectSource(opened.session, signal)
    setSandboxMode(opened.session, 'workspace-write')
    const writable = await opened.ctx.worktrees.inspectSource(opened.session, signal)

    expect(readOnly).toEqual({ branch: 'main', commit: COMMIT, blocker: 'read-only' })
    expect(full?.blocker).toBeNull()
    expect(writable?.blocker).toBeNull()
  })

  it('blocks a worktree for a Session rooted in a subdirectory of its checkout until the Session gets full access', async () => {
    const repo = await repository(await directory())
    const nested = join(repo, 'src')
    await mkdir(nested)
    const opened = await opening(nested)

    const blocked = await opened.ctx.worktrees.inspectSource(opened.session, signal)
    setSandboxMode(opened.session, 'danger-full-access')
    const unblocked = await opened.ctx.worktrees.inspectSource(opened.session, signal)

    expect(blocked).toEqual({ branch: 'main', commit: COMMIT, blocker: 'outside-writable-root' })
    expect(unblocked?.blocker).toBeNull()
  })

  it('blocks a worktree from a linked checkout until the Session\'s policy grants the shared Git directory', async () => {
    const root = await directory()
    const repo = await repository(root)
    const linked = join(root, 'linked')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await opening(linked)
    // A Session without an Agent holds no linked-worktree grant.
    const session = await sessionIn(opened, linked, 'linked')

    const blocked = await opened.ctx.worktrees.inspectSource(session, signal)
    const revoke = opened.ctx.sandboxPolicy.registerWritableRoot(session, join(repo, '.git'))
    const granted = await opened.ctx.worktrees.inspectSource(session, signal)
    revoke()
    const revoked = await opened.ctx.worktrees.inspectSource(session, signal)

    expect(blocked).toEqual({ branch: 'feat', commit: COMMIT, blocker: 'outside-writable-root' })
    expect(granted?.blocker).toBeNull()
    expect(revoked?.blocker).toBe('outside-writable-root')
  })

  it('offers a worktree from a linked checkout to a Session with an Agent, whose linked-worktree grant covers the shared Git directory', async () => {
    const root = await directory()
    const repo = await repository(root)
    const linked = join(root, 'linked')
    await git(repo, 'worktree', 'add', '-b', 'feat', linked)
    const opened = await opening(linked)

    const source = await opened.ctx.worktrees.inspectSource(opened.session, signal)

    // The grant is registered at Agent creation; Windows gets none.
    expect(source).toEqual({ branch: 'feat', commit: COMMIT, blocker: process.platform === 'win32' ? 'outside-writable-root' : null })
  })
})

describe('listing the branches a worktree can start from', () => {
  /** A repository on `newer`, with `main` and `older` behind it, an `origin` with a default branch, and a `fork`. */
  async function branched(): Promise<string> {
    const repo = await repository(await directory())
    await git(repo, 'remote', 'add', 'origin', 'https://fake.test/octo/demo.git')
    await git(repo, 'remote', 'set-url', '--push', 'origin', 'git@fake.test:octo/demo.git')
    await git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    await git(repo, 'remote', 'add', 'fork', '/srv/fork.git')
    await commitAt(repo, 'main.txt', '2026-03-01T00:00:00Z')
    await git(repo, 'checkout', '-b', 'older')
    await commitAt(repo, 'older.txt', '2026-01-01T00:00:00Z')
    await git(repo, 'update-ref', 'refs/remotes/origin/topic', 'HEAD')
    await git(repo, 'update-ref', 'refs/remotes/fork/idea', 'HEAD')
    await git(repo, 'checkout', '-b', 'newer', 'main')
    await commitAt(repo, 'newer.txt', '2026-02-01T00:00:00Z')
    return repo
  }

  it('lists the checked-out branch, remote defaults, local branches, and each remote with its repository, at most maxBaseBranches each', async () => {
    const opened = await opening(await branched(), { config: { maxBaseBranches: 1 } })

    await expect(opened.ctx.worktrees.baseBranches(opened.session, '', signal)).resolves.toEqual({
      current: { ref: 'refs/heads/newer', name: 'newer' },
      defaults: [{ ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' }],
      local: [{ ref: 'refs/heads/main', name: 'main' }],
      remotes: [
        {
          name: 'origin', repository: 'octo/demo',
          branches: [{ ref: 'refs/remotes/origin/topic', name: 'origin/topic' }],
        },
        { name: 'fork', repository: '/srv/fork.git', branches: [{ ref: 'refs/remotes/fork/idea', name: 'fork/idea' }] },
      ],
    })
    await expect(opened.ctx.worktrees.baseBranches(opened.session, 'IDEA', signal)).resolves.toEqual({
      current: null, defaults: [], local: [],
      remotes: [{ name: 'fork', repository: '/srv/fork.git', branches: [{ ref: 'refs/remotes/fork/idea', name: 'fork/idea' }] }],
    })
  })

  it('puts the remote the checked-out branch tracks before origin', async () => {
    const repo = await branched()
    await git(repo, 'branch', '--set-upstream-to=fork/idea', 'newer')
    const opened = await opening(repo)

    const bases = await opened.ctx.worktrees.baseBranches(opened.session, '', signal)

    expect(bases.remotes.map(remote => remote.name)).toEqual(['fork', 'origin'])
    expect(bases.local).toEqual([{ ref: 'refs/heads/main', name: 'main' }, { ref: 'refs/heads/older', name: 'older' }])
  })

  it('starts the remotes from origin when Git names no upstream branch', async () => {
    const source: SourceCheckout = { root: '/work/repo', commonDir: '/work/repo/.git', branch: null, commit: null }
    const remotes = 'fork\t/srv/fork.git (fetch)\norigin\thttps://fake.test/octo/demo.git (fetch)\n'
    const read: GitQuery = (_directory, args) => Promise.resolve({ stdout: args[0] === 'remote' ? remotes : '', exitCode: 0 })
    const list: GitQuery = () => Promise.resolve({ stdout: 'refs/remotes/fork/idea\0\nrefs/remotes/origin/topic\0\n', exitCode: 0 })

    const bases = await listWorktreeBases({ read, list }, source, '', 10)

    expect(bases.remotes.map(remote => remote.name)).toEqual(['origin', 'fork'])
    expect(bases.current).toBeNull()
  })

  it('names a remote by its fetch URL before its push URL, and hands out no URL', async () => {
    const source: SourceCheckout = { root: '/work/repo', commonDir: '/work/repo/.git', branch: null, commit: null }
    const remotes = [
      'origin\tgit@push.internal.test:other/place.git (push)',
      'origin\thttps://alice:glpat-secret@git.internal.test/acme/demo.git (fetch)',
      'bare\thttps://bob:glpat-other@git.internal.test (fetch)',
      '',
    ].join('\n')
    const read: GitQuery = (_directory, args) => Promise.resolve({ stdout: args[0] === 'remote' ? remotes : '', exitCode: 0 })
    const list: GitQuery = () => Promise.resolve({ stdout: 'refs/remotes/origin/topic\0\nrefs/remotes/bare/topic\0\n', exitCode: 0 })

    const bases = await listWorktreeBases({ read, list }, source, '', 10)

    expect(bases.remotes).toEqual([
      { name: 'origin', repository: 'acme/demo', branches: [{ ref: 'refs/remotes/origin/topic', name: 'origin/topic' }] },
      { name: 'bare', repository: null, branches: [{ ref: 'refs/remotes/bare/topic', name: 'bare/topic' }] },
    ])
    expect(JSON.stringify(bases)).not.toMatch(/alice|bob|glpat|push\.internal/)
  })

  it('refuses to list outside a checkout, for an aborted caller, and when the listed refs exceed maxBaseListBytes', async () => {
    const plain = await opening(await directory())
    const limited = await opening(await branched(), { config: { maxBaseListBytes: 16 } })
    const caller = new AbortController()
    caller.abort(new Error('closed'))

    await expect(plain.ctx.worktrees.baseBranches(plain.session, '', signal)).rejects.toMatchObject({ code: 'WORKTREE_NOT_A_CHECKOUT' })
    await expect(limited.ctx.worktrees.baseBranches(limited.session, '', caller.signal)).rejects.toThrow('closed')
    await expect(limited.ctx.worktrees.baseBranches(limited.session, '', signal)).rejects.toMatchObject({ code: 'WORKTREE_OUTPUT_TOO_LARGE' })
  })
})

describe('remoteRepository', () => {
  it.each([
    ['a user name and token', 'https://oauth2:glpat-secret@gitlab.internal.test/group/repo.git', 'group/repo'],
    ['a token as the user name', 'https://ghp_secret@git.internal.test/acme/demo.git', 'acme/demo'],
    ['an `@` in the password', 'https://user:p@ss@git.internal.test:8443/repo', 'repo'],
    ['percent-encoded user information', 'https://alice%40corp.test:glpat%3Asecret@git.internal.test/org/repo.git', 'org/repo'],
    ['an SSH user', 'ssh://git@git.internal.test:2222/acme/demo.git', 'acme/demo'],
    ['an SSH password', 'ssh://git:glpat-secret@git.internal.test/org/repo.git', 'org/repo'],
    ['a `?` in an SSH password', 'ssh://alice:glpat?secret@git.internal.test/org/repo.git', 'org/repo'],
    ['a `#` in an SSH password', 'ssh://alice:glpat#secret@git.internal.test/org/repo.git', 'org/repo'],
    ['an IPv6 host and a port', 'ssh://alice@[2001:db8::1]:22/org/repo.git', 'org/repo'],
    ['a trailing slash after `.git`', 'https://git.internal.test/acme/demo.git/', 'acme/demo'],
    ['an escaped path', 'https://git.internal.test/org/a%2Fb.git', 'org/a%2Fb'],
    ['a file URL with user information', 'file://alice:glpat-secret@localhost/share/repo.git', 'share/repo'],
    ['a file URL without a host', 'file:///srv/demo.git', 'srv/demo'],
  ])('names a URL with %s by its path, without its authority', (_label, url, name) => {
    expect(remoteRepository(url)).toBe(name)
  })

  it.each([
    ['a query', 'https://git.internal.test/acme/demo.git?private_token=glpat-secret', 'acme/demo'],
    ['a fragment', 'https://git.internal.test/acme/demo.git#glpat-secret', 'acme/demo'],
    ['a query in upper-case HTTP', 'HTTP://git.internal.test/acme/demo?private_token=glpat-secret', 'acme/demo'],
  ])('names an http URL with %s without it', (_label, url, name) => {
    expect(remoteRepository(url)).toBe(name)
  })

  it.each([
    ['no path', 'https://alice:glpat-secret@git.internal.test'],
    ['only a slash', 'https://alice:glpat-secret@git.internal.test/'],
    ['only `.git` as its path', 'https://git.internal.test/.git'],
    ['a query with a slash and no path', 'https://git.internal.test?token=glpat/secret'],
    ['an unclosed host', 'https://alice:glpat-secret@[invalid'],
    ['a `/` in its password', 'https://alice:glpat/secret@git.internal.test/org/repo.git'],
    ['user information after an empty host', 'https:///alice:glpat-secret@git.internal.test/org/repo.git'],
    ['an `@` in its path', 'https://git.internal.test/users/@me/repo.git'],
  ])('names nothing for a URL with %s', (_label, url) => {
    expect(remoteRepository(url)).toBeNull()
  })

  it.each([
    ['a relative path', 'git@git.internal.test:acme/demo.git', 'acme/demo'],
    ['an absolute path', 'git@git.internal.test:/acme/demo.git', 'acme/demo'],
    ['an absolute path and no user', 'git.internal.test:/srv/git/demo.git', 'srv/git/demo'],
    ['a home-relative path', 'alice@git.internal.test:~alice/demo.git', '~alice/demo'],
    ['an IPv6 host', 'alice@[2001:db8::1]:org/repo.git', 'org/repo'],
    ['a space in its path', '[::1]:dir name/repo', 'dir name/repo'],
  ])('names an scp-like address with %s by its path, without the user and the host', (_label, url, name) => {
    expect(remoteRepository(url)).toBe(name)
  })

  it.each([
    ['an empty path', 'git@git.internal.test:'],
    ['user information where the scheme is missing', 'alice:glpat-secret@git.internal.test/org/repo.git'],
    ['user information and a host only', 'alice:glpat-secret@git.internal.test'],
    ['user information after a scheme with one slash', 'https:/alice:glpat-secret@git.internal.test/org/repo.git'],
    ['an `@` in an absolute path', 'git.internal.test:/team@work/demo.git'],
  ])('names nothing for an scp-like address with %s', (_label, url) => {
    expect(remoteRepository(url)).toBeNull()
  })

  it.each([
    ['one helper', 'gcrypt::https://alice:glpat-secret@git.internal.test/acme/demo.git', 'acme/demo'],
    ['a helper named like its transport', 'https::https://alice:glpat-secret@git.internal.test/acme/demo.git', 'acme/demo'],
    ['nested helpers', 'a::b-c::https://alice:glpat-secret@git.internal.test/acme/demo.git', 'acme/demo'],
    ['a file URL', 'remote-hg::file://alice:glpat-secret@server/share/repo.git', 'share/repo'],
  ])('names a remote helper address that wraps a URL, with %s, as it names the URL', (_label, url, name) => {
    expect(remoteRepository(url)).toBe(name)
  })

  it.each([
    ['a command line', 'ext::ssh -i key bob@git.internal.test %S repo'],
    ['a command line with user information', 'ext::ssh alice:glpat-secret@git.internal.test git-upload-pack /repo'],
    ['a command line with a password option', 'ext::sshpass -p glpat-secret ssh alice@git.internal.test git-upload-pack /repo'],
    ['an scp-like address', 'remote-hg::git@git.internal.test:org/repo.git'],
    ['a URL without a path', 'codecommit::us-east-1://profile@demo'],
    ['nothing', 'hg::'],
  ])('names nothing for a remote helper address that wraps %s', (_label, url) => {
    expect(remoteRepository(url)).toBeNull()
  })

  it.each([
    ['a local path', '/srv/demo.git'],
    ['a local path with an `@`', '/srv/team@work/demo.git'],
    ['a relative path', '../sibling.git'],
    ['a Windows drive path', 'C:/repos/demo.git'],
    ['a Windows drive path with backslashes', 'C:\\repos\\team@work\\demo.git'],
  ])('names %s as Git configures it', (_label, url) => {
    expect(remoteRepository(url)).toBe(url)
  })

  it('names nothing for a remote without a URL', () => {
    expect(remoteRepository(undefined)).toBeNull()
  })
})

describe('parseWorktreeBases', () => {
  const remotes = [
    { name: 'upstream', repository: 'acme/demo' },
    { name: 'origin', repository: 'me/demo' },
    { name: 'team/fork', repository: '/srv/team.git' },
    { name: 'empty', repository: null },
  ]
  const output = [
    'refs/remotes/upstream/HEAD\0refs/remotes/upstream/master',
    'refs/remotes/origin/HEAD\0refs/remotes/origin/main',
    'refs/remotes/team/fork/HEAD\0refs/remotes/team/fork/gone',
    'refs/remotes/empty/HEAD\0refs/heads/main',
    'refs/remotes/origin/alias\0refs/remotes/origin/main',
    'refs/heads/alias\0refs/heads/main',
    'refs/heads/topic\0',
    'refs/remotes/upstream/master\0',
    'refs/remotes/origin/main\0',
    'refs/remotes/team/fork/feature\0',
    'refs/remotes/upstream/release/2.4\0',
    'refs/remotes/upstream/dev\0',
    'refs/heads/main\0',
    'refs/remotes/stray/main\0',
    'refs/heads/Fix/Login\0',
    'refs/tags/v1\0',
    '',
  ].join('\r\n')

  it('pins the checked-out branch and each remote default, then groups local branches and each remote in remote order', () => {
    expect(parseWorktreeBases(output, 'main', remotes, '', 10)).toEqual({
      current: { ref: 'refs/heads/main', name: 'main' },
      defaults: [
        { ref: 'refs/remotes/upstream/master', name: 'upstream/master', remote: 'upstream' },
        { ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' },
      ],
      local: [{ ref: 'refs/heads/topic', name: 'topic' }, { ref: 'refs/heads/Fix/Login', name: 'Fix/Login' }],
      remotes: [
        {
          name: 'upstream',
          repository: 'acme/demo',
          branches: [{ ref: 'refs/remotes/upstream/release/2.4', name: 'upstream/release/2.4' }, { ref: 'refs/remotes/upstream/dev', name: 'upstream/dev' }],
        },
        { name: 'team/fork', repository: '/srv/team.git', branches: [{ ref: 'refs/remotes/team/fork/feature', name: 'team/fork/feature' }] },
      ],
    })
  })

  it('keeps the branches whose names contain the query, ignoring case, at most `limit` in each group', () => {
    expect(parseWorktreeBases(output, 'main', remotes, ' FIX ', 10))
      .toEqual({ current: null, defaults: [], local: [{ ref: 'refs/heads/Fix/Login', name: 'Fix/Login' }], remotes: [] })
    expect(parseWorktreeBases(output, 'main', remotes, 'origin/', 10).defaults)
      .toEqual([{ ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' }])
    const limited = parseWorktreeBases(output, null, remotes, '', 1)
    expect(limited.current).toBeNull()
    expect(limited.local).toEqual([{ ref: 'refs/heads/topic', name: 'topic' }])
    expect(limited.remotes.map(remote => remote.branches.length)).toEqual([1, 1])
  })

  it('names no current branch on a detached HEAD or an unborn branch', () => {
    expect(parseWorktreeBases(output, null, remotes, '', 10).current).toBeNull()
    expect(parseWorktreeBases('', 'main', [], '', 10)).toEqual({ current: null, defaults: [], local: [], remotes: [] })
  })

  it('gives a remote-tracking branch to the configured remote with the longest name it starts with', () => {
    const nested = [{ name: 'team', repository: null }, { name: 'team/fork', repository: null }]
    const listed = ['refs/remotes/team/fork/feature\0', 'refs/remotes/team/main\0', ''].join('\n')

    expect(parseWorktreeBases(listed, null, nested, '', 10).remotes).toEqual([
      { name: 'team', repository: null, branches: [{ ref: 'refs/remotes/team/main', name: 'team/main' }] },
      { name: 'team/fork', repository: null, branches: [{ ref: 'refs/remotes/team/fork/feature', name: 'team/fork/feature' }] },
    ])
    expect(parseWorktreeBases(listed, null, [...nested].reverse(), '', 10).remotes.map(remote => remote.name)).toEqual(['team/fork', 'team'])
  })
})
