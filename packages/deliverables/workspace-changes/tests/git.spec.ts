/** Git command bounds, snapshot recovery, private index reuse, and diff failure reporting. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, readdir, readFile, realpath, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, assert, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { GitRunner, blobText, diffTrees, ignoredPaths, locateGitWorkspace, snapshotTree, treeBlob, type GitWorkspace } from '../src/git.ts'
import { TurnRecorder } from '../src/recorder.ts'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { git, scratchDir, startTurn, toolCall } from './support.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

/** An object directory factory under a scratch root. */
const objectsIn = (root: string) => () => Promise.resolve(join(root, 'objects'))

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

async function runner(limits = { timeoutMs: 30_000, outputMaxBytes: 1024 * 1024 }, executable = 'git') {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.use(SessionStore)
  await ctx.use(MemorySessionDataService)
  await ctx.use(LocalSubprocessRuntime)
  return { ctx, git: new GitRunner(ctx.subprocess, await ctx.subprocess.resolveExecutable(executable).catch(() => executable), limits) }
}

/** Reference tree produced by native Git on a fresh copy of the repository index without touching the repository. */
async function nativeTree(cwd: string): Promise<string> {
  const temp = await scratchDir('dsh-git-native-', cleanups)
  const index = join(temp, 'index')
  const objects = join(temp, 'objects')
  await mkdir(objects, { recursive: true })
  const [gitDir, repoObjects] = git(cwd, 'rev-parse', '--absolute-git-dir', '--git-path', 'objects').trim().split('\n')
  const source = join(gitDir!, 'index')
  const times = await stat(source).catch((error: unknown) => {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  if (times) {
    await copyFile(source, index)
    await utimes(index, times.atime, times.mtime)
  }
  const env = {
    ...process.env,
    GIT_INDEX_FILE: index,
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve(cwd, repoObjects!),
  }
  execFileSync('git', ['-C', cwd, '-c', 'core.ignoreStat=false', 'add', '--all', '--ignore-errors'], { env, stdio: 'pipe' })
  return execFileSync('git', ['-C', cwd, 'write-tree'], { env, encoding: 'utf8' }).trim()
}

/** Snapshot user repository state (.git/index, object entries, and refs) to assert isolation. */
async function repoState(cwd: string): Promise<{ index: Buffer | null; objects: string[]; refs: string }> {
  const index = await readFile(join(cwd, '.git', 'index')).catch(() => null)
  const objects = (await readdir(join(cwd, '.git', 'objects'), { recursive: true })).sort()
  const refs = git(cwd, 'for-each-ref')
  return { index, objects, refs }
}

const signal = new AbortController().signal

describe('GitRunner', () => {
  it('ignores ambient indexed Git configuration after the credential scrub', async () => {
    const cwd = await scratchDir('dsh-git-env-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    const { git: command } = await runner()
    vi.stubEnv('GIT_CONFIG', join(cwd, 'missing'))
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.bare')
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'true')
    try {
      const result = await command.run(['rev-parse', '--is-bare-repository'], { cwd, signal })
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout.trim()).toBe('false')
      const config = await command.run(['config', '--get-regexp', '^core[.](hookspath|fsmonitor)$'], { cwd, signal })
      expect(config.stdout).toContain('core.hookspath /dev/null')
      expect(config.stdout).toContain('core.fsmonitor false')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reports timeouts and external aborts as failures', async () => {
    const cwd = await scratchDir('dsh-git-runner-', cleanups)
    const { git: slow } = await runner({ timeoutMs: 1, outputMaxBytes: 1024 })
    await expect(slow.run(['--version'], { cwd, signal })).rejects.toThrow('timed out after 1ms')
    const { git: quick } = await runner()
    const aborted = new AbortController()
    setTimeout(() => { aborted.abort() }, 0)
    await expect(quick.run(['--version'], { cwd, signal: aborted.signal })).rejects.toThrow('git --version was aborted')
    const ok = await quick.run(['--version'], { cwd, signal })
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout).toContain('git version')
  })
})

describe('snapshots and diffs', () => {
  it('keeps working bytes when an included filter changes between snapshots', async () => {
    const cwd = await scratchDir('dsh-git-filter-', cleanups)
    git(cwd, 'init', '-q')
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    const first = await snapshotTree(command, workspace, signal)
    assert.isNotNull(first)
    git(cwd, 'config', 'include.path', 'drivers')
    await writeFile(join(cwd, '.git', 'drivers'), '[filter "Text.Trim"]\nclean = git stripspace\nrequired = true\n')
    git(cwd, 'config', 'filter.other.process', 'git --version')
    git(cwd, 'config', 'filter.other.required', 'true')
    await writeFile(join(cwd, '.gitattributes'), 'a -text filter=Text.Trim\nb -text filter=other\n')
    for (const file of ['a', 'b']) await writeFile(join(cwd, file), 'text  \n')
    const run = vi.spyOn(command, 'run')
    const second = await snapshotTree(command, workspace, signal)
    assert.isNotNull(second)
    for (const step of ['add', 'write-tree']) {
      const args = run.mock.calls.find(([argv]) => argv.includes(step))?.[0]
      expect(args).toEqual(expect.arrayContaining(['filter.Text.Trim.clean=', 'filter.other.process=', 'filter.other.required=false']))
    }
    for (const file of ['a', 'b']) {
      const blob = await treeBlob(command, workspace, second, file, signal)
      assert.isNotNull(blob)
      expect(await blobText(command, workspace, blob.oid, 64, signal)).toBe('text  \n')
    }
    expect(git(cwd, 'config', 'filter.Text.Trim.clean').trim()).toBe('git stripspace')
  })

  it.each(['local', 'worktree'])('refreshes tracked %s filter content even when only its timestamp changes', async (scope) => {
    const cwd = await scratchDir('dsh-git-filter-cache-', cleanups)
    git(cwd, 'init', '-q')
    if (scope === 'worktree') git(cwd, 'config', 'extensions.worktreeConfig', 'true')
    git(cwd, 'config', '--' + scope, 'filter.Text.Trim.clean', 'git stripspace')
    await writeFile(join(cwd, '.gitattributes'), '*.txt -text filter=Text.Trim\n')
    const file = 'some [1].txt'
    const path = join(cwd, file)
    await writeFile(path, 'text  \n')
    await utimes(path, 1000, 1000)
    git(cwd, 'add', '-A')
    expect(git(cwd, 'show', ':' + file)).toBe('text\n')
    const original = await readFile(join(cwd, '.git', 'index'))
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    const before = await snapshotTree(command, workspace, signal)
    assert.isNotNull(before)
    expect(await treeBlob(command, workspace, before, file, signal)).toMatchObject({ oid: git(cwd, 'hash-object', '--no-filters', file).trim() })
    await utimes(path, 2000, 2000)
    const after = await snapshotTree(command, workspace, signal)
    assert.isNotNull(after)
    expect(await diffTrees(command, workspace, before, after, signal)).toEqual([])
    await unlink(path)
    const deleted = await snapshotTree(command, workspace, signal)
    assert.isNotNull(deleted)
    expect(await treeBlob(command, workspace, deleted, file, signal)).toBeNull()
    expect(await readFile(join(cwd, '.git', 'index'))).toEqual(original)
  })

  it('keeps system and global drivers and refreshes only the name overridden locally', async () => {
    const cwd = await scratchDir('dsh-git-filter-scope-', cleanups)
    git(cwd, 'init', '-q')
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    const global = join(cwd, '.git', 'global')
    const system = join(cwd, '.git', 'system')
    await writeFile(global, '[filter "first"]\nclean = git stripspace\n')
    await writeFile(system, '[filter "second"]\nclean = git stripspace\n')
    workspace.env = { ...workspace.env, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_SYSTEM: system, GIT_CONFIG_NOSYSTEM: '0' }
    await writeFile(join(cwd, '.gitattributes'), 'a -text filter=first\nb -text filter=second\n')
    for (const file of ['a', 'b']) await writeFile(join(cwd, file), 'text  \n')
    const run = vi.spyOn(command, 'run')
    const before = await snapshotTree(command, workspace, signal)
    assert.isNotNull(before)
    expect(run.mock.calls.some(([args]) => args.includes(':(exclude,attr:!filter)') || args.includes('--renormalize'))).toBe(false)
    for (const file of ['a', 'b']) expect(await treeBlob(command, workspace, before, file, signal)).toMatchObject({ size: 5 })
    git(cwd, 'config', 'filter.first.clean', 'git stripspace')
    const after = await snapshotTree(command, workspace, signal)
    assert.isNotNull(after)
    expect(await treeBlob(command, workspace, after, 'a', signal)).toMatchObject({ size: 7 })
    expect(await treeBlob(command, workspace, after, 'b', signal)).toMatchObject({ size: 5 })
    expect(run.mock.calls.find(([args]) => args.includes('--renormalize'))?.[1].stdin).toBe('a\0')
    git(cwd, 'config', '--remove-section', 'filter.first')
    git(cwd, 'config', 'filter.unused.clean', 'git stripspace')
    run.mockClear()
    expect(await snapshotTree(command, workspace, signal)).toBe(before)
    expect(run.mock.calls.some(([args]) => args.includes('--renormalize'))).toBe(false)
  })

  it('discards the snapshot if path selection or renormalization fails', async () => {
    const cwd = await scratchDir('dsh-git-filter-failure-', cleanups)
    git(cwd, 'init', '-q')
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    const run = vi.spyOn(command, 'run')
    const result = { stdout: '', stderr: '', exitCode: 0, truncated: false }
    for (const responses of [
      [{ truncated: true }],
      [{ stdout: 'a\0' }, { exitCode: 1 }],
      [{ stdout: 'a\0' }, { stdout: 'a\0filter\0' }],
      [{ stdout: 'a\0' }, { stdout: 'b\0filter\0demo\0' }],
      [{ stdout: 'a\0' }, { stdout: 'a\0filter\0demo\0' }, { exitCode: 1 }],
    ]) {
      run.mockResolvedValueOnce({ ...result, stdout: 'local\0filter.demo.clean\0' }).mockResolvedValueOnce(result)
      for (const response of responses) run.mockResolvedValueOnce({ ...result, ...response })
      expect(await snapshotTree(command, workspace, signal)).toBeNull()
    }
    expect(run.mock.calls.some(([args]) => args.includes('write-tree'))).toBe(false)
  })

  it('keeps snapshots on Git without --show-scope only for repositories without local filters or worktree configuration', async () => {
    const cwd = await scratchDir('dsh-git-filter-legacy-', cleanups)
    git(cwd, 'init', '-q')
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    const run = vi.spyOn(command, 'run')
    const unsupported = { stdout: '', stderr: '', exitCode: 129, truncated: false }
    run.mockResolvedValueOnce(unsupported)
    expect(await snapshotTree(command, workspace, signal)).toMatch(/^[0-9a-f]{40,64}$/)
    for (const key of ['filter.demo.clean', 'extensions.worktreeconfig', '']) {
      run.mockResolvedValueOnce(unsupported).mockResolvedValueOnce({ ...unsupported, exitCode: 0, stdout: key && key + '\0' })
      expect(await snapshotTree(command, workspace, signal)).toBeNull()
    }
  })

  it('skips staging if the filter list is incomplete or cannot be represented', async () => {
    const cwd = await scratchDir('dsh-git-config-', cleanups)
    git(cwd, 'init', '-q')
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    const run = vi.spyOn(command, 'run')
    const result = { stdout: 'local\0filter.name.clean\0', stderr: '', exitCode: 0, truncated: false }
    for (const override of [{ exitCode: 1 }, { truncated: true }, { stdout: 'local\0filter.name' }, { stdout: 'local\0' }, { stdout: 'local\0filter.a=b.clean\0' }]) {
      run.mockResolvedValueOnce({ ...result, ...override })
      expect(await snapshotTree(command, workspace, signal)).toBeNull()
    }
    run.mockRejectedValueOnce(new Error('timeout'))
    expect(await snapshotTree(command, workspace, signal)).toBeNull()
    run.mockRejectedValueOnce(new Error('cancelled'))
    await expect(snapshotTree(command, workspace, AbortSignal.abort())).rejects.toThrow('cancelled')
    expect(run.mock.calls.every(([args]) => args[0] === 'config')).toBe(true)
  })

  it('snapshots a repository whose index holds unmerged entries without touching that index', async () => {
    const cwd = await scratchDir('dsh-git-conflict-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'f.txt'), 'base\n')
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'base')
    git(cwd, 'checkout', '-q', '-b', 'side')
    await writeFile(join(cwd, 'f.txt'), 'side\n')
    git(cwd, 'commit', '-q', '-am', 'side')
    git(cwd, 'checkout', '-q', 'main')
    await writeFile(join(cwd, 'f.txt'), 'main\n')
    git(cwd, 'commit', '-q', '-am', 'main')
    expect(() => git(cwd, 'merge', 'side')).toThrow()
    expect(git(cwd, 'status', '--porcelain')).toContain('UU f.txt')
    const { git: runnerGit } = await runner()
    const workspace = await locateGitWorkspace(runnerGit, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    expect(workspace?.root).toBe(await realpath(cwd))
    const tree = await snapshotTree(runnerGit, workspace!, signal)
    expect(tree).toMatch(/^[0-9a-f]{40,64}$/)
    expect(git(cwd, 'status', '--porcelain')).toContain('UU f.txt')
  })

  it('fails loudly when the addressed repository cannot be written or diffed', async () => {
    const cwd = await scratchDir('dsh-git-broken-', cleanups)
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('dsh-git-store-', cleanups))
    expect(await locateGitWorkspace(runnerGit, cwd, store, signal)).toBeNull()
    const broken = { root: cwd, gitDir: join(cwd, 'missing'), excludePath: join(cwd, 'missing'), scratch: cwd, env: {}, excludes: [] }
    await expect(snapshotTree(runnerGit, broken, signal)).rejects.toThrow('git add in')
    await expect(ignoredPaths(runnerGit, broken, ['x'], signal)).rejects.toThrow('git check-ignore failed')
    expect(await ignoredPaths(runnerGit, broken, [], signal)).toEqual(new Set())
    git(cwd, 'init', '-q')
    const workspace = (await locateGitWorkspace(runnerGit, cwd, store, signal))!
    await expect(diffTrees(runnerGit, workspace, 'a'.repeat(40), 'b'.repeat(40), signal)).rejects.toThrow('git diff-tree failed')
    await writeFile(join(cwd, 'many.txt'), Array.from({ length: 50 }, (_, index) => `line ${index}`).join('\n'))
    const before = await snapshotTree(runnerGit, workspace, signal)
    await writeFile(join(cwd, 'many.txt'), 'gone')
    for (let index = 0; index < 20; index += 1) await writeFile(join(cwd, `file-${index}.txt`), 'x\n')
    const after = await snapshotTree(runnerGit, workspace, signal)
    assert.isNotNull(before)
    assert.isNotNull(after)
    const { git: tiny } = await runner({ timeoutMs: 30_000, outputMaxBytes: 16 })
    await expect(diffTrees(tiny, workspace, before, after, signal)).rejects.toThrow('exceeded')
    expect((await diffTrees(runnerGit, workspace, before, after, signal)).length).toBe(21)
  })
})

describe('private index reuse', () => {
  async function initRepo(files: Record<string, string> = { 'tracked.txt': 'v1\n' }) {
    const cwd = await scratchDir('dsh-git-reuse-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(cwd, name), content)
    }
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-q', '-m', 'init')
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    return { cwd, command, workspace }
  }

  /** Snapshot the work tree and require the tree native Git produces for it. */
  async function snapshotAsNative(command: GitRunner, workspace: GitWorkspace): Promise<string> {
    const tree = await snapshotTree(command, workspace, signal)
    assert.isNotNull(tree)
    expect(tree).toBe(await nativeTree(workspace.root))
    return tree
  }

  function indexDir(workspace: GitWorkspace): string {
    assert.isDefined(workspace.privateIndex)
    return workspace.privateIndex.directory
  }

  it('reuses the previous tree with zero writes when unchanged, updates incrementally for untracked and tracked edits, and leaves the repository untouched', async () => {
    const { cwd, command, workspace } = await initRepo()
    await writeFile(join(cwd, 'keep.txt'), 'keep\n')
    await writeFile(join(cwd, 'old.txt'), 'old v1\n')
    const beforeRepo = await repoState(cwd)

    // Cold start seeds the private index without running ls-files.
    const coldRun = vi.spyOn(command, 'run')
    const first = await snapshotAsNative(command, workspace)
    expect(coldRun.mock.calls.some(([args]) => args[0] === 'ls-files')).toBe(false)
    coldRun.mockRestore()

    const dir = indexDir(workspace)
    const privateIndexFile = join(dir, 'index')
    const mtimeBefore = (await stat(privateIndexFile, { bigint: true })).mtimeNs

    // Warm unchanged snapshot runs both inspections against the private index and skips add / write-tree.
    const run = vi.spyOn(command, 'run')
    expect(await snapshotTree(command, workspace, signal)).toBe(first)
    const diffCall = run.mock.calls.find(([args]) => args[0] === 'diff-files')
    const lsCall = run.mock.calls.find(([args]) => args[0] === 'ls-files')
    expect(diffCall?.[1].env?.GIT_INDEX_FILE).toBe(privateIndexFile)
    expect(lsCall?.[1].env?.GIT_INDEX_FILE).toBe(privateIndexFile)
    expect(run.mock.calls.some(([args]) => args.includes('add') || args.includes('write-tree'))).toBe(false)
    expect((await stat(privateIndexFile, { bigint: true })).mtimeNs).toBe(mtimeBefore)
    expect(indexDir(workspace)).toBe(dir)

    // Modify existing untracked file, add a new untracked file, and delete the old untracked file on the same private index.
    await writeFile(join(cwd, 'old.txt'), 'old v2 longer\n')
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).toBe(dir)

    await writeFile(join(cwd, 'new.txt'), 'new\n')
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).toBe(dir)

    await unlink(join(cwd, 'old.txt'))
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).toBe(dir)

    // Modify tracked file and confirm repository index, objects, and refs were never mutated.
    await writeFile(join(cwd, 'tracked.txt'), 'v2\n')
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).toBe(dir)
    expect(await repoState(cwd)).toEqual(beforeRepo)
  })

  it('tracks a tracked file replaced by an empty directory, restored as a file, and edited again', async () => {
    const { cwd, command, workspace } = await initRepo({ foo: 'v1\n' })
    await snapshotAsNative(command, workspace)

    await unlink(join(cwd, 'foo'))
    await mkdir(join(cwd, 'foo'))
    const asEmptyDir = await snapshotAsNative(command, workspace)
    expect(await treeBlob(command, workspace, asEmptyDir, 'foo', signal)).toBeNull()

    await rm(join(cwd, 'foo'), { recursive: true })
    await writeFile(join(cwd, 'foo'), 'v2\n')
    const restored = await snapshotAsNative(command, workspace)
    const restoredBlob = await treeBlob(command, workspace, restored, 'foo', signal)
    assert.isNotNull(restoredBlob)
    expect(await blobText(command, workspace, restoredBlob.oid, 64, signal)).toBe('v2\n')

    await writeFile(join(cwd, 'foo'), 'v3 edited\n')
    const edited = await snapshotAsNative(command, workspace)
    const editedBlob = await treeBlob(command, workspace, edited, 'foo', signal)
    assert.isNotNull(editedBlob)
    expect(await blobText(command, workspace, editedBlob.oid, 64, signal)).toBe('v3 edited\n')
  })

  it('rebuilds on root and nested .gitignore and .gitattributes add, edit, and delete while keeping tracked ignored files', async () => {
    const { cwd, command, workspace } = await initRepo({ 'tracked-ignored.txt': 't1\n' })
    await mkdir(join(cwd, 'sub'))
    await writeFile(join(cwd, 'soon-ignored.txt'), 'untracked\n')
    await writeFile(join(cwd, 'sub', 'nested.txt'), 'nested\n')
    await snapshotAsNative(command, workspace)

    async function rebuilt(rulePath: string, content: string | null): Promise<string> {
      const dir = indexDir(workspace)
      if (content === null) await unlink(join(cwd, rulePath))
      else await writeFile(join(cwd, rulePath), content)
      const tree = await snapshotAsNative(command, workspace)
      expect(indexDir(workspace)).not.toBe(dir)
      return tree
    }
    const blob = (tree: string, path: string) => treeBlob(command, workspace, tree, path, signal)

    const rootIgnored = await rebuilt('.gitignore', 'soon-ignored.txt\ntracked-ignored.txt\n')
    expect(await blob(rootIgnored, 'soon-ignored.txt')).toBeNull()
    expect(await blob(rootIgnored, 'tracked-ignored.txt')).not.toBeNull()
    expect(await blob(await rebuilt('.gitignore', 'tracked-ignored.txt\n'), 'soon-ignored.txt')).not.toBeNull()
    await rebuilt('.gitignore', null)

    expect(await blob(await rebuilt('sub/.gitignore', 'nested.txt\n'), 'sub/nested.txt')).toBeNull()
    expect(await blob(await rebuilt('sub/.gitignore', 'other.txt\n'), 'sub/nested.txt')).not.toBeNull()
    await rebuilt('sub/.gitignore', null)

    for (const rulePath of ['.gitattributes', 'sub/.gitattributes']) {
      for (const content of ['*.txt text\n', '*.txt -text\n', null]) await rebuilt(rulePath, content)
    }
  })

  it('rebuilds when an uppercase .GITIGNORE file is created', async () => {
    const { cwd, command, workspace } = await initRepo()
    await writeFile(join(cwd, 'ignored.txt'), 'v1\n')
    await snapshotAsNative(command, workspace)
    const dir = indexDir(workspace)

    await writeFile(join(cwd, '.GITIGNORE'), 'ignored.txt\n')
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).not.toBe(dir)
  })

  it('rebuilds when .git/info/exclude changes in a main repository or a linked worktree', async () => {
    const { cwd, command, workspace } = await initRepo()
    await writeFile(join(cwd, 'excluded.txt'), 'temp\n')
    await snapshotAsNative(command, workspace)
    const mainDir = indexDir(workspace)

    const excludeFile = join(cwd, '.git', 'info', 'exclude')
    await writeFile(excludeFile, 'excluded.txt\n')
    const afterMainExclude = await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).not.toBe(mainDir)
    expect(await treeBlob(command, workspace, afterMainExclude, 'excluded.txt', signal)).toBeNull()

    // Linked worktrees read the common git directory's info/exclude file.
    const worktreeRoot = join(await scratchDir('dsh-git-wt-exclude-', cleanups), 'wt')
    git(cwd, 'worktree', 'add', '-q', '-b', 'wt-exclude', worktreeRoot)
    const wtWorkspace = await locateGitWorkspace(command, worktreeRoot, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(wtWorkspace)
    await writeFile(join(worktreeRoot, 'wt-only.txt'), 'wt\n')
    await snapshotAsNative(command, wtWorkspace)
    const wtDir = indexDir(wtWorkspace)

    await writeFile(excludeFile, 'excluded.txt\nwt-only.txt\n')
    const afterWtExclude = await snapshotAsNative(command, wtWorkspace)
    expect(indexDir(wtWorkspace)).not.toBe(wtDir)
    expect(await treeBlob(command, wtWorkspace, afterWtExclude, 'wt-only.txt', signal)).toBeNull()
  })

  it('rebuilds on repository index, core.attributesfile, or private index changes, and avoids core.ignoreStat assume-unchanged', async () => {
    const { cwd, command, workspace } = await initRepo()
    git(cwd, 'config', 'core.ignoreStat', 'true')

    await snapshotAsNative(command, workspace)
    let dir = indexDir(workspace)

    // Newly staged untracked file stays detectable for later edits even when core.ignoreStat=true.
    await writeFile(join(cwd, 'fresh.txt'), 'one\n')
    await snapshotAsNative(command, workspace)
    await writeFile(join(cwd, 'fresh.txt'), 'one-two\n')
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).toBe(dir)

    // Repository index mutation invalidates reuse.
    git(cwd, 'add', 'fresh.txt')
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).not.toBe(dir)
    dir = indexDir(workspace)

    // Staging config change (core.attributesfile) invalidates reuse.
    git(cwd, 'config', 'core.attributesfile', '.git/custom-attrs')
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).not.toBe(dir)
    dir = indexDir(workspace)

    // Deleting the retained private index file triggers a rebuild.
    await rm(join(dir, 'index'))
    await snapshotAsNative(command, workspace)
    expect(indexDir(workspace)).not.toBe(dir)
  })

  it('drops retained private index for sparse checkout and split index repositories', async () => {
    for (const key of ['core.sparseCheckout', 'core.splitIndex']) {
      const { cwd, command, workspace } = await initRepo()
      await snapshotAsNative(command, workspace)
      const dir = indexDir(workspace)

      git(cwd, 'config', key, 'true')
      expect(await snapshotTree(command, workspace, signal)).toMatch(/^[0-9a-f]{40,64}$/)
      expect(workspace.privateIndex).toBeUndefined()
      await expect(stat(dir)).rejects.toThrow()
    }
  })

  it('writes a standalone private index and leaves .git/sharedindex.* untouched on warm snapshots in a configless split-index repository', async () => {
    const { cwd, command, workspace } = await initRepo()
    git(cwd, 'update-index', '--split-index')
    const sharedBefore = (await readdir(join(cwd, '.git'))).filter(name => name.startsWith('sharedindex.')).sort()
    expect(sharedBefore).toHaveLength(1)
    const sharedPath = join(cwd, '.git', sharedBefore[0]!)

    const first = await snapshotTree(command, workspace, signal)
    assert.isNotNull(first)
    const dir = indexDir(workspace)
    const privateIndex = join(dir, 'index')
    const sharedRef = await command.run(['rev-parse', '--shared-index-path'], {
      cwd, env: { ...workspace.env, GIT_INDEX_FILE: privateIndex }, signal,
    })
    expect(sharedRef.exitCode).toBe(0)
    expect(sharedRef.stdout.trim()).toBe('')
    const sharedMtimeAfterCold = (await stat(sharedPath, { bigint: true })).mtimeNs

    await writeFile(join(cwd, 'extra.txt'), 'extra\n')
    const second = await snapshotTree(command, workspace, signal)
    assert.isNotNull(second)
    expect(indexDir(workspace)).toBe(dir)
    expect(await treeBlob(command, workspace, second, 'extra.txt', signal)).not.toBeNull()

    expect(await snapshotTree(command, workspace, signal)).toBe(second)
    expect(indexDir(workspace)).toBe(dir)

    const sharedAfter = (await readdir(join(cwd, '.git'))).filter(name => name.startsWith('sharedindex.')).sort()
    expect(sharedAfter).toEqual(sharedBefore)
    expect((await stat(sharedPath, { bigint: true })).mtimeNs).toBe(sharedMtimeAfterCold)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('does not treat permission stderr on ls-files as clean', async () => {
    const { cwd, command, workspace } = await initRepo()
    await snapshotAsNative(command, workspace)
    const dirBefore = indexDir(workspace)
    const lockedDir = join(cwd, 'locked')
    await mkdir(lockedDir)
    await writeFile(join(lockedDir, 'secret.txt'), 'secret\n')
    await chmod(lockedDir, 0o000)
    cleanups.push(() => chmod(lockedDir, 0o755))

    const run = vi.spyOn(command, 'run')
    expect(await snapshotTree(command, workspace, signal)).toMatch(/^[0-9a-f]{40,64}$/)
    expect(run.mock.calls.some(([args]) => args.includes('write-tree'))).toBe(true)
    expect(indexDir(workspace)).not.toBe(dirBefore)

    // Once the directory is readable again, its file is captured on the next snapshot.
    await chmod(lockedDir, 0o755)
    const unlocked = await snapshotAsNative(command, workspace)
    expect(await treeBlob(command, workspace, unlocked, 'locked/secret.txt', signal)).not.toBeNull()
  })

  it('rebuilds instead of reusing on malformed, truncated, stderr, or failing warm inspections, and cleans up on cancellation', async () => {
    const { command, workspace } = await initRepo()
    const first = await snapshotTree(command, workspace, signal)
    assert.isNotNull(first)
    const okResult = { stdout: '', stderr: '', exitCode: 0, truncated: false }
    const realRun = command.run.bind(command)

    for (const faulty of [
      { target: 'diff-files', result: { ...okResult, exitCode: 1 } },
      { target: 'diff-files', result: { ...okResult, truncated: true } },
      { target: 'diff-files', result: { ...okResult, stderr: 'warning: permission denied' } },
      { target: 'diff-files', result: { ...okResult, stdout: 'tracked.txt' } },
      { target: 'diff-files', result: { ...okResult, stdout: 'bad\uFFFDname\0' } },
      { target: 'ls-files', result: { ...okResult, exitCode: 1 } },
      { target: 'ls-files', result: { ...okResult, truncated: true } },
      { target: 'ls-files', result: { ...okResult, stderr: 'warning: permission denied' } },
    ]) {
      const dir = indexDir(workspace)
      let injected = false
      const spy = vi.spyOn(command, 'run').mockImplementation((args, options) => {
        if (!injected && args[0] === faulty.target) {
          injected = true
          return Promise.resolve(faulty.result)
        }
        return realRun(args, options)
      })
      expect(await snapshotTree(command, workspace, signal)).toBe(first)
      spy.mockRestore()
      expect(indexDir(workspace)).not.toBe(dir)
    }

    // Cancellation during warm inspection propagates and deletes the retained private index directory.
    const dirBeforeAbort = indexDir(workspace)
    const controller = new AbortController()
    vi.spyOn(command, 'run').mockImplementation((args, options) => {
      if (args[0] === 'diff-files') {
        controller.abort()
        return Promise.reject(new Error('aborted'))
      }
      return realRun(args, options)
    })
    await expect(snapshotTree(command, workspace, controller.signal)).rejects.toThrow()
    expect(workspace.privateIndex).toBeUndefined()
    await expect(stat(dirBeforeAbort)).rejects.toThrow()
  })

  it('reuses an empty unborn repository and skips retention if the private index file was not written', async () => {
    const cwd = await scratchDir('dsh-git-empty-unborn-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    const { git: command } = await runner()
    const workspace = await locateGitWorkspace(command, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    assert.isNotNull(workspace)
    const emptyTree = await snapshotTree(command, workspace, signal)
    assert.isNotNull(emptyTree)
    expect(await snapshotTree(command, workspace, signal)).toBe(emptyTree)

    // When git produces a tree without creating the private index file, do not retain a broken entry.
    const okResult = { stdout: '', stderr: '', exitCode: 0, truncated: false }
    vi.spyOn(command, 'run').mockImplementation((args) => {
      if (args[0] === 'config') return Promise.resolve({ ...okResult, exitCode: 1 })
      if (args.includes('write-tree')) return Promise.resolve({ ...okResult, stdout: `${emptyTree}\n` })
      return Promise.resolve(okResult)
    })
    workspace.privateIndex = undefined
    expect(await snapshotTree(command, workspace, signal)).toBe(emptyTree)
    expect(workspace.privateIndex).toBeUndefined()
  })

  it('stages warm updates with --pathspec-from-file=- across edits, deletions, special filenames, D/F replacements, and nested repos', async () => {
    const { cwd, command, workspace } = await initRepo({
      'tracked.txt': 'v1\n',
      'delete-me.txt': 'gone\n',
      'a1.txt': 'plain\n',
      df: 'file\n',
    })
    await snapshotAsNative(command, workspace)
    const dir = indexDir(workspace)

    async function warmScoped(): Promise<string> {
      const run = vi.spyOn(command, 'run')
      const tree = await snapshotAsNative(command, workspace)
      const addCalls = run.mock.calls.filter(([args]) => args.includes('add'))
      expect(addCalls).toHaveLength(1)
      expect(addCalls[0]![0]).toEqual(expect.arrayContaining(['--literal-pathspecs', '--pathspec-from-file=-', '--pathspec-file-nul']))
      expect(indexDir(workspace)).toBe(dir)
      run.mockRestore()
      return tree
    }

    // Modified file, deleted file, glob filename, and leading-colon filename on POSIX.
    await writeFile(join(cwd, 'tracked.txt'), 'v2\n')
    await unlink(join(cwd, 'delete-me.txt'))
    await writeFile(join(cwd, 'a[1].txt'), 'bracket\n')
    if (process.platform !== 'win32') await writeFile(join(cwd, ':colon.txt'), 'colon\n')
    const afterEdits = await warmScoped()
    expect(await treeBlob(command, workspace, afterEdits, 'delete-me.txt', signal)).toBeNull()
    expect(await treeBlob(command, workspace, afterEdits, 'a[1].txt', signal)).toMatchObject({ size: 8 })
    expect(await treeBlob(command, workspace, afterEdits, 'a1.txt', signal)).toMatchObject({ size: 6 })
    if (process.platform !== 'win32') {
      expect(await treeBlob(command, workspace, afterEdits, ':colon.txt', signal)).toMatchObject({ size: 6 })
    }

    // File -> directory replacement and directory -> file replacement.
    await unlink(join(cwd, 'df'))
    await mkdir(join(cwd, 'df'))
    await writeFile(join(cwd, 'df', 'inner.txt'), 'nested\n')
    const afterFileToDir = await warmScoped()
    expect(await treeBlob(command, workspace, afterFileToDir, 'df', signal)).toBeNull()
    expect(await treeBlob(command, workspace, afterFileToDir, 'df/inner.txt', signal)).toMatchObject({ size: 7 })

    await rm(join(cwd, 'df'), { recursive: true })
    await writeFile(join(cwd, 'df'), 'back\n')
    const afterDirToFile = await warmScoped()
    expect(await treeBlob(command, workspace, afterDirToFile, 'df/inner.txt', signal)).toBeNull()
    expect(await treeBlob(command, workspace, afterDirToFile, 'df', signal)).toMatchObject({ size: 5 })

    // Nested repository creation, new commit, and removal.
    const nested = join(cwd, 'nested')
    await mkdir(nested)
    git(nested, 'init', '-q', '-b', 'main')
    await writeFile(join(nested, 'f.txt'), 'n1\n')
    git(nested, 'add', '-A')
    git(nested, 'commit', '-q', '-m', 'n1')
    await warmScoped()

    await writeFile(join(nested, 'f.txt'), 'n2\n')
    git(nested, 'commit', '-q', '-am', 'n2')
    await warmScoped()

    await rm(nested, { recursive: true, force: true })
    await warmScoped()
  })

  it('falls back to full git add --all when excludes are active, keeping excluded files out of a file-to-dir replacement', async () => {
    const { cwd, command, workspace } = await initRepo({ holder: 'tracked-file\n' })
    workspace.excludes = ['holder/scratch']
    await snapshotTree(command, workspace, signal)
    const dir = indexDir(workspace)

    await unlink(join(cwd, 'holder'))
    await mkdir(join(cwd, 'holder', 'scratch'), { recursive: true })
    await writeFile(join(cwd, 'holder', 'keep.txt'), 'keep\n')
    await writeFile(join(cwd, 'holder', 'scratch', 'secret.txt'), 'excluded\n')

    const run = vi.spyOn(command, 'run')
    const tree = await snapshotTree(command, workspace, signal)
    assert.isNotNull(tree)
    const addCalls = run.mock.calls.filter(([args]) => args.includes('add'))
    expect(addCalls).toHaveLength(1)
    expect(addCalls[0]![0]).not.toContain('--pathspec-from-file=-')
    expect(addCalls[0]![0]).toContain(':(exclude,literal)holder/scratch')
    expect(indexDir(workspace)).toBe(dir)
    expect(await treeBlob(command, workspace, tree, 'holder/keep.txt', signal)).toMatchObject({ size: 5 })
    expect(await treeBlob(command, workspace, tree, 'holder/scratch/secret.txt', signal)).toBeNull()
  })

  it('falls back to full git add --all and retains the private index when scoped add fails on a vanished path', async () => {
    const { cwd, command, workspace } = await initRepo({ 'tracked.txt': 'v1\n' })
    await snapshotAsNative(command, workspace)
    const dir = indexDir(workspace)

    await writeFile(join(cwd, 'tracked.txt'), 'v2\n')
    await writeFile(join(cwd, 'vanish.txt'), 'temp\n')
    const realRun = command.run.bind(command)
    const run = vi.spyOn(command, 'run').mockImplementation(async (args, options) => {
      if (args.includes('--pathspec-from-file=-')) await unlink(join(cwd, 'vanish.txt'))
      return realRun(args, options)
    })

    const tree = await snapshotAsNative(command, workspace)
    const addCalls = run.mock.calls.filter(([args]) => args.includes('add'))
    expect(addCalls).toHaveLength(2)
    expect(addCalls[0]![0]).toContain('--pathspec-from-file=-')
    expect(addCalls[1]![0]).not.toContain('--pathspec-from-file=-')
    expect(await treeBlob(command, workspace, tree, 'tracked.txt', signal)).toMatchObject({ size: 3 })
    expect(await treeBlob(command, workspace, tree, 'vanish.txt', signal)).toBeNull()
    expect(indexDir(workspace)).toBe(dir)
  })

  it('uses scoped add up to 500 unique paths and falls back to full git add --all above 500', async () => {
    const command = new GitRunner(undefined as never, 'git', { timeoutMs: 1_000, outputMaxBytes: 1024 * 1024 })
    const root = await scratchDir('dsh-git-threshold-', cleanups)
    const missing = join(root, 'missing')
    const okResult = { stdout: '', stderr: '', exitCode: 0, truncated: false }
    const digest = createHash('sha256').update('').digest('hex')
    const sourceFingerprint = ['', '', digest].join('\0')
    const tree = 'a'.repeat(40)

    for (const [count, expectScoped] of [[500, true], [501, false]] as const) {
      const diffPaths = Array.from({ length: count }, (_, i) => `f-${i}.txt`)
      const run = vi.spyOn(command, 'run').mockImplementation((args) => {
        if (args[0] === 'config') return Promise.resolve({ ...okResult, exitCode: 1 })
        if (args[0] === 'diff-files') return Promise.resolve({ ...okResult, stdout: `${diffPaths.join('\0')}\0` })
        if (args[0] === 'ls-files') return Promise.resolve({ ...okResult, stdout: 'f-0.txt\0' })
        if (args.includes('write-tree')) return Promise.resolve({ ...okResult, stdout: `${tree}\n` })
        return Promise.resolve(okResult)
      })
      const workspace: GitWorkspace = {
        root,
        gitDir: missing,
        excludePath: missing,
        scratch: root,
        env: {},
        excludes: [],
        privateIndex: { directory: missing, indexFingerprint: '', sourceFingerprint, tree: '0'.repeat(40) },
      }
      expect(await snapshotTree(command, workspace, signal)).toBe(tree)
      const addCalls = run.mock.calls.filter(([args]) => args.includes('add'))
      expect(addCalls).toHaveLength(1)
      expect(addCalls[0]![0].includes('--pathspec-from-file=-')).toBe(expectScoped)
      if (expectScoped) expect(addCalls[0]![1].stdin).toBe(`${diffPaths.join('\0')}\0`)
      run.mockRestore()
    }
  })
})

describe('repository edge cases', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('snapshots past an unreadable file', async () => {
    const cwd = await scratchDir('dsh-git-unreadable-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'ok.txt'), 'ok\n')
    await writeFile(join(cwd, 'locked.txt'), 'locked\n')
    await chmod(join(cwd, 'locked.txt'), 0o000)
    cleanups.push(() => chmod(join(cwd, 'locked.txt'), 0o644))
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('dsh-git-store-', cleanups))
    const workspace = (await locateGitWorkspace(runnerGit, cwd, store, signal))!
    expect(await snapshotTree(runnerGit, workspace, signal)).toMatch(/^[0-9a-f]{40,64}$/)
    expect(workspace.privateIndex).toBeUndefined()
  })

  it('refuses an index that exists but cannot be copied instead of starting from an empty one', async () => {
    const cwd = await scratchDir('dsh-git-bad-index-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await mkdir(join(cwd, '.git', 'index'))
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('dsh-git-store-', cleanups))
    const workspace = (await locateGitWorkspace(runnerGit, cwd, store, signal))!
    await expect(snapshotTree(runnerGit, workspace, signal)).rejects.toThrow()
  })

  it('reports a repository git cannot read instead of treating it as absent', async () => {
    const cwd = await scratchDir('dsh-git-unsupported-', cleanups)
    git(cwd, 'init', '-q')
    const config = join(cwd, '.git', 'config')
    const original = await readFile(config, 'utf8')
    await writeFile(config, original.replace(/repositoryformatversion = \d+/, 'repositoryformatversion = 99'))
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('dsh-git-store-', cleanups))
    await expect(locateGitWorkspace(runnerGit, cwd, store, signal)).rejects.toThrow('git rev-parse failed')
    await writeFile(config, original)
    const blocked = join(cwd, 'store-file')
    await writeFile(blocked, 'not a directory')
    await expect(locateGitWorkspace(runnerGit, cwd, objectsIn(blocked), signal)).rejects.toThrow()
  })
})

describe('treeBlob and blobText', () => {
  it('locates a blob by its literal path, sizes it, reads it, and reports trees and missing paths as null', async () => {
    const cwd = await scratchDir('dsh-git-blob-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await mkdir(join(cwd, 'dir'))
    await writeFile(join(cwd, 'dir', 'inner.txt'), 'inner\n')
    await writeFile(join(cwd, 'a[1].txt'), 'bracket\n')
    await writeFile(join(cwd, 'a1.txt'), 'plain\n')
    const { git: runnerGit } = await runner()
    const workspace = await locateGitWorkspace(runnerGit, cwd, objectsIn(await scratchDir('dsh-git-store-', cleanups)), signal)
    if (workspace === null) throw new Error('repository not located')
    const tree = await snapshotTree(runnerGit, workspace, signal)
    assert.isNotNull(tree)
    const bracket = await treeBlob(runnerGit, workspace, tree, 'a[1].txt', signal)
    expect(bracket).toEqual({ oid: git(cwd, 'hash-object', 'a[1].txt').trim(), size: 8 })
    expect(await blobText(runnerGit, workspace, bracket!.oid, 64, signal)).toBe('bracket\n')
    expect(await treeBlob(runnerGit, workspace, tree, 'dir', signal)).toBeNull()
    expect(await treeBlob(runnerGit, workspace, tree, 'missing.txt', signal)).toBeNull()
    expect(await treeBlob(runnerGit, workspace, tree, 'dir/inner.txt', signal)).toMatchObject({ size: 6 })
  })
})

describe('TurnRecorder', () => {
  it('stays silent when disposed while git work is pending, and warns on failures otherwise', async () => {
    const cwd = await scratchDir('dsh-recorder-', cleanups)
    const { ctx, git: runnerGit } = await runner()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('recorder'), meta: { cwd } })
    const warnings: string[] = []
    let release!: (runner: GitRunner | null) => void
    const gate = new Promise<GitRunner | null>((resolve) => { release = resolve })
    const tempRoot = await scratchDir('dsh-git-store-', cleanups)
    const env = { git: gate, tempRoot, maxFiles: 10, maxFileBytes: 1024, diffTimeoutMs: 100, warn: (m: string) => { warnings.push(m) } }
    const disposed = new TurnRecorder(session, cwd, env)
    disposed.start(1)
    await new Promise(resolve => setTimeout(resolve, 5))
    const disposal = disposed.dispose()
    release(runnerGit)
    await disposal
    disposed.start(2)
    await disposed.settled()
    expect(warnings).toEqual([])
    expect(disposed.summary(1)).toBeUndefined()

    const { git: missing } = await runner(undefined, '/nonexistent/git-binary')
    const failing = new TurnRecorder(session, cwd, { ...env, git: Promise.resolve(missing) })
    failing.start(1)
    await failing.settled()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('workspace-changes:')
  })

  it('removes its snapshot objects on disposal and never creates them outside a repository', async () => {
    const tempRoot = await scratchDir('dsh-git-store-', cleanups)
    const { ctx, git: runnerGit } = await runner()
    const env = {
      git: Promise.resolve(runnerGit), tempRoot, maxFiles: 10, maxFileBytes: 1024, diffTimeoutMs: 100,
      warn: (m: string) => { throw new Error(m) },
    }
    const plain = new TurnRecorder(await createLiveSession(ctx, { id: brandString<SessionId>('plain'), meta: { cwd: tempRoot } }), tempRoot, env)
    plain.start(1)
    await plain.settled()
    await plain.dispose()
    const cwd = await scratchDir('dsh-recorder-repo-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    const repo = new TurnRecorder(await createLiveSession(ctx, { id: brandString<SessionId>('repo'), meta: { cwd } }), cwd, env)
    repo.start(1)
    await repo.settled()
    const [objects, ...others] = (await readdir(tempRoot)).filter(entry => entry.startsWith('dsh-workspace-changes-'))
    expect(others).toEqual([])
    expect(objects).toBeDefined()
    await repo.dispose()
    expect(await readdir(tempRoot)).toEqual([])
  })

  it('keeps its own directory out of the snapshots when the temporary root lies inside the work tree', async () => {
    const cwd = await scratchDir('dsh-recorder-tmp-in-tree-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'tracked.txt'), 'one\n')
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'init')
    const tempRoot = join(cwd, 'tmp')
    await mkdir(tempRoot)
    const { ctx, git: runnerGit } = await runner()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('tmp-in-tree'), meta: { cwd } })
    const env = {
      git: Promise.resolve(runnerGit), tempRoot, maxFiles: 10, maxFileBytes: 1024, diffTimeoutMs: 100,
      warn: (m: string) => { throw new Error(m) },
    }
    const recorder = new TurnRecorder(session, cwd, env)
    startTurn(session, 1)
    recorder.start(1)
    await recorder.settled()
    await writeFile(join(cwd, 'tracked.txt'), 'one\ntwo\n')
    recorder.observe(toolCall(session, 1, 'bash', { command: 'x' }))
    await recorder.stopping(1)
    const announced = session.snapshotEvents().find(event => event.type === 'workspace/changes')
    expect(recorder.summary(announced!.seq)?.files.map(file => file.display)).toEqual(['tracked.txt'])
    await recorder.dispose()
  })
})
