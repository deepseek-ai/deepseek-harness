/**
 * `glob` and `grep` calls that target a non-local environment run ripgrep through `env.exec`. Each parity case runs the
 * same call on the same fixture tree locally and in the environment and compares the results: ignore rules, regular
 * expressions, include filters, invalid patterns and output overflow. The in-process environment lets coverage observe
 * the environment function; the daemon proves its source is self-contained and runs ripgrep through a real `exec`.
 */
import { spawn } from 'node:child_process'
import * as fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import EnvironmentRegistry, {
  EnvironmentError, type EnvironmentContext, type EnvironmentDefineOptions, type EnvironmentExecResult, type EnvironmentFunction,
  type EnvironmentHandlers, type EnvironmentRunner, type EnvironmentSandbox, type EnvironmentValue,
} from '@deepseek-ai/dsh-environment'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'
import { HarnessError, type ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { type SpillLocator, SpillStore, type SaveTextSpill, type SpillRef } from '@deepseek-ai/dsh-spill'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeDefinitionFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { type ToolEnvironmentId, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as ToolFsSearch from '@deepseek-ai/dsh-tool-fs-search'

const buildHost = brandString<ToolEnvironmentId>('build-host')
const maxMessageBytes = 1024 * 1024
const rg = await ToolFsSearch.resolveRgPath()

type Environments = Pick<EnvironmentRegistry, 'define' | 'handle' | 'limits'>

/** The facts a daemon gives a run's code when no runner confines it. */
const unconfinedSandbox: EnvironmentSandbox = {
  mode: 'danger-full-access',
  enforcement: 'none',
  workspaceRoot: process.cwd(),
  additionalWritableRoots: [],
  canWrite: () => Promise.resolve(true),
}

/** Settings of an in-process environment; `truncated` reports every exec's standard output as cut. */
interface InProcess {
  readonly cwd?: string
  readonly ripgrep?: string | undefined
  readonly envSignal?: AbortSignal
  readonly fail?: Error
  readonly truncated?: boolean
}

/** Run one program the way the daemon's `exec` does without input: standard input on the null device. */
function execHere(argv: readonly string[], cwd: string | undefined, truncated: boolean): Promise<EnvironmentExecResult> {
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
 * Runs each function in this process with the registry's failure classes; `env.cwd` is `cwd`, and `envSignal`
 * replaces the run's signal to model a daemon that cancels a run on its own.
 */
function inProcess(settings: InProcess = {}): Environments {
  const { cwd = dir, envSignal, fail, truncated = false } = settings
  const ripgrep = 'ripgrep' in settings ? settings.ripgrep : rg
  const define = <A extends EnvironmentValue, T, H extends EnvironmentHandlers = Record<never, never>>(
    fn: EnvironmentFunction<A, NoInfer<H>>, options: EnvironmentDefineOptions<T, H>,
  ): EnvironmentRunner<A, T> =>
    async (_handle, args, { signal }) => {
      if (fail !== undefined) throw fail
      const env: EnvironmentContext<H> = {
        fs: fsPromises, path, cwd, platform: process.platform, signal: envSignal ?? signal, limits: { maxMessageBytes },
        sandbox: unconfinedSandbox, ...ripgrep === undefined ? {} : { ripgrep },
        exec: (argv, options) => execHere(argv, options?.cwd, truncated), origin: {} as EnvironmentContext<H>['origin'],
      }
      let value: unknown
      try {
        value = await fn(structuredClone(args), env)
      } catch (error) {
        const { name, message, code } = error as Error & { code?: unknown }
        throw new EnvironmentError(message, 'ENVIRONMENT_RUN_FAILED', { remote: typeof code === 'string' ? { name, message, code } : { name, message } })
      }
      return options.result.parse(structuredClone(value))
    }
  return { define, handle: value => value as ReturnType<EnvironmentRegistry['handle']>, limits: { maxMessageBytes } }
}

/** The environment registry with `buildHost` served by an in-process daemon, as one plugin that can reload. */
const DaemonEnvironment = {
  name: 'daemon-environment',
  async apply(ctx: Context): Promise<void> { await daemon(ctx) },
}

/** Serve `buildHost` from an in-process daemon that runs this host's ripgrep; `messageBytes` bounds each message. */
async function daemon(ctx: Context, messageBytes = maxMessageBytes): Promise<void> {
  await ctx.plugin(EnvironmentRegistry, {
    maxFrameBytes: Math.min(64 * 1024, messageBytes), maxMessageBytes: messageBytes, maxPending: 8,
    cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  const environments = ctx.get('environments')!
  ctx.effect(() => environments.register({ handle: environments.handle(buildHost), displayName: 'Build host' }, {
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
  environments: 'daemon' | { readonly daemon: number } | Environments | undefined, config: Partial<ToolFsSearch.Config> = {},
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
  if (environments === 'daemon') await daemon(ctx)
  else if (environments !== undefined && 'daemon' in environments) await daemon(ctx, environments.daemon)
  else if (environments !== undefined) ctx.provide('environments', environments as EnvironmentRegistry)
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

/** Call `name` the way a root offering it in `buildHost` does: through a derived entry that binds the environment. */
function callInEnvironment(
  ctx: Context, name: string, args: unknown, options: { cwd?: string | null; signal?: AbortSignal } = {},
): Promise<ToolExecutionResult> {
  const tool = ctx.tools.get(name)!
  const cwd = options.cwd === undefined ? dir : options.cwd ?? undefined
  const resolveEnvironment = () => ({ id: buildHost, ...cwd !== undefined ? { cwd } : {} })
  return executeDefinitionFixture(ctx, { ...tool, origin: tool, resolveEnvironment }, {
    signal: options.signal ?? new AbortController().signal,
    callId: brandString<ToolCallId>(`environment-${++counter}`),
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
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-search-environment-')))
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

const kinds: [string, () => 'daemon' | Environments][] = [
  ['in process', () => inProcess()],
  ['through a daemon', () => 'daemon'],
]

describe.each(kinds)('environment search %s', (_label, environments) => {
  let ctx: Context
  beforeAll(async () => { ctx = await setup(environments()) })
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
    const [local, environmentResult] = [await callLocal(ctx, 'glob', args), await callInEnvironment(ctx, 'glob', args)]
    expect(local.isError).toBe(false)
    expect(environmentResult.value).toEqual(local.value)
    expect(text(environmentResult)).toBe(text(local))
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
    const [local, environmentResult] = [await callLocal(ctx, 'grep', args), await callInEnvironment(ctx, 'grep', args)]
    expect(local.isError).toBe(false)
    expect(sorted(environmentResult.value)).toEqual(sorted(local.value))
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
    const [local, environmentResult] = [await callLocal(ctx, name, args), await callInEnvironment(ctx, name, args)]
    expect([code(local), code(environmentResult)]).toEqual([expected, expected])
    expect(text(environmentResult)).toBe(text(local))
  })

  it('reports no matches like the local search', async () => {
    const args = { pattern: 'absent-text' }
    expect((await callInEnvironment(ctx, 'grep', args)).value).toEqual({ matches: [] })
    expect((await callInEnvironment(ctx, 'glob', args)).value).toEqual({ root: '.', paths: [] })
  })
})

describe('environment search', () => {
  /** A composition the current test owns and disposes when it finishes. */
  const owned = async (...args: Parameters<typeof setup>): Promise<Context> => {
    const ctx = await setup(...args)
    onTestFinished(async () => { await ctx.fiber.dispose() })
    return ctx
  }

  it('declares environment support on both tools', async () => {
    const ctx = await owned(undefined)
    expect([ctx.tools.get('glob')?.environment, ctx.tools.get('grep')?.environment]).toEqual(['bound', 'bound'])
  })

  it('searches the environment working directory when the target names none', async () => {
    const ctx = await owned(inProcess({ cwd: path.join(dir, 'src') }))
    // A reported path uses the platform's separator, so the expectation is built the same way.
    expect((await callInEnvironment(ctx, 'glob', { pattern: '*.ts' }, { cwd: null })).value)
      .toEqual({ root: '.', paths: [path.join('a.ts'), path.join('b.ts'), path.join('deep', 'c.ts')] })
  })

  it('fails as SEARCH_RAW_OUTPUT_OVERFLOW past the output cap, locally and in the environment', async () => {
    for (const environments of [inProcess(), 'daemon'] as const) {
      const ctx = await owned(environments, { rawOutputMaxBytes: 64 })
      for (const [name, args] of [['glob', { pattern: '**' }], ['grep', { pattern: 'needle' }]] as const) {
        const [local, environmentResult] = [await callLocal(ctx, name, args), await callInEnvironment(ctx, name, args)]
        expect([code(local), code(environmentResult)]).toEqual(['SEARCH_RAW_OUTPUT_OVERFLOW', 'SEARCH_RAW_OUTPUT_OVERFLOW'])
        expect(text(environmentResult)).toMatch(/over the 64-byte cap; narrow pattern, path, or include and retry/)
      }
    }
  })

  it('fails as SEARCH_RAW_OUTPUT_OVERFLOW when the environment discarded output the cap would admit', async () => {
    // The in-process environment reports cut output; the daemon cuts each stream to a quarter of a 32 KiB message.
    for (const environments of [inProcess({ truncated: true }), { daemon: 32 * 1024 }] as const) {
      const ctx = await owned(environments)
      await file('many/list.txt', Array.from({ length: 4000 }, (_, index) => `needle ${index}`).join('\n'))
      try {
        const local = await callLocal(ctx, 'grep', { pattern: 'needle', path: 'many' })
        expect((local.value as { matches: Match[] }).matches).toHaveLength(4000)
        const result = await callInEnvironment(ctx, 'grep', { pattern: 'needle', path: 'many' })
        expect(code(result)).toBe('SEARCH_RAW_OUTPUT_OVERFLOW')
        expect(text(result)).toContain('grep produced more raw output than the environment returns, so the environment discarded earlier output; narrow pattern, path, or include and retry')
      } finally {
        await rm(path.join(dir, 'many'), { recursive: true })
      }
    }
  })

  it('spills an over-cap result on the host', async () => {
    const ctx = await owned(inProcess(), { globMaxResults: 2 })
    const result = await callInEnvironment(ctx, 'glob', { pattern: '*.ts', path: 'src' })
    expect(text(result)).toContain('(Showing 2 of 3 paths. Full sorted result stored at: /spill/glob-results.txt. Read it.)')
    expect((ctx.get('spillStore') as FakeSpill).saves.map(save => save.content))
      .toEqual([[path.join('src', 'a.ts'), path.join('src', 'b.ts'), path.join('src', 'deep', 'c.ts')].join('\n')])
  })

  it('fails as SEARCH_FAILED on a machine without ripgrep, naming its platform', async () => {
    const ctx = await owned(inProcess({ ripgrep: undefined }))
    const result = await callInEnvironment(ctx, 'grep', { pattern: 'needle' })
    expect(code(result)).toBe('SEARCH_FAILED')
    expect(text(result)).toContain(`grep search failed: ripgrep is not installed on this ${process.platform} machine: its environment provider could not install it, or @vscode/ripgrep has no build for its architecture; the Harness log names the cause`)
  })

  it('fails as SEARCH_FAILED when the environment cannot start ripgrep', async () => {
    const ctx = await owned(inProcess({ ripgrep: path.join(dir, 'missing-rg') }))
    const result = await callInEnvironment(ctx, 'glob', { pattern: '*' })
    expect(code(result)).toBe('SEARCH_FAILED')
    expect(text(result)).toContain('glob search failed: spawn')
  })

  it('defines the environment search when the service loads, not per call, and again after it reloads', async (context) => {
    const ctx = await owned(undefined)
    const define = vi.spyOn(EnvironmentRegistry.prototype, 'define')
    context.onTestFinished(() => { define.mockRestore() })
    const fiber = await ctx.plugin(DaemonEnvironment)
    expect(define).toHaveBeenCalledTimes(2)
    define.mockClear()
    expect((await callInEnvironment(ctx, 'glob', { pattern: '*.ts', path: 'src' })).isError).toBe(false)
    expect((await callInEnvironment(ctx, 'grep', { pattern: 'needle', path: 'src' })).isError).toBe(false)
    expect(define).not.toHaveBeenCalled()
    await fiber.dispose()
    expect(code(await callInEnvironment(ctx, 'glob', { pattern: '*' }))).toBe('ENVIRONMENT_UNAVAILABLE')
    await ctx.plugin(DaemonEnvironment)
    expect(define).toHaveBeenCalledTimes(2)
    expect(sorted((await callInEnvironment(ctx, 'grep', { pattern: '^needle$', path: 'src' })).value)).toEqual([
      { path: path.join('src', 'a.ts'), lineNumber: 1, line: 'needle' }, { path: path.join('src', 'b.ts'), lineNumber: 1, line: 'needle' },
      { path: path.join('src', 'deep', 'c.ts'), lineNumber: 1, line: 'needle' },
    ])
  })

  it('fails as ENVIRONMENT_UNAVAILABLE without an environment service', async () => {
    const ctx = await owned(undefined)
    const result = await callInEnvironment(ctx, 'glob', { pattern: '*' })
    expect(code(result)).toBe('ENVIRONMENT_UNAVAILABLE')
    expect(text(result)).toContain('environment "build-host" is unavailable')
  })

  it('passes environment failures through', async () => {
    const ctx = await owned(inProcess({ fail: new HarnessError('unreachable', 'ENVIRONMENT_UNREACHABLE') }))
    expect(code(await callInEnvironment(ctx, 'grep', { pattern: 'x' }))).toBe('ENVIRONMENT_UNREACHABLE')
  })

  it.each([
    ['after the search finished', true],
    ['while the search ran', false],
  ])('fails as SEARCH_ABORTED when the call is cancelled %s', async (_when, finishes) => {
    const controller = new AbortController()
    const environments = inProcess()
    const ctx = await owned({
      ...environments,
      define: (fn, options) => {
        const run = environments.define(fn, options)
        return async (handle, args, call) => {
          if (finishes) return await run(handle, args, call).finally(() => { controller.abort() })
          controller.abort()
          throw new Error('The run was cancelled')
        }
      },
    })
    expect(code(await callInEnvironment(ctx, 'glob', { pattern: '*' }, { signal: controller.signal }))).toBe('SEARCH_ABORTED')
  })
})
