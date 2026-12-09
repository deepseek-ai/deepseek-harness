/**
 * `glob` and `grep` calls that target a non-local exec host run ripgrep through `host.exec`. Each parity case runs the
 * same call on the same fixture tree locally and on the exec host and compares the results: ignore rules, regular
 * expressions, include filters, invalid patterns and output overflow. The in-process exec host lets coverage observe
 * the exec-host function; the daemon proves its source is self-contained and runs ripgrep through a real `exec`.
 */
import { spawn } from 'node:child_process'
import * as fsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import ExecHostRegistry, {
  ExecHostError, type ExecHostContext, type ExecHostDefineOptions, type ExecHostExecResult, type ExecHostFunction,
  type ExecHostHandlers, type ExecHostRunner, type ExecHostSandbox, type ExecHostValue,
} from '@deepseek-ai/dsh-exec-host'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'
import { HarnessError, type ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { type SpillLocator, SpillStore, type SaveTextSpill, type SpillRef } from '@deepseek-ai/dsh-spill'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeDefinitionFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { type ToolHostId, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as ToolFsSearch from '@deepseek-ai/dsh-tool-fs-search'

const buildHost = brandString<ToolHostId>('build-host')
const maxMessageBytes = 1024 * 1024
const rg = await ToolFsSearch.resolveRgPath()

type ExecHosts = Pick<ExecHostRegistry, 'define' | 'handle' | 'limits'>

/** The facts a daemon gives a run's code when no runner confines it. */
const unconfinedSandbox: ExecHostSandbox = {
  mode: 'danger-full-access',
  enforcement: 'none',
  workspaceRoot: process.cwd(),
  additionalWritableRoots: [],
  canWrite: () => Promise.resolve(true),
}

/** Settings of an in-process exec host; `truncated` reports every exec's standard output as cut. */
interface InProcess {
  readonly cwd?: string
  readonly ripgrep?: string | undefined
  readonly hostSignal?: AbortSignal
  readonly fail?: Error
  readonly truncated?: boolean
}

/** Run one program the way the daemon's `exec` does without input: standard input on the null device. */
function execHere(argv: readonly string[], cwd: string | undefined, truncated: boolean): Promise<ExecHostExecResult> {
  const [command, ...args] = argv
  return new Promise((resolve, reject) => {
    const child = spawn(command!, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const streams = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
    child.stdout.on('data', (chunk: Buffer) => { streams.stdout.push(chunk) })
    child.stderr.on('data', (chunk: Buffer) => { streams.stderr.push(chunk) })
    child.once('error', reject)
    child.once('close', (exitCode, signal) => {
      resolve({
        exitCode, signal, stdout: Buffer.concat(streams.stdout).toString('utf8'), stderr: Buffer.concat(streams.stderr).toString('utf8'),
        stdoutTruncated: truncated, stderrTruncated: false,
      })
    })
  })
}

/**
 * Runs each function in this process with the registry's failure classes; `host.cwd` is `cwd`, and `hostSignal`
 * replaces the run's signal to model a daemon that cancels a run on its own.
 */
function inProcess(settings: InProcess = {}): ExecHosts {
  const { cwd = dir, hostSignal, fail, truncated = false } = settings
  const ripgrep = 'ripgrep' in settings ? settings.ripgrep : rg
  const define = <A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>(
    fn: ExecHostFunction<A, NoInfer<H>>, options: ExecHostDefineOptions<T, H>,
  ): ExecHostRunner<A, T> =>
    async (_handle, args, { signal }) => {
      if (fail !== undefined) throw fail
      const host: ExecHostContext<H> = {
        fs: fsPromises, files: undefined as never, path, cwd, platform: process.platform,
        signal: hostSignal ?? signal, limits: { maxMessageBytes },
        sandbox: unconfinedSandbox, ...ripgrep === undefined ? {} : { ripgrep },
        exec: (argv, options) => execHere(argv, options?.cwd, truncated), origin: {} as ExecHostContext<H>['origin'],
      }
      let value: unknown
      try {
        value = await fn(structuredClone(args), host)
      } catch (error) {
        const { name, message, code } = error as Error & { code?: unknown }
        throw new ExecHostError(message, 'EXEC_HOST_RUN_FAILED', { remote: typeof code === 'string' ? { name, message, code } : { name, message } })
      }
      return options.result.parse(structuredClone(value))
    }
  return { define, handle: value => value as ReturnType<ExecHostRegistry['handle']>, limits: { maxMessageBytes } }
}

/** The exec-host registry with `buildHost` served by an in-process daemon, as one plugin that can reload. */
const DaemonExecHost = {
  name: 'daemon-exec-host',
  async apply(ctx: Context): Promise<void> { await daemon(ctx) },
}

/** Serve `buildHost` from an in-process daemon that runs this host's ripgrep; `messageBytes` bounds each message. */
async function daemon(ctx: Context, messageBytes = maxMessageBytes): Promise<void> {
  await ctx.plugin(ExecHostRegistry, {
    maxFrameBytes: Math.min(64 * 1024, messageBytes), maxMessageBytes: messageBytes, maxPending: 8,
    cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  const execHosts = ctx.get('execHosts')!
  ctx.effect(() => execHosts.register({ handle: execHosts.handle(buildHost), displayName: 'Build host' }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000, ripgrep: rg })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  }))
}

/** A recording spill backend. */
class FakeSpill extends SpillStore {
  saves: SaveTextSpill[] = []
  override saveText(input: SaveTextSpill): Promise<SpillRef> {
    this.saves.push(input)
    return Promise.resolve({ locator: brandString<SpillLocator>(`/spill/${input.suggestedName}`), bytes: input.content.length, retrievalHint: 'Read it.' })
  }
}

let dir: string

async function setup(
  execHosts: 'daemon' | { readonly daemon: number } | ExecHosts | undefined, config: Partial<ToolFsSearch.Config> = {},
): Promise<Context> {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(FakeSpill)
  if (execHosts === 'daemon') await daemon(ctx)
  else if (execHosts !== undefined && 'daemon' in execHosts) await daemon(ctx, execHosts.daemon)
  else if (execHosts !== undefined) ctx.provide('execHosts', execHosts as ExecHostRegistry)
  await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: false, ...config })
  return ctx
}

let counter = 0

function callLocal(ctx: Context, name: string, args: unknown, cwd = dir): Promise<ToolExecutionResult> {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal, callId: brandString<ToolCallId>(`local-${++counter}`), name, arguments: args,
    agent: ({ session: { header: { id: 'session-build-host', cwd } } }) as never,
  })
}

/** Call `name` the way a root offering it on `buildHost` does: through a derived entry that binds the host. */
function callOnExecHost(
  ctx: Context, name: string, args: unknown, options: { cwd?: string | null; signal?: AbortSignal } = {},
): Promise<ToolExecutionResult> {
  const tool = ctx.tools.get(name)!
  const cwd = options.cwd === undefined ? dir : options.cwd ?? undefined
  const resolveHost = () => ({ id: buildHost, ...cwd !== undefined ? { cwd } : {} })
  return executeDefinitionFixture(ctx, { ...tool, origin: tool, resolveHost }, {
    signal: options.signal ?? new AbortController().signal,
    callId: brandString<ToolCallId>(`exec-host-${++counter}`),
    name,
    arguments: args,
    agent: ({ session: { header: { id: 'session-build-host', cwd: dir } } }) as never,
  })
}

const text = (result: ToolExecutionResult): string => result.content.map(block => block.type === 'text' ? block.text : '').join('')
const code = (result: ToolExecutionResult): unknown => result.isError ? result.error?.info?.code : undefined
type Match = { path: string; lineNumber: number; line: string }
/** ripgrep searches files in parallel, so match order across files is not stable. */
const sorted = (value: unknown): Match[] =>
  [...(value as { matches: Match[] }).matches].sort((a, b) => `${a.path}\0${a.lineNumber}`.localeCompare(`${b.path}\0${b.lineNumber}`))

/** `it.each` tables are built before the fixture exists, so they name it `<dir>`. */
function withDir<T extends object>(args: T): T {
  return 'path' in args && typeof args.path === 'string' ? { ...args, path: args.path.replace('<dir>', dir) } : args
}

let when = Date.UTC(2001, 0, 1)
async function file(name: string, content: string | Buffer = 'needle\n'): Promise<void> {
  const at = path.join(dir, name)
  await mkdir(path.dirname(at), { recursive: true })
  await writeFile(at, content)
  when += 86_400_000
  await utimes(at, new Date(when), new Date(when))
}

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-search-exec-host-')))
  await file('.git/HEAD')
  await file('.gitignore', '*.log\nbuild/\n!keep.log\n')
  await file('.ignore', 'skipped.ts\n')
  await file('src/a.ts')
  await file('src/b.ts', 'needle\n\nNEEDLE\nnee-dle\nneedles\nαλφα needle\n')
  await file('src/deep/c.ts')
  await file('a.log')
  await file('keep.log')
  await file('build/b.ts')
  await file('skipped.ts')
  await file('sub/.ignore', 'x.ts\n')
  await file('sub/x.ts')
  await file('sub/y.ts')
  await file('.hidden.ts')
  await file('.hdir/x.ts')
  await file('bin.dat', Buffer.from('needle\n\0needle\n'))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const kinds: [string, () => 'daemon' | ExecHosts][] = [
  ['in process', () => inProcess()],
  ['through a daemon', () => 'daemon'],
]

describe.each(kinds)('exec-host search %s', (_label, execHosts) => {
  let ctx: Context
  beforeAll(async () => { ctx = await setup(execHosts()) })
  afterAll(async () => { await ctx.fiber.dispose() })

  it.each([
    // `glob` lists hidden and ignored files and leaves out VCS metadata.
    [{ pattern: '*' }],
    [{ pattern: '*.ts' }],
    [{ pattern: 'src/*.ts' }],
    [{ pattern: '**/*.ts' }],
    [{ pattern: '*.{ts,log}' }],
    [{ pattern: '[ab].*' }],
    [{ pattern: '*.ts', path: 'src' }],
    [{ pattern: '*.ts', path: '<dir>' }],
    [{ pattern: '*', path: '.git' }],
  ])('lists the same files as the local search for %j', async (template) => {
    const args = withDir(template)
    const [local, execHostResult] = [await callLocal(ctx, 'glob', args), await callOnExecHost(ctx, 'glob', args)]
    expect(local.isError).toBe(false)
    expect(execHostResult.value).toEqual(local.value)
    expect(text(execHostResult)).toBe(text(local))
  })

  it.each([
    // `grep` honours `.gitignore` inside a Git repository and `.ignore`, skips hidden files, and stops at binary data.
    [{ pattern: 'needle' }],
    [{ pattern: 'needle', include: '*.log' }],
    [{ pattern: 'needle', include: '*.ts' }],
    [{ pattern: 'needle', path: 'sub' }],
    [{ pattern: 'needle', path: 'build' }],
    [{ pattern: 'needle', path: '<dir>/bin.dat' }],
    [{ pattern: '^needle$' }],
    [{ pattern: '(?i)NEEDLE', path: 'src' }],
    [{ pattern: '\\bneedle\\b', path: 'src' }],
    [{ pattern: '\\p{Greek}+', path: 'src' }],
    [{ pattern: '(?x) nee \\- dle' }],
  ])('finds the same matches as the local search for %j', async (template) => {
    const args = withDir(template)
    const [local, execHostResult] = [await callLocal(ctx, 'grep', args), await callOnExecHost(ctx, 'grep', args)]
    expect(local.isError).toBe(false)
    expect(sorted(execHostResult.value)).toEqual(sorted(local.value))
  })

  it.each([
    ['glob', { pattern: '[' }, 'SEARCH_INVALID_PATTERN'],
    ['glob', { pattern: '{a' }, 'SEARCH_INVALID_PATTERN'],
    ['grep', { pattern: '(' }, 'SEARCH_INVALID_PATTERN'],
    // ripgrep's default engine has no look-around.
    ['grep', { pattern: 'needle(?=s)' }, 'SEARCH_INVALID_PATTERN'],
    ['grep', { pattern: 'x', include: '[' }, 'SEARCH_INVALID_PATTERN'],
    ['glob', { pattern: '*', path: 'missing' }, 'SEARCH_FAILED'],
    ['grep', { pattern: 'x', path: 'missing' }, 'SEARCH_FAILED'],
  ])('fails %s %j like the local search', async (name, args, expected) => {
    const [local, execHostResult] = [await callLocal(ctx, name, args), await callOnExecHost(ctx, name, args)]
    expect([code(local), code(execHostResult)]).toEqual([expected, expected])
    expect(text(execHostResult)).toBe(text(local))
  })

  it('reports no matches like the local search', async () => {
    const args = { pattern: 'absent-text' }
    expect((await callOnExecHost(ctx, 'grep', args)).value).toEqual({ matches: [] })
    expect((await callOnExecHost(ctx, 'glob', args)).value).toEqual({ root: '.', paths: [] })
  })

  // An unreadable file needs POSIX permissions and a non-root user.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps the matches it found when a file cannot be read, like the local search',
    async () => {
      const root = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-search-partial-')))
      const locked = path.join(root, 'locked.txt')
      await writeFile(path.join(root, 'open.txt'), 'needle\n')
      await writeFile(locked, 'needle\n')
      await chmod(locked, 0o000)
      onTestFinished(async () => {
        await chmod(locked, 0o644)
        await rm(root, { recursive: true, force: true })
      })
      const args = { pattern: 'needle' }
      const local = await callLocal(ctx, 'grep', args, root)
      const execHostResult = await callOnExecHost(ctx, 'grep', args, { cwd: root })
      const value = local.value as { matches: Match[]; incomplete?: string }
      expect(value.matches).toEqual([{ path: 'open.txt', lineNumber: 1, line: 'needle' }])
      expect(value.incomplete).toContain('locked.txt')
      expect(execHostResult.value).toEqual(local.value)
      expect(text(execHostResult)).toBe(text(local))
    },
  )
})

describe('exec-host search', () => {
  /** A composition the current test owns and disposes when it finishes. */
  const owned = async (...args: Parameters<typeof setup>): Promise<Context> => {
    const ctx = await setup(...args)
    onTestFinished(async () => { await ctx.fiber.dispose() })
    return ctx
  }

  it('declares host support on both tools', async () => {
    const ctx = await owned(undefined)
    expect([ctx.tools.get('glob')?.host, ctx.tools.get('grep')?.host]).toEqual(['bound', 'bound'])
  })

  it('searches the exec-host working directory when the target names none', async () => {
    const ctx = await owned(inProcess({ cwd: path.join(dir, 'src') }))
    // A reported path uses the platform's separator, so the expectation is built the same way.
    expect((await callOnExecHost(ctx, 'glob', { pattern: '*.ts' }, { cwd: null })).value)
      .toEqual({ root: '.', paths: [path.join('a.ts'), path.join('b.ts'), path.join('deep', 'c.ts')] })
  })

  it('fails as SEARCH_RAW_OUTPUT_OVERFLOW past the output cap, locally and on the exec host', async () => {
    for (const execHosts of [inProcess(), 'daemon'] as const) {
      const ctx = await owned(execHosts, { rawOutputMaxBytes: 64 })
      for (const [name, args] of [['glob', { pattern: '**' }], ['grep', { pattern: 'needle' }]] as const) {
        const [local, execHostResult] = [await callLocal(ctx, name, args), await callOnExecHost(ctx, name, args)]
        expect([code(local), code(execHostResult)]).toEqual(['SEARCH_RAW_OUTPUT_OVERFLOW', 'SEARCH_RAW_OUTPUT_OVERFLOW'])
        expect(text(execHostResult)).toMatch(/over the 64-byte cap; narrow pattern, path, or include and retry/)
      }
    }
  })

  it('fails as SEARCH_RAW_OUTPUT_OVERFLOW when the exec host discarded output the cap would admit', async () => {
    // The in-process exec host reports cut output; the daemon cuts each stream to a quarter of a 32 KiB message.
    for (const execHosts of [inProcess({ truncated: true }), { daemon: 32 * 1024 }] as const) {
      const ctx = await owned(execHosts)
      await file('many/list.txt', Array.from({ length: 4000 }, (_, index) => `needle ${index}`).join('\n'))
      try {
        const local = await callLocal(ctx, 'grep', { pattern: 'needle', path: 'many' })
        expect((local.value as { matches: Match[] }).matches).toHaveLength(4000)
        const result = await callOnExecHost(ctx, 'grep', { pattern: 'needle', path: 'many' })
        expect(code(result)).toBe('SEARCH_RAW_OUTPUT_OVERFLOW')
        expect(text(result)).toContain('grep produced more raw output than the exec host returns, so the exec host discarded earlier output; narrow pattern, path, or include and retry')
      } finally {
        await rm(path.join(dir, 'many'), { recursive: true })
      }
    }
  })

  it('spills an over-cap result on the host', async () => {
    const ctx = await owned(inProcess(), { globMaxResults: 2 })
    const result = await callOnExecHost(ctx, 'glob', { pattern: '*.ts', path: 'src' })
    expect(text(result)).toContain('(Showing 2 of 3 paths. Full sorted result stored at: /spill/glob-results.txt. Read it.)')
    expect((ctx.get('spillStore') as FakeSpill).saves.map(save => save.content))
      .toEqual([[path.join('src', 'a.ts'), path.join('src', 'b.ts'), path.join('src', 'deep', 'c.ts')].join('\n')])
  })

  it('fails as SEARCH_FAILED on a machine without ripgrep, naming its platform', async () => {
    const ctx = await owned(inProcess({ ripgrep: undefined }))
    const result = await callOnExecHost(ctx, 'grep', { pattern: 'needle' })
    expect(code(result)).toBe('SEARCH_FAILED')
    expect(text(result)).toContain(`grep search failed: ripgrep is not installed on this ${process.platform} machine: its exec-host provider could not install it, or @vscode/ripgrep has no build for its architecture; the Harness log names the cause`)
  })

  it('fails as SEARCH_FAILED when the exec host cannot start ripgrep', async () => {
    const ctx = await owned(inProcess({ ripgrep: path.join(dir, 'missing-rg') }))
    const result = await callOnExecHost(ctx, 'glob', { pattern: '*' })
    expect(code(result)).toBe('SEARCH_FAILED')
    expect(text(result)).toContain('glob search failed: spawn')
  })

  it('defines the exec-host search when the service loads, not per call, and again after it reloads', async (context) => {
    const ctx = await owned(undefined)
    const define = vi.spyOn(ExecHostRegistry.prototype, 'define')
    context.onTestFinished(() => { define.mockRestore() })
    const fiber = await ctx.plugin(DaemonExecHost)
    expect(define).toHaveBeenCalledTimes(2)
    define.mockClear()
    expect((await callOnExecHost(ctx, 'glob', { pattern: '*.ts', path: 'src' })).isError).toBe(false)
    expect((await callOnExecHost(ctx, 'grep', { pattern: 'needle', path: 'src' })).isError).toBe(false)
    expect(define).not.toHaveBeenCalled()
    await fiber.dispose()
    expect(code(await callOnExecHost(ctx, 'glob', { pattern: '*' }))).toBe('HOST_UNAVAILABLE')
    await ctx.plugin(DaemonExecHost)
    expect(define).toHaveBeenCalledTimes(2)
    expect(sorted((await callOnExecHost(ctx, 'grep', { pattern: '^needle$', path: 'src' })).value)).toEqual([
      { path: path.join('src', 'a.ts'), lineNumber: 1, line: 'needle' }, { path: path.join('src', 'b.ts'), lineNumber: 1, line: 'needle' },
      { path: path.join('src', 'deep', 'c.ts'), lineNumber: 1, line: 'needle' },
    ])
  })

  it('fails as HOST_UNAVAILABLE without an exec-host service', async () => {
    const ctx = await owned(undefined)
    const result = await callOnExecHost(ctx, 'glob', { pattern: '*' })
    expect(code(result)).toBe('HOST_UNAVAILABLE')
    expect(text(result)).toContain('host "build-host" is unavailable')
  })

  it('passes exec-host failures through', async () => {
    const ctx = await owned(inProcess({ fail: new HarnessError('unreachable', 'EXEC_HOST_UNREACHABLE') }))
    expect(code(await callOnExecHost(ctx, 'grep', { pattern: 'x' }))).toBe('EXEC_HOST_UNREACHABLE')
  })

  it.each([
    ['after the search finished', true],
    ['while the search ran', false],
  ])('fails as SEARCH_ABORTED when the call is cancelled %s', async (_when, finishes) => {
    const controller = new AbortController()
    const execHosts = inProcess()
    const ctx = await owned({
      ...execHosts,
      define: (fn, options) => {
        const run = execHosts.define(fn, options)
        return async (handle, args, call) => {
          if (finishes) return await run(handle, args, call).finally(() => { controller.abort() })
          controller.abort()
          throw new Error('The run was cancelled')
        }
      },
    })
    expect(code(await callOnExecHost(ctx, 'glob', { pattern: '*' }, { signal: controller.signal }))).toBe('SEARCH_ABORTED')
  })
})
