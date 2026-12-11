/**
 * Project skill roots of a lookup that names a non-local execution host are discovered in one batched RPC through
 * `ctx.execHosts.define()`; host-installed roots stay on the local host. Real daemon tests verify the discovery
 * function is self-contained and executes in a single RPC; in-process execution host tests cover error, bound, and
 * cancellation paths.
 */
import * as fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ExecHostRegistry, {
  ExecHostError,
  type ExecHostContext,
  type ExecHostContextFiles,
  type ExecHostDefineOptions,
  type ExecHostFunction,
  type ExecHostHandlers,
  type ExecHostRunner,
  type ExecHostSandbox,
  type ExecHostValue,
} from '@deepseek-ai/dsh-exec-host'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'
import SkillRegistry, { SkillError } from '@deepseek-ai/dsh-skill'
import type { ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import { fileOperation, fileOperationError, fileOperations } from '@deepseek-ai/dsh-util-file-operations'
import * as SkillFileSystem from '../src/index.ts'

/** Every temp dir created by this file, removed after each test. */
const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-skill-exec-host-')))
  tempDirs.push(dir)
  return dir
}

async function writeSkill(root: string, name: string, description: string, body: string): Promise<void> {
  await mkdir(join(root, name, 'references'), { recursive: true })
  await writeFile(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`)
}

async function writeFlatSkill(root: string, name: string, description: string, body: string): Promise<void> {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, `${name}.md`), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`)
}

/** Two checkouts with an identically named project skill, and one skill installed on the host. */
async function checkouts(): Promise<{ home: string; local: string; workspace: string }> {
  const dir = await tempDir()
  const home = join(dir, 'home')
  const local = join(dir, 'local')
  const workspace = join(dir, 'workspace')
  for (const [checkout, label] of [[local, 'Local'], [workspace, 'ExecHost']] as const) {
    await mkdir(join(checkout, '.git'), { recursive: true })
    await mkdir(join(checkout, 'sub'))
    await writeSkill(join(checkout, '.agents/skills'), 'project-skill', `${label} project skill`, `${label} body.`)
  }
  await writeSkill(join(home, '.agents/skills'), 'installed-skill', 'Installed on the host', 'Installed body.')
  return { home, local, workspace }
}

async function setup(home: string, execHosts: boolean): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SkillRegistry)
  if (execHosts) {
    await ctx.plugin(ExecHostRegistry, {
      maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
    })
    const registry = ctx.get('execHosts')!
    ctx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
      },
    }))
  }
  await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: true })
  return ctx
}

const unconfinedSandbox: ExecHostSandbox = {
  mode: 'danger-full-access',
  enforcement: 'none',
  workspaceRoot: process.cwd(),
  additionalWritableRoots: [],
  canWrite: () => Promise.resolve(true),
}

interface InProcessExecHostOptions {
  readonly cwd: string
  readonly fs?: typeof fsPromises
  readonly omitStatSize?: boolean
  readonly maxMessageBytes?: number
  readonly fail?: Error
  readonly onRun?: (signal: AbortSignal) => void
  readonly afterRun?: () => void
}

function createInProcessExecHosts(settings: InProcessExecHostOptions): {
  readonly service: Pick<ExecHostRegistry, 'define' | 'handle' | 'limits'>
  readonly calls: () => number
} {
  let runCount = 0
  const maxMessageBytes = settings.maxMessageBytes ?? 1024 * 1024
  const define = <A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>(
    fn: ExecHostFunction<A, NoInfer<H>>,
    options: ExecHostDefineOptions<T, H>,
  ): ExecHostRunner<A, T> =>
    async (_handle, args, { signal }) => {
      runCount += 1
      settings.onRun?.(signal)
      signal.throwIfAborted()
      if (settings.fail !== undefined) throw settings.fail
      const hostFs = settings.fs ?? fsPromises
      const sharedFiles = fileOperations(async (request, callSignal) => {
        try {
          return await fileOperation(request, {
            fs: hostFs,
            path,
            platform: process.platform,
            cwd: settings.cwd,
            signal: callSignal === undefined ? signal : AbortSignal.any([signal, callSignal]),
            limits: { maxMessageBytes },
            sandbox: unconfinedSandbox,
          })
        } catch (error) {
          throw fileOperationError(error)
        }
      }, {
        keyOf: real => real,
        pathOf: target => target.targetKey,
        cwd: settings.cwd,
        basisMaxBytes: Math.max(0, Math.floor((maxMessageBytes - 4096) / 2)),
      })
      const files: ExecHostContextFiles = {
        ...sharedFiles,
        async stat(target, callSignal) {
          const info = await sharedFiles.stat(target, callSignal)
          if (info === undefined || settings.omitStatSize !== true) return info
          return { version: info.version, type: info.type }
        },
        async streamText(target, callSignal) {
          const text = await sharedFiles.readText(target, callSignal)
          return (async function* () { yield await Promise.resolve(text) })()
        },
      }
      const env: ExecHostContext<H> = {
        fs: hostFs,
        files,
        path,
        cwd: settings.cwd,
        platform: process.platform,
        signal,
        limits: { maxMessageBytes },
        sandbox: unconfinedSandbox,
        exec: () => Promise.reject(new Error('exec unused in skill discovery')),
        origin: {} as ExecHostContext<H>['origin'],
      }
      let value: unknown
      try {
        value = await fn(structuredClone(args), env)
      } catch (error) {
        if (signal.aborted) throw error
        const { name, message, code } = error as Error & { code?: unknown }
        throw new ExecHostError(message, 'EXEC_HOST_RUN_FAILED', {
          remote: typeof code === 'string' ? { name, message, code } : { name, message },
        })
      }
      const parsed = options.result.parse(structuredClone(value))
      settings.afterRun?.()
      return parsed
    }

  return {
    service: {
      define,
      handle: (value: string) => value as ReturnType<ExecHostRegistry['handle']>,
      limits: { maxMessageBytes },
    },
    calls: () => runCount,
  }
}

class CountingExecHostRegistry extends ExecHostRegistry {
  rpcCount = 0
  readonly requests: unknown[] = []

  override define<A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>(
    fn: ExecHostFunction<A, NoInfer<H>>,
    options: ExecHostDefineOptions<T, H>,
  ): ExecHostRunner<A, T> {
    const runner = super.define(fn, options)
    return (handle, args, callOptions) => {
      this.rpcCount += 1
      this.requests.push(args)
      return runner(handle, args, callOptions)
    }
  }
}

/** A provider over one in-process daemon whose handshake reports `home` and `platform` as the remote ones. */
async function countingSetup(home: string, remote: { home: string; platform?: string }): Promise<{
  ctx: Context
  registry: CountingExecHostRegistry
}> {
  const ctx = new Context()
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(CountingExecHostRegistry, {
    maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8,
    cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  const registry = ctx.get('execHosts') as CountingExecHostRegistry
  ctx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  }))
  // The in-process daemon would report this machine's home and platform.
  const capabilities = registry.capabilities.bind(registry)
  vi.spyOn(registry, 'capabilities').mockImplementation(async (handle, options) => ({ ...await capabilities(handle, options), ...remote }))
  await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: true })
  return { ctx, registry }
}

function withFsError(
  method: 'readdir' | 'stat' | 'readFile',
  fail: (path: string) => unknown,
): typeof fsPromises {
  const base: typeof fsPromises = { ...fsPromises }
  if (method === 'readdir') {
    const orig = fsPromises.readdir
    Object.defineProperty(base, 'readdir', {
      value: async (...args: Parameters<typeof fsPromises.readdir>): Promise<Awaited<ReturnType<typeof fsPromises.readdir>>> => {
        const thrown = fail(typeof args[0] === 'string' ? args[0] : '')
        if (thrown !== undefined) throw thrown
        return await orig(...args)
      },
    })
  } else if (method === 'stat') {
    const orig = fsPromises.stat
    Object.defineProperty(base, 'stat', {
      value: async (...args: Parameters<typeof fsPromises.stat>): Promise<Awaited<ReturnType<typeof fsPromises.stat>>> => {
        const thrown = fail(typeof args[0] === 'string' ? args[0] : '')
        if (thrown !== undefined) throw thrown
        return await orig(...args)
      },
    })
  } else {
    const orig = fsPromises.readFile
    Object.defineProperty(base, 'readFile', {
      value: async (...args: Parameters<typeof fsPromises.readFile>): Promise<Awaited<ReturnType<typeof fsPromises.readFile>>> => {
        const thrown = fail(typeof args[0] === 'string' ? args[0] : '')
        if (thrown !== undefined) throw thrown
        return await orig(...args)
      },
    })
  }
  return base
}

async function setupInProcess(home: string, settings: InProcessExecHostOptions): Promise<{
  readonly ctx: Context
  readonly calls: () => number
}> {
  const ctx = new Context()
  await ctx.plugin(SkillRegistry)
  const { service, calls } = createInProcessExecHosts(settings)
  ctx.provide('execHosts', service as ExecHostRegistry)
  await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false })
  return { ctx, calls }
}

/** Upper bound on the `list` operation's unit budget for one directory entry so budget tests pass `listDir` on any OS path length. */
function listUnitsForEntries(entries: readonly { name: string; fullPath: string }[]): number {
  return entries.reduce((sum, entry) => sum + entry.name.length + entry.fullPath.length * 2 + 96, 0)
}

describe('skill roots in a non-local execution host', () => {
  it('reads project skills, bodies, and resource bases in the execution host and installed skills on the local host', async () => {
    const { home, local, workspace } = await checkouts()
    const ctx = await setup(home, true)
    try {
      const lookup = { cwd: join(workspace, 'sub'), host: 'build' }
      const skills = await ctx.skills.list(lookup)
      expect(skills.map(skill => [skill.name, skill.description, skill.source])).toEqual([
        ['installed-skill', 'Installed on the host', 'user-agents'],
        ['project-skill', 'ExecHost project skill', 'project-agents'],
      ])
      expect(skills.find(skill => skill.name === 'project-skill')?.path).toBe(join(workspace, '.agents/skills/project-skill/SKILL.md'))
      expect(await ctx.skills.get('project-skill', lookup)).toMatchObject({
        content: 'ExecHost body.',
        resourceBase: { kind: 'directory', path: join(workspace, '.agents/skills/project-skill'), host: 'build' },
      })
      expect((await ctx.skills.get('installed-skill', lookup))?.content).toBe('Installed body.')
      expect((await ctx.skills.get('installed-skill', lookup))?.resourceBase).toEqual({
        kind: 'directory', path: join(home, '.agents/skills/installed-skill'),
      })

      // Nothing watches the execution host, so the next lookup discovers a change made there.
      await writeSkill(join(workspace, '.dsh/skills'), 'added-skill', 'Added in the execution host', 'Added body.')
      expect((await ctx.skills.list(lookup)).map(skill => skill.name)).toEqual(['added-skill', 'installed-skill', 'project-skill'])

      expect((await ctx.skills.list({ cwd: local })).map(skill => skill.description)).toEqual(['Installed on the host', 'Local project skill'])
      expect((await ctx.skills.get('project-skill', { cwd: local }))?.content).toBe('Local body.')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('replaces the roots of this machine with the execution host home roots while the model cannot switch hosts', async () => {
    const { home, workspace } = await checkouts()
    const remoteHome = join(await tempDir(), 'remote-home')
    await writeSkill(join(remoteHome, '.dsh/skills'), 'remote-user-skill', 'In the remote DSH home', 'Remote user body.')
    await writeSkill(join(remoteHome, '.dsh/skills/.system'), 'remote-system-skill', 'Remote system skill', 'System body.')
    await writeSkill(join(remoteHome, '.agents/skills'), 'remote-agents-skill', 'In the remote agents home', 'Remote agents body.')
    const { ctx, registry } = await countingSetup(home, { home: remoteHome })
    try {
      const hostSwitch: { allowHostSwitch: ExecHostPolicyService['allowHostSwitch'] } = { allowHostSwitch: false }
      ctx.provide('execHostPolicy', hostSwitch)
      const lookup = { cwd: workspace, host: 'build' }
      const listed = async () => (await ctx.skills.list(lookup)).map(skill => [skill.name, skill.source])
      expect(await listed()).toEqual([
        ['project-skill', 'project-agents'],
        ['remote-agents-skill', 'user-agents'],
        ['remote-user-skill', 'user-dsh'],
      ])
      expect(await ctx.skills.get('remote-user-skill', lookup)).toMatchObject({
        content: 'Remote user body.',
        resourceBase: { kind: 'directory', path: join(remoteHome, '.dsh/skills/remote-user-skill'), host: 'build' },
      })
      expect(await ctx.skills.get('installed-skill', lookup)).toBeUndefined()
      // The home roots ride the project discovery run.
      expect(registry.requests.at(-1)).toEqual({
        projectCwd: workspace,
        roots: [
          { source: 'user-dsh', path: join(remoteHome, '.dsh', 'skills'), skipSystem: true },
          { source: 'user-agents', path: join(remoteHome, '.agents', 'skills') },
        ],
      })
      const runs = registry.rpcCount
      await listed()
      expect(registry.rpcCount).toBe(runs + 1)

      // While the model can switch hosts, installed skills stay on this machine and the home roots stay unread.
      hostSwitch.allowHostSwitch = true
      expect(await listed()).toEqual([['installed-skill', 'user-agents'], ['project-skill', 'project-agents']])
      expect(registry.requests.at(-1)).toEqual({ projectCwd: workspace })
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it.each([
    ['win32', 'C:\\Users\\builder', ['C:\\Users\\builder\\.dsh\\skills', 'C:\\Users\\builder\\.agents\\skills']],
    ['linux', '/home/builder', ['/home/builder/.dsh/skills', '/home/builder/.agents/skills']],
  ] as const)('joins the home roots of a %s execution host with its own separators', async (platform, remoteHome, paths) => {
    const { home, workspace } = await checkouts()
    const { ctx, registry } = await countingSetup(home, { home: remoteHome, platform })
    try {
      ctx.provide('execHostPolicy', { allowHostSwitch: false } satisfies Pick<ExecHostPolicyService, 'allowHostSwitch'>)
      await ctx.skills.list({ cwd: workspace, host: 'build' })
      expect(registry.requests.at(-1)).toMatchObject({
        roots: [{ source: 'user-dsh', path: paths[0] }, { source: 'user-agents', path: paths[1] }],
      })
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('batches execution host project root discovery and reading multiple skills into exactly 1 execution host RPC', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const workspace = join(dir, 'workspace')
    const external = join(dir, 'external-skill')
    await mkdir(join(workspace, '.git'), { recursive: true })
    await mkdir(join(workspace, 'deep/nested/sub'), { recursive: true })

    await writeSkill(join(workspace, '.dsh/skills'), 'dsh-one', 'DSH skill one', 'Body 1.')
    await writeSkill(join(workspace, '.dsh/skills'), 'shared-name', 'DSH wins over agents', 'DSH body.')
    await writeFlatSkill(join(workspace, '.dsh/skills'), 'flat-dsh', 'Flat DSH skill', 'Flat body.')
    await writeSkill(join(workspace, '.agents/skills'), 'agents-one', 'Agents skill one', 'Body A1.')
    await writeSkill(join(workspace, '.agents/skills'), 'shared-name', 'Agents loses to DSH', 'Agents body.')
    await writeSkill(join(workspace, '.agents/skills'), 'agents-two', 'Agents skill two', 'Body A2.')

    // Symlinked skill directory inside .dsh/skills.
    await mkdir(external, { recursive: true })
    await writeFile(join(external, 'SKILL.md'), '---\nname: linked-skill\ndescription: Linked directory skill\n---\n\nLinked body.\n')
    await symlink(external, join(workspace, '.dsh/skills/linked-skill'))

    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(CountingExecHostRegistry, {
      maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
    })
    const registry = ctx.get('execHosts') as CountingExecHostRegistry
    ctx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
      },
    }))
    await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: true })
    try {
      const lookup = { cwd: join(workspace, 'deep/nested/sub'), host: 'build' }
      const skills = await ctx.skills.list(lookup)

      expect(registry.rpcCount).toBe(1)
      expect(skills.map(s => [s.name, s.source, s.description])).toEqual([
        ['agents-one', 'project-agents', 'Agents skill one'],
        ['agents-two', 'project-agents', 'Agents skill two'],
        ['dsh-one', 'project-dsh', 'DSH skill one'],
        ['flat-dsh', 'project-dsh', 'Flat DSH skill'],
        ['linked-skill', 'project-dsh', 'Linked directory skill'],
        ['shared-name', 'project-dsh', 'DSH wins over agents'],
      ])
      const linked = skills.find(s => s.name === 'linked-skill')
      expect(linked?.path).toBe(join(external, 'SKILL.md'))
      expect(linked?.resourceBase).toEqual({ kind: 'directory', path: join(workspace, '.dsh/skills/linked-skill'), host: 'build' })
      expect((await ctx.skills.get('linked-skill', lookup))?.content).toBe('Linked body.')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('reports the project roots of an execution host without a registry as skipped and keeps installed skills', async () => {
    const { home, workspace } = await checkouts()
    const ctx = await setup(home, false)
    const warn = vi.spyOn(ctx.logger, 'warn')
    try {
      const snapshot = await ctx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(snapshot.skills.map(skill => skill.name)).toEqual(['installed-skill'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`skill root "${join(workspace, '.agents/skills')}" in execution host "build" skipped: execution host "build" is unavailable`))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('fails get() when the execHosts service unloads after list()', async () => {
    const { home, workspace } = await checkouts()
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const execHostFiber = await ctx.plugin(ExecHostRegistry, {
      maxFrameBytes: 64 * 1024, maxMessageBytes: 1024 * 1024, maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
    })
    const registry = ctx.get('execHosts')!
    ctx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
      },
    }))
    const provider = new SkillFileSystem.FileSystemSkillProvider(
      ctx,
      { invalidate: () => {}, signal: new AbortController().signal },
      { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false },
    )
    try {
      const lookup = { cwd: join(workspace, 'sub'), host: 'build' }
      const listed = await provider.list(lookup)
      const candidates = Array.isArray(listed) ? listed : listed.candidates
      const candidate = candidates.find(s => s.name === 'project-skill')
      expect(candidate).toBeDefined()

      await execHostFiber.dispose()
      await expect(provider.get(candidate!, lookup)).rejects.toThrow(SkillError)
    } finally {
      await provider.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('handles parity cases: missing dirs, invalid frontmatter, non-text files, symlinks, and non-skill entries', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const workspace = join(dir, 'workspace-no-git')
    await mkdir(workspace, { recursive: true })
    await writeSkill(join(home, '.agents/skills'), 'host-skill', 'Host skill', 'Host body.')

    // Empty checkout (no .git, no .dsh/skills, no .agents/skills).
    const { ctx: emptyCtx, calls: emptyCalls } = await setupInProcess(home, { cwd: workspace })
    try {
      const snapshot = await emptyCtx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(true)
      expect(snapshot.skills.map(s => s.name)).toEqual(['host-skill'])
      expect(emptyCalls()).toBe(1)
    } finally {
      await emptyCtx.fiber.dispose()
    }

    // Populate checkout with valid, invalid, binary, non-UTF-8, broken symlink, non-.md, dir-without-SKILL.md, and dir-named-SKILL.md.
    const dshSkills = join(workspace, '.dsh/skills')
    const agentsSkills = join(workspace, '.agents/skills')
    await writeSkill(dshSkills, 'valid-skill', 'Valid skill', 'Body.')
    await writeFlatSkill(dshSkills, 'flat-skill', 'Flat skill', 'Flat body.')
    await writeFile(join(dshSkills, 'notes.txt'), 'not a markdown file')
    await mkdir(join(dshSkills, 'empty-dir'), { recursive: true })
    await mkdir(join(dshSkills, 'skill-md-is-dir/SKILL.md'), { recursive: true })
    await symlink(join(dir, 'does-not-exist'), join(dshSkills, 'broken-link'))
    await mkdir(join(dshSkills, 'bad-frontmatter'), { recursive: true })
    await writeFile(join(dshSkills, 'bad-frontmatter/SKILL.md'), 'no frontmatter here')
    await mkdir(join(dshSkills, 'binary-skill'), { recursive: true })
    await writeFile(join(dshSkills, 'binary-skill/SKILL.md'), Buffer.from([0x2d, 0x2d, 0x2d, 0x00, 0x0a]))
    await mkdir(join(dshSkills, 'invalid-utf8-skill'), { recursive: true })
    await writeFile(join(dshSkills, 'invalid-utf8-skill/SKILL.md'), Buffer.from([0xff, 0xfe, 0xfd]))
    await writeSkill(agentsSkills, 'agents-skill', 'Agents skill', 'Agents body.')

    const { ctx, calls } = await setupInProcess(home, { cwd: workspace })
    const warn = vi.spyOn(ctx.logger, 'warn')
    try {
      const snapshot = await ctx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(true)
      expect(calls()).toBe(1)
      expect(snapshot.skills.map(s => s.name)).toEqual(['agents-skill', 'flat-skill', 'host-skill', 'valid-skill'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('missing YAML frontmatter'))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('binary file'))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('invalid UTF-8 text'))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('marks discovery incomplete when an execution host root is unreadable while keeping the other root and local host skills', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const workspace = join(dir, 'workspace')
    await mkdir(join(workspace, '.git'), { recursive: true })
    await writeSkill(join(workspace, '.dsh/skills'), 'dsh-skill', 'DSH skill', 'Body.')
    await writeSkill(join(workspace, '.agents/skills'), 'agents-skill', 'Agents skill', 'Body.')
    await writeSkill(join(home, '.agents/skills'), 'host-skill', 'Host skill', 'Host body.')

    const dshRoot = join(workspace, '.dsh/skills')
    const customFs = withFsError('readdir', target =>
      target === dshRoot ? Object.assign(new Error('permission denied'), { code: 'EACCES' }) : undefined,
    )

    const { ctx } = await setupInProcess(home, { cwd: workspace, fs: customFs })
    const warn = vi.spyOn(ctx.logger, 'warn')
    try {
      const snapshot = await ctx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(snapshot.skills.map(s => s.name)).toEqual(['agents-skill', 'host-skill'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`skill root "${dshRoot}" in execution host "build" skipped:`))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('permission denied'))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('marks discovery incomplete when the execution host RPC itself fails and keeps local host skills', async () => {
    const { home, workspace } = await checkouts()
    const { ctx } = await setupInProcess(home, {
      cwd: workspace,
      fail: new ExecHostError('daemon unreachable', 'EXEC_HOST_UNREACHABLE'),
    })
    const warn = vi.spyOn(ctx.logger, 'warn')
    try {
      const snapshot = await ctx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(snapshot.skills.map(s => s.name)).toEqual(['installed-skill'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('daemon unreachable'))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('handles entry stat/read errors, TOCTOU disappearance, non-Error throws, and message size bounds', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const workspace = join(dir, 'workspace')
    await mkdir(join(workspace, '.git'), { recursive: true })
    await writeSkill(join(workspace, '.dsh/skills'), 'vanishing', 'Vanishing', 'Body.')
    await writeSkill(join(workspace, '.dsh/skills'), 'surviving', 'Surviving', 'Body.')
    await writeSkill(join(workspace, '.agents/skills'), 'agents-ok', 'Agents OK', 'Body.')

    const vanishingFile = join(workspace, '.dsh/skills/vanishing/SKILL.md')

    // 1. TOCTOU disappearance on readFile skips silently; surviving skill still discovered.
    const toctouFs = withFsError('readFile', target =>
      target === vanishingFile ? Object.assign(new Error('gone'), { code: 'ENOENT' }) : undefined,
    )
    const { ctx: toctouCtx } = await setupInProcess(home, { cwd: workspace, fs: toctouFs })
    try {
      const snapshot = await toctouCtx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(true)
      expect(snapshot.skills.map(s => s.name)).toEqual(['agents-ok', 'surviving'])
    } finally {
      await toctouCtx.fiber.dispose()
    }

    // 2. Non-absent stat error on an entry fails that root; non-absent non-Error stat throw on SKILL.md fails that root.
    const entryStatErrFs = withFsError('stat', (target) => {
      if (target === join(workspace, '.dsh/skills/vanishing')) {
        return Object.assign(new Error('entry stat failed'), { code: 'EACCES' })
      }
      if (target === join(workspace, '.agents/skills/agents-ok/SKILL.md')) {
        return 'non-error stat failure'
      }
      return undefined
    })
    const { ctx: statErrCtx } = await setupInProcess(home, { cwd: workspace, fs: entryStatErrFs })
    const statWarn = vi.spyOn(statErrCtx.logger, 'warn')
    try {
      const snapshot = await statErrCtx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(statWarn).toHaveBeenCalledWith(expect.stringContaining('permission denied'))
      expect(statWarn).toHaveBeenCalledWith(expect.stringContaining('non-error stat failure'))
    } finally {
      await statErrCtx.fiber.dispose()
    }

    // 3. Non-absent readFile error fails that root.
    const readErrFs = withFsError('readFile', target =>
      target === vanishingFile ? Object.assign(new Error('read EIO'), { code: 'EIO' }) : undefined,
    )
    const { ctx: readErrCtx } = await setupInProcess(home, { cwd: workspace, fs: readErrFs })
    const readWarn = vi.spyOn(readErrCtx.logger, 'warn')
    try {
      const snapshot = await readErrCtx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(readWarn).toHaveBeenCalledWith(expect.stringContaining('read EIO'))
    } finally {
      await readErrCtx.fiber.dispose()
    }

    // 4. Single file exceeding remainingUnits fails that root at the pre-read size check (path-length independent).
    const sizeCheckWorkspace = join(dir, 'size-check-workspace')
    await mkdir(join(sizeCheckWorkspace, '.git'), { recursive: true })
    const oversizedPath = join(sizeCheckWorkspace, '.dsh/skills/oversized.md')
    const sizeCheckListUnits = listUnitsForEntries([{ name: 'oversized.md', fullPath: oversizedPath }])
    const sizeCheckMaxUnits = sizeCheckListUnits + 50
    await writeFlatSkill(join(sizeCheckWorkspace, '.dsh/skills'), 'oversized', 'Oversized', 'x'.repeat(sizeCheckMaxUnits + 100))
    const { ctx: fileTooLargeCtx } = await setupInProcess(home, {
      cwd: sizeCheckWorkspace,
      maxMessageBytes: 4096 + sizeCheckMaxUnits * 2,
    })
    const largeWarn = vi.spyOn(fileTooLargeCtx.logger, 'warn')
    try {
      const snapshot = await fileTooLargeCtx.skills.snapshot({ cwd: sizeCheckWorkspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(largeWarn).toHaveBeenCalledWith(expect.stringMatching(/exceeds the \d+-byte limit/))
    } finally {
      await fileTooLargeCtx.fiber.dispose()
    }

    // 5. Cumulative usedUnits exceeding maxUnits after reading (path + content + overhead pushes over admitEntry budget).
    const admitFileWorkspace = join(dir, 'admit-file-workspace')
    await mkdir(join(admitFileWorkspace, '.git'), { recursive: true })
    const tinySkillPath = join(admitFileWorkspace, '.dsh/skills/tiny.md')
    await writeFlatSkill(join(admitFileWorkspace, '.dsh/skills'), 'tiny', 'Tiny', 'Ok.')
    const admitFileListUnits = listUnitsForEntries([{ name: 'tiny.md', fullPath: tinySkillPath }])
    const admitFileMaxUnits = admitFileListUnits + 40
    const { ctx: totalTooLargeCtx } = await setupInProcess(home, {
      cwd: admitFileWorkspace,
      omitStatSize: true,
      maxMessageBytes: 4096 + admitFileMaxUnits * 2,
    })
    const totalWarn = vi.spyOn(totalTooLargeCtx.logger, 'warn')
    try {
      const snapshot = await totalTooLargeCtx.skills.snapshot({ cwd: admitFileWorkspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(totalWarn).toHaveBeenCalledWith(expect.stringContaining('skill discovery response exceeds'))
    } finally {
      await totalTooLargeCtx.fiber.dispose()
    }

    // 6. Failing root 1 rolls back usedUnits so root 2 still succeeds within the message budget.
    await writeSkill(join(workspace, '.dsh/skills'), 'z-oversized', 'Oversized', 'x'.repeat(2000))
    const rollbackListUnits = listUnitsForEntries([
      { name: 'surviving', fullPath: join(workspace, '.dsh/skills/surviving') },
      { name: 'vanishing', fullPath: join(workspace, '.dsh/skills/vanishing') },
      { name: 'z-oversized', fullPath: join(workspace, '.dsh/skills/z-oversized') },
    ])
    const rollbackMaxUnits = Math.max(rollbackListUnits + 400, 1500)
    const { ctx: rollbackCtx } = await setupInProcess(home, {
      cwd: workspace,
      maxMessageBytes: 4096 + rollbackMaxUnits * 2,
    })
    const rollbackWarn = vi.spyOn(rollbackCtx.logger, 'warn')
    try {
      const snapshot = await rollbackCtx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(snapshot.skills.map(s => s.name)).toEqual(['agents-ok'])
      expect(rollbackWarn).toHaveBeenCalledWith(expect.stringContaining(`skill root "${join(workspace, '.dsh/skills')}" in execution host "build" skipped:`))
    } finally {
      await rollbackCtx.fiber.dispose()
    }

    // 7. Warning entries also charge against the message budget and roll back so root 2 still succeeds.
    const warningWorkspace = join(dir, 'warning-workspace')
    await mkdir(join(warningWorkspace, '.git'), { recursive: true })
    await mkdir(join(warningWorkspace, '.dsh/skills'), { recursive: true })
    await writeSkill(join(warningWorkspace, '.agents/skills'), 'agents-ok', 'Agents OK', 'Body.')
    await Promise.all(Array.from({ length: 120 }, (_, i) =>
      writeFile(join(warningWorkspace, '.dsh/skills', `bin-${String(i).padStart(3, '0')}.md`), Buffer.from([0x2d, 0x00, 0x0a])),
    ))
    const { ctx: warnBudgetCtx } = await setupInProcess(home, { cwd: warningWorkspace, maxMessageBytes: 65_536 })
    const warnBudgetLog = vi.spyOn(warnBudgetCtx.logger, 'warn')
    try {
      const snapshot = await warnBudgetCtx.skills.snapshot({ cwd: warningWorkspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(snapshot.skills.map(s => s.name)).toEqual(['agents-ok'])
      expect(warnBudgetLog).toHaveBeenCalledWith(
        expect.stringMatching(/skill discovery response exceeds|larger than the execution host connection carries/),
      )
    } finally {
      await warnBudgetCtx.fiber.dispose()
    }

    // 8. Single tiny binary file whose warning text alone overflows maxUnits (cross-platform deterministic hit of admitEntry).
    const singleWarnWorkspace = join(dir, 'single-warn-workspace')
    await mkdir(join(singleWarnWorkspace, '.git'), { recursive: true })
    await mkdir(join(singleWarnWorkspace, '.dsh/skills'), { recursive: true })
    const tinyBinPath = join(singleWarnWorkspace, '.dsh/skills', 'tiny.md')
    await writeFile(tinyBinPath, Buffer.from([0x2d, 0x00, 0x0a]))
    const singleWarnListUnits = listUnitsForEntries([{ name: 'tiny.md', fullPath: tinyBinPath }])
    const singleWarnMaxUnits = singleWarnListUnits + 40
    const { ctx: singleWarnCtx } = await setupInProcess(home, {
      cwd: singleWarnWorkspace,
      maxMessageBytes: 4096 + singleWarnMaxUnits * 2,
    })
    const singleWarnLog = vi.spyOn(singleWarnCtx.logger, 'warn')
    try {
      const snapshot = await singleWarnCtx.skills.snapshot({ cwd: singleWarnWorkspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(singleWarnLog).toHaveBeenCalledWith(expect.stringContaining('skill discovery response exceeds'))
    } finally {
      await singleWarnCtx.fiber.dispose()
    }

    // 9. Entry whose stat is neither directory nor file (e.g. socket/FIFO) is ignored cross-platform.
    const specialEntry = join(workspace, '.dsh/skills/vanishing')
    const specialFs: typeof fsPromises = {
      ...fsPromises,
      stat: (async (target: Parameters<typeof fsPromises.stat>[0], options?: Parameters<typeof fsPromises.stat>[1]) => {
        if (String(target) === specialEntry) {
          return {
            isSymbolicLink: () => false,
            isDirectory: () => false,
            isFile: () => false,
            dev: 1n,
            ino: 1n,
            size: 0n,
            mtimeNs: 0n,
            ctimeNs: 0n,
            mode: 0o600n,
          } as Awaited<ReturnType<typeof fsPromises.stat>>
        }
        return await fsPromises.stat(target, options as never)
      }) as typeof fsPromises.stat,
    }
    const { ctx: specialCtx } = await setupInProcess(home, { cwd: workspace, fs: specialFs })
    try {
      const snapshot = await specialCtx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(true)
      expect(snapshot.skills.map(s => s.name)).toEqual(['agents-ok', 'surviving', 'z-oversized'])
    } finally {
      await specialCtx.fiber.dispose()
    }
  })

  it('bounds warning entries under a real daemon with maxMessageBytes = 65536 so sibling roots survive', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const workspace = join(dir, 'workspace')
    await mkdir(join(workspace, '.git'), { recursive: true })
    await mkdir(join(workspace, '.dsh/skills'), { recursive: true })
    await writeSkill(join(workspace, '.agents/skills'), 'agents-ok', 'Agents OK', 'Body.')
    await Promise.all(Array.from({ length: 85 }, (_, i) =>
      writeFile(join(workspace, '.dsh/skills', `bin-${String(i).padStart(3, '0')}.md`), Buffer.from([0x2d, 0x00, 0x0a])),
    ))

    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(ExecHostRegistry, {
      maxFrameBytes: 64 * 1024, maxMessageBytes: 64 * 1024, maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
    })
    const registry = ctx.get('execHosts')!
    ctx.effect(() => registry.register({ handle: registry.handle('build'), displayName: 'Build host' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
      },
    }))
    await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false })
    const warn = vi.spyOn(ctx.logger, 'warn')
    try {
      const snapshot = await ctx.skills.snapshot({ cwd: workspace, host: 'build' })
      expect(snapshot.complete).toBe(false)
      expect(snapshot.skills.map(s => s.name)).toEqual(['agents-ok'])
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/skill discovery response exceeds|larger than the execution host connection carries/),
      )
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  it('propagates cancellation before, during, and after the execution host RPC', async () => {
    const { home, workspace } = await checkouts()

    // 1. Pre-aborted signal.
    const { ctx: preCtx, calls: preCalls } = await setupInProcess(home, { cwd: workspace })
    try {
      const controller = new AbortController()
      controller.abort(new Error('cancelled before'))
      await expect(preCtx.skills.list({ cwd: workspace, host: 'build', signal: controller.signal }))
        .rejects.toThrow('cancelled before')
      expect(preCalls()).toBe(0)
    } finally {
      await preCtx.fiber.dispose()
    }

    // 2. Aborted during RPC.
    const duringController = new AbortController()
    const { ctx: duringCtx } = await setupInProcess(home, {
      cwd: workspace,
      onRun: () => { duringController.abort(new Error('cancelled during')) },
    })
    try {
      await expect(duringCtx.skills.list({ cwd: workspace, host: 'build', signal: duringController.signal }))
        .rejects.toThrow('cancelled during')
    } finally {
      await duringCtx.fiber.dispose()
    }

    // 3. Aborted immediately after RPC resolves.
    const afterController = new AbortController()
    const { ctx: afterCtx } = await setupInProcess(home, {
      cwd: workspace,
      afterRun: () => { afterController.abort(new Error('cancelled after')) },
    })
    try {
      await expect(afterCtx.skills.list({ cwd: workspace, host: 'build', signal: afterController.signal }))
        .rejects.toThrow('cancelled after')
    } finally {
      await afterCtx.fiber.dispose()
    }
  })
})
