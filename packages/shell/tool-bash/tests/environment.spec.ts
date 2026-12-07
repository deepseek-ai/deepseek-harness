/**
 * `bash` calls that target a non-local execution environment run through the
 * environment registry, both with the environment function in this process (for
 * coverage of its body) and through a real daemon connection. Background calls
 * run as jobs of the real job registry, read and stopped through the real job
 * tools.
 */
import { spawn } from 'node:child_process'
import * as fsPromises from 'node:fs/promises'
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import EnvironmentRegistry, {
  type EnvironmentContext, type EnvironmentDefineOptions, type EnvironmentExecResult, type EnvironmentFunction,
  type EnvironmentHandlers, type EnvironmentRunner, type EnvironmentSandbox, type EnvironmentValue,
} from '@deepseek-ai/dsh-environment'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolEnvironmentId } from '@deepseek-ai/dsh-tools'
import { executeDefinitionFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'

/** The facts a daemon gives a run's code when no runner confines it. */
const unconfinedSandbox: EnvironmentSandbox = {
  mode: 'danger-full-access',
  enforcement: 'none',
  workspaceRoot: process.cwd(),
  additionalWritableRoots: [],
  canWrite: () => Promise.resolve(true),
}

const maxMessageBytes = 64 * 1024
/** Bytes of each stream the environment's `exec` returns: what both streams leave in one result message. */
const environmentTail = Math.floor((maxMessageBytes - 4096) / 4)
/** Bytes of each stream a command run in `cwd` returns: what both streams leave in one result message beside `cwd`. */
const resultTail = (cwd: string): number => Math.floor((maxMessageBytes - 4096 - 2 * cwd.length) / 4)
const buildHost = brandString<ToolEnvironmentId>('build-host')
const registryConfig = {
  maxFrameBytes: 16 * 1024, maxMessageBytes, maxPending: 8, cancelGraceMs: 2000, killGraceMs: 200, connectTimeoutMs: 10_000,
}

/**
 * The daemon's `exec`, in this process: process group, the last bytes of each stream starting at a character boundary,
 * and kill on abort.
 */
function localExec(argv: readonly string[], cwd: string | undefined, signal: AbortSignal): Promise<EnvironmentExecResult> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const [command, ...args] = argv as [string, ...string[]]
    const child = spawn(command, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
    let failure: Error | undefined
    const kill = (): void => { process.kill(-(child.pid as number), 'SIGKILL') }
    for (const stream of ['stdout', 'stderr'] as const) {
      child[stream].on('data', (chunk: Buffer) => { output[stream].push(chunk) })
    }
    const abort = (): void => {
      failure ??= signal.reason instanceof Error ? signal.reason : new Error('aborted')
      kill()
    }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    const tail = (chunks: Buffer[]) => {
      const bytes = Buffer.concat(chunks)
      const truncated = bytes.length > environmentTail
      let start = truncated ? bytes.length - environmentTail : 0
      while (truncated && ((bytes[start] as number) & 0xc0) === 0x80) start++
      return { text: bytes.subarray(start).toString('utf8'), truncated }
    }
    child.on('close', (exitCode, exitSignal) => {
      signal.removeEventListener('abort', abort)
      if (failure !== undefined) {
        reject(failure)
        return
      }
      const [stdout, stderr] = [tail(output.stdout), tail(output.stderr)]
      resolve({
        exitCode, signal: exitSignal, stdout: stdout.text, stderr: stderr.text,
        stdoutTruncated: stdout.truncated, stderrTruncated: stderr.truncated,
      })
    })
  })
}

/** Runs each environment function in this process, so coverage observes it; `platform` stands in for the daemon's. */
class InProcessEnvironments extends EnvironmentRegistry {
  platform: string = process.platform
  defined = 0

  override define<A extends EnvironmentValue, T, H extends EnvironmentHandlers = Record<never, never>>(
    fn: EnvironmentFunction<A, NoInfer<H>>, options: EnvironmentDefineOptions<T, H>,
  ): EnvironmentRunner<A, T> {
    this.defined++
    return async (_handle, args, { signal }) => {
      signal.throwIfAborted()
      const env: EnvironmentContext<H> = {
        fs: fsPromises, path, cwd: process.cwd(), platform: this.platform, signal, limits: this.limits,
        sandbox: unconfinedSandbox,
        exec: (argv, execOptions) => localExec(argv, execOptions?.cwd, signal),
        origin: {} as EnvironmentContext<H>['origin'],
      }
      return options.result.parse(structuredClone(await fn(structuredClone(args), env)))
    }
  }
}

/** One daemon connection this spec opened: the daemon side's end, and the end of its input that stops it. */
interface Link {
  readonly served: Promise<Error>
  readonly stop: () => void
}

/** Every daemon connection of the current test, stopped and awaited after it, so no command outlives the test. */
let links: Link[] = []
/** Per environment, loses its newest connection the way a network failure does: the daemon keeps running. */
const cuts = new Map<ToolEnvironmentId, () => void>()

/** Register an environment as a daemon served over in-memory streams. */
function registerDaemon(ctx: Context, id: ToolEnvironmentId = buildHost, displayName = 'Build host'): void {
  const environments = ctx.get('environments')!
  environments.register({ handle: environments.handle(id), displayName }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const served = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
      const stop = (): void => { if (!toDaemon.writableEnded) toDaemon.end() }
      links.push({ served, stop })
      const lost = Promise.withResolvers<Error>()
      cuts.set(id, () => {
        lost.resolve(new Error('the network to the daemon went down'))
        toHost.end()
      })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended: Promise.race([served, lost.promise]), close: stop }
    },
  })
}

type Registry = 'in process' | 'through a daemon' | 'none'

async function setup(registry: Registry, options: { maxOutputBytes?: number; sandbox?: boolean; jobs?: boolean } = {}): Promise<Context> {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  if (options.jobs === true) {
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(LocalJobRegistry, { pumpPollMs: 25 })
    await ctx.plugin(ToolJobs)
  }
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(BashEnvPlugin)
  if (options.sandbox === true) {
    await ctx.plugin(SandboxPolicyService, {})
    await ctx.plugin(ConfiningExecutor, { timeoutMs: 10_000 })
  } else {
    const cap = options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}
    await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000, ...cap })
  }
  if (registry === 'in process') await ctx.plugin(InProcessEnvironments, registryConfig)
  if (registry === 'through a daemon') {
    await ctx.plugin(EnvironmentRegistry, registryConfig)
    registerDaemon(ctx)
  }
  await ctx.plugin(ToolBash)
  return ctx
}

/** A local executor that advertises confinement and refuses to run anything. */
class ConfiningExecutor extends LocalBashExecutor {
  override get sandboxMode() { return 'read-only' as const }
  override execute(): never { throw new Error('an environment call must not use the local executor') }
}

let callCounter = 0

/** Run one call the way a registry offering tools in `environment` does: its entry binds the target. */
function callInEnvironment(
  ctx: Context, args: Record<string, unknown>, cwd?: string, signal = new AbortController().signal, environment = buildHost,
) {
  const tool = ctx.tools.get('bash')
  if (tool === undefined) throw new Error('bash is not registered')
  return executeDefinitionFixture(ctx, { ...tool, resolveEnvironment: () => ({ id: environment, ...cwd !== undefined ? { cwd } : {} }) }, {
    signal,
    callId: brandString<ToolCallId>(`environment-bash-${++callCounter}`),
    name: 'bash',
    arguments: { description: 'Run an environment command', ...args },
  })
}

/** Call one of the job tools, which run wherever the Session's host is. */
function callJobs(ctx: Context, name: 'job_output' | 'job_kill', args: Record<string, unknown>) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`environment-job-${++callCounter}`),
    name,
    arguments: args,
  })
}

/** Start a background command in `build-host` and return its job id. */
async function startInEnvironment(ctx: Context, command: string, cwd: string | undefined = dir): Promise<JobId> {
  const started = await callInEnvironment(ctx, { command, run_in_background: true }, cwd)
  expect(started.isError).toBe(false)
  return (started.value as { jobId: JobId }).jobId
}

/** Wait for a background job to settle and read it the way the model does. */
async function settledOutput(ctx: Context, jobId: JobId): Promise<string> {
  return text(await callJobs(ctx, 'job_output', { job_id: jobId, wait: true, timeout_ms: 10_000 }))
}

/** Wait until a command wrote its process ids to `file`. */
async function processIds(file: string): Promise<number[]> {
  return vi.waitFor(async () => {
    const written = await readFile(file, 'utf8')
    if (!/^\d+( \d+)*\n$/.test(written)) throw new Error(`not written yet: ${JSON.stringify(written)}`)
    return written.trim().split(' ').map(Number)
  }, { timeout: 5000, interval: 20 })
}

/** Whether a process, or with a negative id a process group, still exists on this machine. */
function exists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

let dir: string
let ctx: Context | undefined

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-environment-bash-')))
})

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  // A connection the test cut leaves its daemon running; ending its input stops the daemon and its commands.
  for (const link of links) link.stop()
  await Promise.all(links.map(link => link.served))
  links = []
  cuts.clear()
  await rm(dir, { recursive: true, force: true })
})

describe.each(['in process', 'through a daemon'] as const)('environment bash %s', (registry) => {
  it('runs with bash in the target directory and reports output and exit status', async () => {
    ctx = await setup(registry)
    const result = await callInEnvironment(ctx, { command: 'test -n "$BASH_VERSION" && pwd; echo err >&2; exit 3' }, dir)
    expect(result.isError).toBe(false)
    expect(text(result)).toBe(`${dir}\n[stderr]\nerr\n[exit code: 3]`)
    expect(result.value).toEqual({
      kind: 'foreground', cwd: dir, exitCode: 3, signal: null, timedOut: false, aborted: false, timeoutMs: 10_000,
      stdout: { text: `${dir}\n`, truncated: false }, stderr: { text: 'err\n', truncated: false },
    })
  })

  it('resolves workdir against the target directory and defaults to the daemon directory', async () => {
    ctx = await setup(registry)
    await fsPromises.mkdir(path.join(dir, 'sub'))
    expect(text(await callInEnvironment(ctx, { command: 'pwd', workdir: 'sub' }, dir))).toBe(`${path.join(dir, 'sub')}\n`)
    expect(text(await callInEnvironment(ctx, { command: 'pwd', workdir: dir }, '/'))).toBe(`${dir}\n`)
    expect(text(await callInEnvironment(ctx, { command: 'pwd' }))).toBe(`${await realpath(process.cwd())}\n`)
  })

  it('rejects a workdir that is missing or not a directory', async () => {
    ctx = await setup(registry)
    await writeFile(path.join(dir, 'file'), '')
    for (const workdir of ['missing', 'file']) {
      const result = await callInEnvironment(ctx, { command: 'pwd', workdir }, dir)
      expect(result.error).toMatchObject({ info: { code: 'INVALID_ARGS' } })
      expect(text(result)).toBe(`Error: invalid arguments: workdir "${path.join(dir, workdir)}" is not a directory in environment "build-host"`)
    }
  })

  it('keeps the tail of each stream within the output cap at a character boundary', async () => {
    ctx = await setup(registry, { maxOutputBytes: 3 })
    const result = await callInEnvironment(ctx, { command: 'printf "abcdéfg"; printf ok >&2' }, dir)
    expect(result.value).toMatchObject({ stdout: { text: 'fg', truncated: true }, stderr: { text: 'ok', truncated: false } })
    expect(text(result)).toBe('fg\n[output truncated; full output: (unavailable)]\n[stderr]\nok')
  })

  it('runs a command whose output outgrows the environment message limit to its exit, reporting the stream truncated', async () => {
    ctx = await setup(registry)
    const result = await callInEnvironment(ctx, { command: 'head -c 200000 /dev/zero | tr "\\0" a; printf end; echo err >&2; exit 4' }, dir)
    // The stream keeps the last bytes that fit the environment's message limit; the call's own larger cap keeps all of them.
    const kept = `${'a'.repeat(resultTail(dir) - 3)}end`
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ exitCode: 4, stdout: { text: kept, truncated: true }, stderr: { text: 'err\n', truncated: false } })
    expect(text(result)).toBe(`${kept}\n[output truncated; full output: (unavailable)]\n[stderr]\nerr\n[exit code: 4]`)
  })

  it('reports a stream truncated when the environment discarded its front, even though the rest fits the result', async () => {
    ctx = await setup(registry)
    // `exec` keeps the last bytes of the é run, the first of them the second byte of a cut é; without that byte the rest
    // fits what a result beside the working directory `/` leaves each stream.
    const result = await callInEnvironment(ctx, { command: 'yes é | head -n 8000 | tr -d "\\n"; printf x' }, '/')
    const kept = `${'é'.repeat(environmentTail / 2 - 1)}x`
    expect(Buffer.byteLength(kept)).toBe(resultTail('/'))
    expect(result.value).toMatchObject({ exitCode: 0, stdout: { text: kept, truncated: true }, stderr: { text: '', truncated: false } })
    expect(text(result)).toBe(`${kept}\n[output truncated; full output: (unavailable)]`)
  })

  it('kills the command at its timeout and reports that its output is unavailable', async () => {
    ctx = await setup(registry)
    const result = await callInEnvironment(ctx, { command: 'echo partial; sleep 1; touch late', timeoutMs: 200 }, dir)
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('[output truncated; full output: (unavailable)]\n[timed out after 200ms]\n[exit code: null]')
    expect(result.value).toMatchObject({ cwd: dir, timedOut: true, exitCode: null })
    await sleep(1500)
    await expect(stat(path.join(dir, 'late'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports the timed-out directory from the arguments', async () => {
    ctx = await setup(registry)
    await fsPromises.mkdir(path.join(dir, 'sub'))
    const cwdOf = async (workdir: string | undefined, cwd: string | undefined) =>
      ((await callInEnvironment(ctx!, { command: 'sleep 1', timeoutMs: 100, ...workdir !== undefined ? { workdir } : {} }, cwd)).value as { cwd: string }).cwd
    expect(await cwdOf('sub', dir)).toBe(path.join(dir, 'sub'))
    expect(await cwdOf(dir, undefined)).toBe(dir)
    // Relative to the daemon directory, which the host does not know.
    expect(await cwdOf('packages', undefined)).toBe('packages')
    expect(await cwdOf(undefined, undefined)).toBe('.')
  })

  it('reports a terminating signal', async () => {
    ctx = await setup(registry)
    expect(text(await callInEnvironment(ctx, { command: 'kill -TERM $$' }, dir))).toBe('(no output)\n[killed by signal: SIGTERM]')
  })

  it('fails as aborted when the call is cancelled', async () => {
    ctx = await setup(registry)
    const controller = new AbortController()
    const pending = callInEnvironment(ctx, { command: 'sleep 5' }, dir, controller.signal)
    setTimeout(() => { controller.abort() }, 100)
    const result = await pending
    expect(result.error).toMatchObject({ info: { code: 'ABORTED' } })
  })
})

describe('environment bash', () => {
  it('declares that it runs in the environment each call targets', async () => {
    ctx = await setup('none')
    expect(ctx.tools.get('bash')?.environment).toBe('bound')
  })

  it('fails as ENVIRONMENT_UNAVAILABLE without an environment registry', async () => {
    ctx = await setup('none')
    const result = await callInEnvironment(ctx, { command: 'true' }, dir)
    expect(result.error).toMatchObject({ info: { name: 'EnvironmentUnavailableError', code: 'ENVIRONMENT_UNAVAILABLE' } })
    expect(text(result)).toBe('Error: environment "build-host" is unavailable: no execution environment registry is loaded')
  })

  it('defines its environment functions once per registry instance', async () => {
    ctx = await setup('none')
    const first = ctx.plugin(InProcessEnvironments, registryConfig)
    await first
    await callInEnvironment(ctx, { command: 'true' }, dir)
    await callInEnvironment(ctx, { command: 'true' }, dir)
    // One definition per registry instance: the command run, defined once when the registry loads.
    expect((ctx.get('environments') as InProcessEnvironments).defined).toBe(1)
    await first.dispose()
    await ctx.plugin(InProcessEnvironments, registryConfig)
    expect(text(await callInEnvironment(ctx, { command: 'echo again' }, dir))).toBe('again\n')
    expect((ctx.get('environments') as InProcessEnvironments).defined).toBe(1)
  })

  it('refuses a Windows environment', async () => {
    ctx = await setup('in process')
    ;(ctx.get('environments') as InProcessEnvironments).platform = 'win32'
    const result = await callInEnvironment(ctx, { command: 'true' }, dir)
    expect(result.error).toMatchObject({ info: { code: 'REMOTE_SHELL_UNSUPPORTED' } })
    expect(text(result)).toBe('Error: bash runs only in POSIX environments; environment "build-host" runs on win32')
  })

  it('passes environment failures through', async () => {
    ctx = await setup('through a daemon')
    const result = await executeDefinitionFixture(ctx, { ...ctx.tools.get('bash')!, resolveEnvironment: () => ({ id: brandString<ToolEnvironmentId>('absent') }) }, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('environment-bash-absent'),
      name: 'bash',
      arguments: { description: 'Run an environment command', command: 'true' },
    })
    expect(result.error).toMatchObject({ info: { code: 'ENVIRONMENT_UNREACHABLE' } })
  })

  it('fails a background call without a job registry, and invalid arguments, before contacting the environment', async () => {
    ctx = await setup('none')
    const background = await callInEnvironment(ctx, { command: 'true', run_in_background: true }, dir)
    expect(background.error).toMatchObject({ info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' } })
    expect(text(background)).toBe('Error: background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs')
    expect((await callInEnvironment(ctx, { command: ' ' }, dir)).error).toMatchObject({ info: { code: 'INVALID_ARGS' } })
  })

  it('fails an escalation closed without an approval service, and rejects an unpaired justification, before anything runs', async () => {
    ctx = await setup('in process', { sandbox: true })
    // The approval prompt names the environment, which the call's registry must know; its runs stay in this process.
    registerDaemon(ctx)
    const escalated = await callInEnvironment(ctx, { command: 'touch ran', sandbox_permissions: 'danger-full-access', justification: 'needs access' }, dir)
    expect(escalated.error).toMatchObject({ info: { name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_UNAVAILABLE' } })
    expect(text(escalated)).toBe('Error: sandbox escalation to "danger-full-access" requires approval, but no approval service is composed')
    const unpaired = await callInEnvironment(ctx, { command: 'touch ran', justification: 'needs access' }, dir)
    expect(unpaired.error).toMatchObject({ info: { name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_INVALID_ARGUMENT' } })
    expect(text(unpaired)).toBe('Error: invalid escalation: justification is only valid together with sandbox_permissions')
    await expect(stat(path.join(dir, 'ran'))).rejects.toMatchObject({ code: 'ENOENT' })
    // A blank justification is not an escalation request, so the call runs under the standing policy.
    const blank = await callInEnvironment(ctx, { command: 'echo ok', justification: ' ' }, dir)
    expect(blank.value).toMatchObject({ exitCode: 0, sandbox: { mode: 'read-only', remote: true } })
  })
})

describe('environment background bash', () => {
  it('returns a job id at once, then the output and exit status once the command exits', async () => {
    ctx = await setup('through a daemon', { jobs: true })
    const command = 'until [ -e go ]; do sleep 0.02; done; echo value-42; echo warn >&2; exit 7'
    const started = await callInEnvironment(ctx, { command, run_in_background: true }, dir)
    expect(text(started)).toMatch(/^started background job bash-[0-9a-f]{16}$/)
    const { jobId } = started.value as { jobId: JobId }
    expect(started.value).toEqual({ kind: 'background', jobId, cwd: dir })
    expect(ctx.jobs.get(jobId)).toMatchObject({ kind: 'bash', label: command, status: 'running' })
    // The command waits for `go`, so it is still running: its output arrives once it exits.
    expect(text(await callJobs(ctx, 'job_output', { job_id: jobId }))).toBe('(no new output)\n[status: running]')
    await writeFile(path.join(dir, 'go'), '')
    expect(await settledOutput(ctx, jobId)).toBe('value-42\n[stderr]\nwarn\n[status: completed, exit code: 7]')
  })

  it('stops the process group on the host the job started on, and reports it killed only once it ended', async () => {
    ctx = await setup('through a daemon', { jobs: true })
    const other = brandString<ToolEnvironmentId>('other-host')
    registerDaemon(ctx, other, 'Other host')
    const jobId = await startInEnvironment(ctx, 'sleep 30 & echo $$ $! > pids; wait')
    const [group, child] = await processIds(path.join(dir, 'pids')) as [number, number]
    expect(exists(-group)).toBe(true)
    // The Session's later calls run on another host; the job stays where it started.
    const elsewhere = path.join(dir, 'elsewhere')
    await fsPromises.mkdir(elsewhere)
    expect(text(await callInEnvironment(ctx, { command: 'pwd' }, elsewhere, undefined, other))).toBe(`${elsewhere}\n`)
    expect(text(await callJobs(ctx, 'job_kill', { job_id: jobId, reason: 'no longer needed' }))).toBe(`requested cancellation of job ${jobId}`)
    expect(ctx.jobs.get(jobId).status).toBe('stopping')
    expect(await settledOutput(ctx, jobId)).toBe('(no new output)\n[status: killed, stopped in environment "build-host"; no longer needed]')
    expect(exists(-group)).toBe(false)
    expect(exists(child)).toBe(false)
  })

  it('reports an unknown outcome when the connection ends before the environment confirmed the stop', async () => {
    ctx = await setup('through a daemon', { jobs: true })
    // Ignoring SIGTERM holds the stop until the environment's kill grace ends.
    const jobId = await startInEnvironment(ctx, "trap '' TERM; echo $$ > pids; sleep 30")
    await processIds(path.join(dir, 'pids'))
    await callJobs(ctx, 'job_kill', { job_id: jobId })
    cuts.get(buildHost)!()
    expect(await settledOutput(ctx, jobId)).toMatch(new RegExp(
      '^\\(no new output\\)\\n\\[status: failed, the connection to environment "build-host" ended before it confirmed that the command stopped, '
      + 'so whether the command still runs there is unknown: .*the network to the daemon went down\\]$',
    ))
  })

  it('reports an unknown outcome when the connection ends while the command runs', async () => {
    ctx = await setup('through a daemon', { jobs: true })
    const jobId = await startInEnvironment(ctx, 'echo $$ > pids; sleep 30')
    await processIds(path.join(dir, 'pids'))
    cuts.get(buildHost)!()
    expect(await settledOutput(ctx, jobId)).toMatch(new RegExp(
      '^\\(no new output\\)\\n\\[status: failed, the connection to environment "build-host" ended before the command finished, '
      + 'so whether the command still runs there is unknown: .*the network to the daemon went down\\]$',
    ))
  })

  it('settles killed when a signal ends the command there', async () => {
    ctx = await setup('through a daemon', { jobs: true })
    const jobId = await startInEnvironment(ctx, 'kill -TERM $$')
    expect(await settledOutput(ctx, jobId)).toBe('(no new output)\n[status: killed, signal: SIGTERM]')
  })

  it('marks the output a stream lost to the output cap', async () => {
    ctx = await setup('through a daemon', { jobs: true, maxOutputBytes: 3 })
    const jobId = await startInEnvironment(ctx, 'printf "abcdéfg"; printf ok >&2')
    expect(await settledOutput(ctx, jobId)).toBe('fg\n[stderr]\nok\n'
      + '[some output was dropped from memory; full output: (unavailable)]\n[status: completed, exit code: 0]')
  })

  it('marks a gap before the output of a stream the environment truncated', async () => {
    ctx = await setup('through a daemon', { jobs: true })
    const jobId = await startInEnvironment(ctx, 'head -c 200000 /dev/zero | tr "\\0" a; printf end; echo err >&2; exit 4')
    const kept = `${'a'.repeat(resultTail(dir) - 3)}end`
    expect(await settledOutput(ctx, jobId)).toBe(`${kept}\n[stderr]\nerr\n`
      + '[some output was dropped from memory; full output: (unavailable)]\n[status: completed, exit code: 4]')
    expect(ctx.jobs.readAt(jobId, 0).chunks).toEqual([
      { at: 0, text: kept, channel: 'stdout', gapBefore: true },
      { at: resultTail(dir), text: 'err\n', channel: 'stderr' },
    ])
  })

  it('fails the job with the message a foreground call fails with', async () => {
    ctx = await setup('through a daemon', { jobs: true })
    const missing = await callInEnvironment(ctx, { command: 'pwd', workdir: 'missing', run_in_background: true }, dir)
    const { jobId } = missing.value as { jobId: JobId }
    expect(missing.value).toEqual({ kind: 'background', jobId, cwd: path.join(dir, 'missing') })
    expect(await settledOutput(ctx, jobId))
      .toBe(`(no new output)\n[status: failed, invalid arguments: workdir "${path.join(dir, 'missing')}" is not a directory in environment "build-host"]`)
    const absent = await callInEnvironment(ctx, { command: 'true', run_in_background: true }, dir, undefined, brandString<ToolEnvironmentId>('absent'))
    expect(await settledOutput(ctx, (absent.value as { jobId: JobId }).jobId))
      .toBe('(no new output)\n[status: failed, Environment "absent" is not registered; registered: build-host]')
  })

  it('fails the job on a Windows environment', async () => {
    ctx = await setup('in process', { jobs: true })
    ;(ctx.get('environments') as InProcessEnvironments).platform = 'win32'
    expect(await settledOutput(ctx, await startInEnvironment(ctx, 'true')))
      .toBe('(no new output)\n[status: failed, bash runs only in POSIX environments; environment "build-host" runs on win32]')
  })

  it('registers no job without an environment registry', async () => {
    ctx = await setup('none', { jobs: true })
    const result = await callInEnvironment(ctx, { command: 'true', run_in_background: true }, dir)
    expect(result.error).toMatchObject({ info: { name: 'EnvironmentUnavailableError', code: 'ENVIRONMENT_UNAVAILABLE' } })
    expect(ctx.jobs.list()).toEqual([])
  })
})
