import * as fsPromises from 'node:fs/promises'
import { access, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileOperation } from '@deepseek-ai/dsh-util-file-operations/operation'
import type { RunSandbox } from '../src/sandbox.ts'
import type { ExecHostContext, ExecHostHandler } from '../src/types.ts'
import { runWorker, type FromWorker, type ToWorker, type WorkerOutcome } from '../src/worker-loop.ts'
import { SANDBOX_DENIED } from '../src/errors.ts'

/** The worker loop runs in this process over a port pair, where coverage can observe it. */

const ports: MessagePort[] = []
const limits = { maxMessageBytes: 4096 }
/** The facts of a run that fences nothing, as a caller that names no policy gets. */
const unconfined = (cwd = process.cwd()): RunSandbox => ({
  mode: 'danger-full-access', enforcement: 'none', workspaceRoot: cwd, additionalWritableRoots: [], writableRoots: [],
})
/** The facts of a run confined to one workspace root, with the canonical roots a `workspace-write` policy allows. */
const workspaceWrite = (workspaceRoot: string, writableRoots = [workspaceRoot]): RunSandbox => ({
  mode: 'workspace-write',
  enforcement: 'full',
  runner: 'bwrap',
  policy: { mode: 'workspace-write', workspaceRoot },
  workspaceRoot,
  additionalWritableRoots: [],
  writableRoots,
})
/** The facts of a run that may read but not write. */
const readOnly = (workspaceRoot: string): RunSandbox => ({
  mode: 'read-only',
  enforcement: 'full',
  runner: 'bwrap',
  policy: { mode: 'read-only', workspaceRoot },
  workspaceRoot,
  additionalWritableRoots: [],
  writableRoots: [],
})
/** The text both the worker and the connection report for a value that structured clone cannot copy. */
const uncloneable = 'Execution host cannot send a value that structured clone does not support: () => 1 could not be cloned.'
let directory: string | undefined
/** Every temp directory this file creates, removed after each test. */
const directories: string[] = []

/** Create a temp directory under the platform temp area, removed after the test. */
async function tempDir(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), 'dsh-exec-host-sandbox-'))
  directories.push(created)
  return realpath(created)
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const port of ports.splice(0)) port.close()
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
  for (const created of directories.splice(0)) await rm(created, { recursive: true, force: true })
})

type Request = Exclude<FromWorker, { type: 'settle' }>
type Shipped = string | ((args: never, env: ExecHostContext<Record<string, ExecHostHandler>>) => unknown)

/**
 * Start a worker loop answered by `answer`; an undefined answer leaves the request pending.
 * @returns a function posting one run and resolving with its outcome, the recorded requests, a raw sender, and the
 * handlers a worker's `process` events would call.
 */
function start(
  answer: (request: Request) => WorkerOutcome | undefined = () => ({ value: null }), sandbox: RunSandbox = unconfined(),
  ripgrep?: string, fileOp: typeof fileOperation = fileOperation, runLimits = limits,
) {
  const { port1, port2 } = new MessageChannel()
  ports.push(port1, port2)
  const handlers = runWorker(port1, fileOp)
  const requests: Request[] = []
  const outcomes: PromiseWithResolvers<WorkerOutcome>[] = []
  port2.on('message', (message: FromWorker) => {
    if (message.type === 'settle') {
      outcomes.shift()?.resolve(message.outcome)
      return
    }
    requests.push(message)
    const outcome = answer(message)
    if (outcome !== undefined) send({ type: 'settle', id: message.id, outcome })
  })
  const send = (message: ToWorker): void => { port2.postMessage(message) }
  const run = (fn: Shipped, args: unknown = null, methods: readonly string[] = [], hash = String(fn)): Promise<WorkerOutcome> => {
    const outcome = Promise.withResolvers<WorkerOutcome>()
    outcomes.push(outcome)
    send({ type: 'run', hash, source: String(fn), args, methods, limits: runLimits, sandbox, ripgrep })
    return outcome.promise
  }
  return { run, requests, send, handlers }
}

/** Collect what the worker loop writes to standard error. */
function stderr(): string[] {
  const written: string[] = []
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    written.push(Buffer.from(chunk).toString('utf8'))
    return true
  })
  return written
}

describe('execution host worker loop', () => {
  it('evaluates each run in a fresh context and compiles the source of each hash once', async () => {
    const { run } = start()
    await expect(run('(n) => n + 1', 1, [], 'h')).resolves.toEqual({ value: 2 })
    // The worker trusts the hash, so a second source under the same definition hash runs the compiled first one.
    await expect(run('() => 0', 2, [], 'h')).resolves.toEqual({ value: 3 })
    await expect(run('() => { globalThis.leak = 1; return typeof leak }')).resolves.toEqual({ value: 'number' })
    await expect(run('() => typeof leak')).resolves.toEqual({ value: 'undefined' })
    await expect(run('(args) => __name(() => args, "named")()', 'kept')).resolves.toEqual({ value: 'kept' })
    await expect(run('(_args, env) => env.limits')).resolves.toEqual({ value: limits })
    await expect(run('(_args, env) => "ripgrep" in env')).resolves.toEqual({ value: false })
    await expect(start(undefined, undefined, '/opt/dsh/rg').run('(_args, env) => env.ripgrep')).resolves.toEqual({ value: '/opt/dsh/rg' })
  })

  it('reports failures by name, message and string code', async () => {
    const { run } = start()
    await expect(run('() => { throw Object.assign(new TypeError("typed"), { code: "E_TYPED" }) }')).resolves
      .toEqual({ error: { name: 'TypeError', message: 'typed', code: 'E_TYPED' } })
    await expect(run('async () => { throw Object.assign(new Error("numbered"), { code: 7 }) }')).resolves
      .toEqual({ error: { name: 'Error', message: 'numbered' } })
    await expect(run('() => { throw "text" }')).resolves.toEqual({ error: { name: 'Error', message: 'text' } })
    await expect(run('1')).resolves
      .toEqual({ error: { name: 'TypeError', message: 'Execution host source must evaluate to a function' } })
    const syntax = await run('(')
    expect('error' in syntax && syntax.error.name).toBe('SyntaxError')
    await expect(run('() => () => 1')).resolves.toEqual({ error: { name: 'Error', message: uncloneable } })
    await expect(run('() => { throw Object.create(null) }')).resolves
      .toEqual({ error: { name: 'Error', message: 'Execution host run threw a value that cannot be described' } })
    await expect(run(() => 'described again')).resolves.toEqual({ value: 'described again' })
    // Fields that are not strings are sent as their text.
    await expect(run('() => { throw Object.assign(new Error("bad name"), { name: 42 }) }')).resolves
      .toEqual({ error: { name: '42', message: 'bad name' } })
  })

  it('fails the run in progress with an exception no code caught, and reports one between runs', async () => {
    const written = stderr()
    const started = Promise.withResolvers<undefined>()
    const later = Promise.withResolvers<number>()
    const { run, send, handlers } = start((request) => {
      if (request.type === 'call' && request.method === 'started') started.resolve(undefined)
      if (request.type === 'call' && request.method === 'later') later.resolve(request.id)
      return request.type === 'call' && request.method === 'started' ? { value: null } : undefined
    })
    const failing = run(async (_args: null, env) => {
      await env.origin.started!()
      return await env.origin.later!()
    }, null, ['started', 'later'])
    await started.promise
    const id = await later.promise
    // The worker's `process` delivers exceptions no code caught to this handler.
    handlers.uncaughtException(Object.assign(new RangeError('thrown by a callback'), { code: 'E_CALLBACK' }))
    await expect(failing).resolves.toEqual({ error: { name: 'RangeError', message: 'thrown by a callback', code: 'E_CALLBACK' } })
    // The failed run's function settles later without sending a second outcome, which the next run would receive.
    send({ type: 'settle', id, outcome: { value: 'late' } })
    handlers.uncaughtException(new Error('left over from a finished run'))
    handlers.unhandledRejection('dropped')
    await expect(run(() => 'still serving')).resolves.toEqual({ value: 'still serving' })
    expect(written.join('')).toBe([
      'execution host worker: uncaught exception outside a run: left over from a finished run\n',
      'execution host worker: unhandled rejection: dropped\n',
    ].join(''))
  })

  it('ends the timers of AbortSignal.timeout with their run and keeps the rest of AbortSignal', async () => {
    directory = await mkdtemp(join(tmpdir(), 'dsh-exec-host-worker-'))
    const { run } = start()
    await expect(run(async () => {
      const fired = await new Promise((resolve) => {
        AbortSignal.timeout(1).addEventListener('abort', (event) => { resolve(((event.target as AbortSignal).reason as Error).name) })
      })
      const invalid = (() => {
        try {
          AbortSignal.timeout(-1)
          return 'accepted'
        } catch (error) {
          return (error as Error).message
        }
      })()
      return { fired, invalid, any: AbortSignal.any([AbortSignal.abort()]).aborted, instance: AbortSignal.abort() instanceof AbortSignal }
    })).resolves.toEqual({
      value: { fired: 'TimeoutError', invalid: 'AbortSignal.timeout requires an integer delay from 0 to 4294967295; received -1', any: true, instance: true },
    })
    const late = join(directory, 'late')
    await expect(run((file: string, env) => {
      AbortSignal.timeout(20).addEventListener('abort', () => { void env.fs.writeFile(file, 'fired') })
      return 'ended'
    }, late)).resolves.toEqual({ value: 'ended' })
    await new Promise(resolve => setTimeout(resolve, 100))
    await expect(access(late)).rejects.toThrow('ENOENT')
  })

  it('relays exec and origin requests with ids that grow across runs', async () => {
    const { run, requests, send } = start((request) => {
      if (request.type === 'exec') {
        return request.argv[0] === 'missing'
          ? { error: { name: 'Error', message: 'spawn missing ENOENT', code: 'ENOENT' } }
          : { value: { exitCode: 0, signal: null, stdout: 'out', stderr: '' } }
      }
      if (request.method === 'later') return undefined
      if (request.method === 'fail') return { error: { name: 'RemoteRequestError', message: 'refused' } }
      return { value: request.params ?? 'omitted' }
    })
    await expect(run(async (_args: null, env) => {
      const failed = await env.exec(['missing']).catch((error: unknown) => {
        const { name, message, code } = error as NodeJS.ErrnoException
        return { name, message, code }
      })
      const unsent = await env.origin.echo!(() => 1).catch((error: unknown) => (error as Error).message)
      // A request this run leaves unanswered settles only when its own reply arrives.
      void env.origin.later!()
      const refused = await env.origin.fail!().catch((error: unknown) => {
        const { name, message, code } = error as NodeJS.ErrnoException
        return { name, message, coded: code !== undefined }
      })
      return [await env.exec(['node', '-v'], { cwd: '/tmp', input: 'in' }), failed, unsent, refused, await env.origin.echo!('text'), await env.origin.echo!()]
    }, null, ['echo', 'later', 'fail'])).resolves.toEqual({
      value: [
        { exitCode: 0, signal: null, stdout: 'out', stderr: '' }, { name: 'Error', message: 'spawn missing ENOENT', code: 'ENOENT' },
        uncloneable, { name: 'RemoteRequestError', message: 'refused', coded: false }, 'text', 'omitted',
      ],
    })
    await expect(run((_args: null, env) => env.origin.echo!('second'), null, ['echo'])).resolves.toEqual({ value: 'second' })
    expect(requests).toEqual([
      { type: 'exec', id: 1, argv: ['missing'], options: { cwd: undefined, input: undefined } },
      { type: 'call', id: 3, method: 'later', params: undefined },
      { type: 'call', id: 4, method: 'fail', params: undefined },
      { type: 'exec', id: 5, argv: ['node', '-v'], options: { cwd: '/tmp', input: 'in' } },
      { type: 'call', id: 6, method: 'echo', params: 'text' },
      { type: 'call', id: 7, method: 'echo', params: undefined },
      { type: 'call', id: 8, method: 'echo', params: 'second' },
    ])
    // Replies to unknown or finished requests change nothing.
    send({ type: 'settle', id: 3, outcome: { value: 'late' } })
    send({ type: 'settle', id: 999, outcome: { error: { name: 'Error', message: 'unknown' } } })
    await expect(run(() => 'still serving')).resolves.toEqual({ value: 'still serving' })
  })

  it('aborts env.signal with the forwarded reason and refuses requests after cancellation or the end of the run', async () => {
    directory = await mkdtemp(join(tmpdir(), 'dsh-exec-host-worker-'))
    const { run, requests, send } = start(() => undefined)
    // A cancellation that reaches an idle worker changes nothing.
    send({ type: 'cancel', reason: { name: 'Error', message: 'nothing to cancel' } })
    const cancelled = run(async (_args: null, env) => {
      await new Promise((resolve) => { env.signal.addEventListener('abort', resolve) })
      const { name, message, code } = env.signal.reason as NodeJS.ErrnoException
      const refused = await env.exec(['after']).catch((error: unknown) => (error as Error).message)
      return { name, message, code, refused }
    })
    send({ type: 'cancel', reason: { name: 'AbortError', message: 'stop', code: 'E_STOP' } })
    await expect(cancelled).resolves.toEqual({ value: { name: 'AbortError', message: 'stop', code: 'E_STOP', refused: 'stop' } })
    const refusal = join(directory, 'refusal')
    await expect(run((file: string, env) => {
      void env.fs.stat(file).catch(async () => {
        const message = await env.origin.late!().then(() => 'sent', (error: unknown) => (error as Error).message)
        await env.fs.writeFile(file, message)
      })
      return env.signal.aborted
    }, refusal, ['late'])).resolves.toEqual({ value: false })
    await vi.waitFor(async () => { expect(await readFile(refusal, 'utf8')).toBe('Execution host run finished') })
    expect(requests).toEqual([])
  })

  it('clears pending timers when a run ends and never starts timers for code that outlives its run', async () => {
    directory = await mkdtemp(join(tmpdir(), 'dsh-exec-host-worker-'))
    const { run } = start()
    const files = { marker: join(directory, 'marker'), late: join(directory, 'late'), pending: join(directory, 'pending') }
    await expect(run(async (paths: { marker: string; late: string; pending: string }, env) => {
      const order: string[] = []
      const cleared = setTimeout(() => { order.push('cleared') }, 0)
      clearTimeout(cleared)
      await new Promise((resolve) => { setTimeout((...values: unknown[]) => { order.push(values.join(' ')); resolve(null) }, 1, 'timer', 'arguments') })
      let ticks = 0
      await new Promise((resolve) => {
        const interval = setInterval(() => {
          if (++ticks < 2) return
          clearInterval(interval)
          resolve(null)
        }, 1)
      })
      const invalid = (() => {
        try {
          // oxlint-disable-next-line typescript/no-implied-eval -- a callback that is not a function must be refused.
          setTimeout(null as never, 1)
          return 'accepted'
        } catch (error) {
          return (error as Error).message
        }
      })()
      let fired = 0
      const refreshed = await new Promise<NodeJS.Timeout>((resolve) => {
        const timer = setTimeout(() => {
          if (++fired > 1) void env.fs.writeFile(paths.pending, 'refreshed')
          resolve(timer)
        }, 1)
      })
      // Refreshing a timeout that already fired schedules it again within this run.
      refreshed.refresh()
      setTimeout(() => { void env.fs.writeFile(paths.pending, 'fired') }, 20)
      setInterval(() => { void env.fs.writeFile(paths.pending, 'fired') }, 20)
      void env.fs.writeFile(paths.marker, 'outlived').then(() => {
        setTimeout(() => { void env.fs.writeFile(paths.late, 'fired') }, 0)
      })
      return { order, ticks, invalid }
    }, files)).resolves.toEqual({ value: { order: ['timer arguments'], ticks: 2, invalid: 'setTimeout requires a callback function' } })
    await vi.waitFor(async () => { expect(await readFile(files.marker, 'utf8')).toBe('outlived') })
    await new Promise(resolve => setTimeout(resolve, 100))
    await expect(access(files.late)).rejects.toThrow('ENOENT')
    await expect(access(files.pending)).rejects.toThrow('ENOENT')
  })
})


describe('sandbox policy of a run', () => {
  it('reports the run policy and answers canWrite against the resolved path', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const outsideFile = join(outside, 'file.txt')
    await writeFile(outsideFile, 'outside')
    const { run } = start(undefined, workspaceWrite(workspace))
    await expect(run(async (paths: { inside: string; outside: string; missing: string; relative: string }, env) => ({
      mode: env.sandbox.mode,
      enforcement: env.sandbox.enforcement,
      workspaceRoot: env.sandbox.workspaceRoot,
      additional: env.sandbox.additionalWritableRoots,
      inside: await env.sandbox.canWrite(paths.inside),
      outside: await env.sandbox.canWrite(paths.outside),
      missing: await env.sandbox.canWrite(paths.missing),
      // A relative path resolves against the daemon's working directory, which is outside this workspace.
      relative: await env.sandbox.canWrite(paths.relative),
    }), {
      inside: join(workspace, 'new.txt'),
      outside: outsideFile,
      missing: join(workspace, 'a/b/c.txt'),
      relative: 'file.txt',
    })).resolves.toEqual({
      value: {
        mode: 'workspace-write',
        enforcement: 'full',
        workspaceRoot: workspace,
        additional: [],
        inside: true,
        outside: false,
        missing: true,
        relative: false,
      },
    })
  })

  it('permits writes inside the workspace root and refuses one outside it with the path, mode and roots', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const outsideFile = join(outside, 'file.txt')
    const { run } = start(undefined, workspaceWrite(workspace))
    await expect(run(async (paths: { inside: string; nested: string; outside: string }, env) => {
      await env.fs.writeFile(paths.inside, 'ok')
      // A directory that does not exist yet is created inside the root, so its missing suffix still resolves there.
      await env.fs.mkdir(paths.nested, { recursive: true })
      await env.fs.writeFile(new URL(`file://${paths.inside}`), 'via url')
      const read = await env.fs.readFile(paths.inside, 'utf8')
      const refusal = await env.fs.writeFile(paths.outside, 'no')
        .then(() => undefined, (error: unknown) => error as NodeJS.ErrnoException)
      const url = await env.fs.writeFile(new URL(`file://${paths.outside}`), 'no')
        .then(() => undefined, (error: unknown) => error as NodeJS.ErrnoException)
      // A buffer names the same path as the string, so it is fenced too.
      const buffered = await env.fs.writeFile(Buffer.from(paths.outside), 'no')
        .then(() => undefined, (error: unknown) => error as NodeJS.ErrnoException)
      return { read, refusal: refusal?.message, code: refusal?.code, url: url?.code, buffered: buffered?.code }
    }, { inside: join(workspace, 'ok.txt'), nested: join(workspace, 'nested/deeper'), outside: outsideFile })).resolves.toEqual({
      value: {
        read: 'via url',
        refusal: `cannot writeFile "${outsideFile}": file access denied under workspace-write mode; writable roots: ${workspace}`,
        code: SANDBOX_DENIED,
        url: SANDBOX_DENIED,
        buffered: SANDBOX_DENIED,
      },
    })
  })

  it('refuses a path that escapes through .. , a symlink or a hard link by where it really is', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const outsideFile = join(outside, 'file.txt')
    await writeFile(outsideFile, 'outside')
    const link = join(workspace, 'link.txt')
    await symlink(outsideFile, link)
    // A link that resolves through itself makes the real-path lookup fail instead of answering.
    const loop = join(workspace, 'loop.txt')
    await symlink('loop.txt', loop)
    const { run } = start(undefined, workspaceWrite(workspace))
    await expect(run(async (paths: { escape: string; link: string; outside: string; hard: string; loop: string }, env) => {
      const refused = (error: unknown): string => (error as Error).message
      return {
        dotdot: await env.fs.writeFile(paths.escape, 'no').catch(refused),
        symlink: await env.fs.writeFile(paths.link, 'no').catch(refused),
        hard: await env.fs.link(paths.outside, paths.hard).catch(refused),
        // Writing through the link is the same file: the read side is unconfined, the write side is resolved.
        read: await env.fs.readFile(paths.link, 'utf8'),
        loop: await env.sandbox.canWrite(paths.loop).catch((error: unknown) => (error as NodeJS.ErrnoException).code),
      }
    }, {
      // Spelled, not normalized: the guard reports where the path really is beside where it was sent.
      escape: `${workspace}/../escape.txt`,
      link,
      outside: outsideFile,
      hard: join(workspace, 'hard.txt'),
      loop,
    })).resolves.toEqual({
      value: {
        dotdot: `cannot writeFile "${workspace}/../escape.txt" (resolves to "${join(dirname(workspace), 'escape.txt')}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        symlink: `cannot writeFile "${link}" (resolves to "${outsideFile}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        hard: `cannot link "${outsideFile}": file access denied under workspace-write mode; writable roots: ${workspace}`,
        read: 'outside',
        loop: 'ELOOP',
      },
    })
  })

  it('resolves a dangling symbolic link to where a write through it would land', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const outsideFile = join(outside, 'file.txt')
    await writeFile(outsideFile, 'outside')
    await writeFile(join(workspace, 'file.txt'), 'inside')
    const links = {
      escaping: join(workspace, 'escaping.txt'),
      // The target's directory is missing too, so its missing suffix is kept under the nearest existing ancestor.
      deep: join(workspace, 'deep.txt'),
      // A dangling link to a dangling link resolves through both.
      chained: join(workspace, 'chained.txt'),
      // A missing path under a dangling directory link keeps its suffix beneath the link's target.
      directory: join(workspace, 'linked-dir'),
      staying: join(workspace, 'staying.txt'),
    }
    await symlink(join(outside, 'target.txt'), links.escaping)
    await symlink(join(outside, 'missing-dir', 'target.txt'), links.deep)
    await symlink('escaping.txt', links.chained)
    await symlink(join(outside, 'absent-dir'), links.directory)
    await symlink('created.txt', links.staying)
    const { run } = start(undefined, workspaceWrite(workspace))
    await expect(run(async (paths: typeof links & { nested: string; insideChild: string; outsideChild: string }, env) => {
      const refused = (error: unknown): string => (error as Error).message
      const opened = await env.fs.open(paths.escaping, 'w').then(async (handle) => {
        await handle.close()
        return 'opened'
      }, refused)
      return {
        write: await env.fs.writeFile(paths.escaping, 'no').then(() => 'written', refused),
        append: await env.fs.appendFile(paths.escaping, 'no').then(() => 'written', refused),
        opened,
        deep: await env.fs.writeFile(paths.deep, 'no').then(() => 'written', refused),
        chained: await env.fs.writeFile(paths.chained, 'no').then(() => 'written', refused),
        nested: await env.fs.mkdir(paths.nested, { recursive: true }).then(() => 'made', refused),
        escapingCanWrite: await env.sandbox.canWrite(paths.escaping),
        staying: await env.fs.writeFile(paths.staying, 'created').then(() => 'written', refused),
        // A component that exists but is not a directory is no link either: what lies below it is missing.
        insideChild: await env.sandbox.canWrite(paths.insideChild),
        outsideChild: await env.sandbox.canWrite(paths.outsideChild),
      }
    }, {
      ...links,
      nested: join(links.directory, 'sub'),
      insideChild: join(workspace, 'file.txt', 'child'),
      outsideChild: join(outsideFile, 'child'),
    })).resolves.toEqual({
      value: {
        write: `cannot writeFile "${links.escaping}" (resolves to "${join(outside, 'target.txt')}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        append: `cannot appendFile "${links.escaping}" (resolves to "${join(outside, 'target.txt')}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        opened: `cannot open "${links.escaping}" (resolves to "${join(outside, 'target.txt')}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        deep: `cannot writeFile "${links.deep}" (resolves to "${join(outside, 'missing-dir', 'target.txt')}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        chained: `cannot writeFile "${links.chained}" (resolves to "${join(outside, 'target.txt')}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        nested: `cannot mkdir "${join(links.directory, 'sub')}" (resolves to "${join(outside, 'absent-dir', 'sub')}"): file access denied under workspace-write mode; writable roots: ${workspace}`,
        escapingCanWrite: false,
        staying: 'written',
        insideChild: true,
        outsideChild: false,
      },
    })
    // Nothing reached the outside directory, and the write through the link inside created its target.
    expect(await readdir(outside)).toEqual(['file.txt'])
    expect(await readFile(join(workspace, 'created.txt'), 'utf8')).toBe('created')
  })

  it('fences readFile only when its options name a writing flag', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const outsideFile = join(outside, 'file.txt')
    await writeFile(outsideFile, 'outside')
    const { run } = start(undefined, workspaceWrite(workspace))
    await expect(run(async (paths: { outside: string; absent: string; inside: string }, env) => {
      const refused = (error: unknown): string => (error as Error).message
      const code = (error: unknown): unknown => (error as NodeJS.ErrnoException).code
      return {
        truncating: await env.fs.readFile(paths.outside, { flag: 'w' }).then(() => 'read', refused),
        appending: await env.fs.readFile(paths.absent, { flag: 'a' }).then(() => 'read', code),
        updating: await env.fs.readFile(paths.outside, { flag: 'r+' }).then(() => 'read', code),
        plain: (await env.fs.readFile(paths.outside)).toString('utf8'),
        utf8: await env.fs.readFile(paths.outside, 'utf8'),
        // An encoding that starts with "a" is not the append flag.
        ascii: await env.fs.readFile(paths.outside, 'ascii'),
        reading: await env.fs.readFile(paths.outside, { flag: 'r', encoding: 'utf8' }),
        encoding: await env.fs.readFile(paths.outside, { encoding: 'utf8' }),
        // Inside the roots a writing flag is admitted and has its effect.
        inside: await env.fs.readFile(paths.inside, { flag: 'a+', encoding: 'utf8' }),
      }
    }, { outside: outsideFile, absent: join(outside, 'absent.txt'), inside: join(workspace, 'inside.txt') })).resolves.toEqual({
      value: {
        truncating: `cannot readFile "${outsideFile}": file access denied under workspace-write mode; writable roots: ${workspace}`,
        appending: SANDBOX_DENIED,
        updating: SANDBOX_DENIED,
        plain: 'outside',
        utf8: 'outside',
        ascii: 'outside',
        reading: 'outside',
        encoding: 'outside',
        inside: '',
      },
    })
    expect(await readFile(outsideFile, 'utf8')).toBe('outside')
    expect(await readdir(outside)).toEqual(['file.txt'])
    expect(await readFile(join(workspace, 'inside.txt'), 'utf8')).toBe('')

    const reader = start(undefined, readOnly(workspace))
    await expect(reader.run(async (file: string, env) => ({
      write: await env.fs.readFile(file, { flag: 'w' }).then(() => 'read', (error: unknown) => (error as Error).message),
      read: await env.fs.readFile(file, 'utf8'),
    }), outsideFile)).resolves.toEqual({
      value: { write: `cannot readFile "${outsideFile}": file access denied under read-only mode`, read: 'outside' },
    })
    expect(await readFile(outsideFile, 'utf8')).toBe('outside')
  })

  it('fences the members Node added beside the ones it already refused', async () => {
    // Both exist only on newer Node lines and one is a no-op on Linux, so the fence must refuse before either
    // platform detail matters; a member this Node does not have is skipped.
    const members = new Set(Object.keys(fsPromises))
    const present = { mkdtempDisposable: members.has('mkdtempDisposable'), lchmod: members.has('lchmod') }
    const workspace = await tempDir()
    await writeFile(join(workspace, 'existing.txt'), 'text')
    const { run } = start(undefined, readOnly(workspace))
    await expect(run(async (paths: { prefix: string; existing: string; present: typeof present }, env) => {
      // Read through `Reflect` because the shipped Node types predate these members and mark one deprecated.
      const member = (name: string): ((...args: readonly unknown[]) => Promise<unknown>) | undefined => {
        const value: unknown = Reflect.get(env.fs, name)
        return typeof value === 'function' ? value as (...args: readonly unknown[]) => Promise<unknown> : undefined
      }
      const message = (error: unknown): string => (error as Error).message
      const mkdtempDisposable = member('mkdtempDisposable')
      const lchmod = member('lchmod')
      return {
        mkdtempDisposable: paths.present.mkdtempDisposable && mkdtempDisposable !== undefined
          ? await mkdtempDisposable(paths.prefix).then(() => undefined, message)
          : 'absent',
        lchmod: paths.present.lchmod && lchmod !== undefined
          ? await lchmod(paths.existing, 0o600).then(() => undefined, message)
          : 'absent',
      }
    }, { prefix: join(workspace, 'disposable-'), existing: join(workspace, 'existing.txt'), present })).resolves.toEqual({
      value: {
        mkdtempDisposable: present.mkdtempDisposable
          ? `cannot mkdtempDisposable "${join(workspace, 'disposable-')}": file access denied under read-only mode`
          : 'absent',
        lchmod: present.lchmod
          ? `cannot lchmod "${join(workspace, 'existing.txt')}": file access denied under read-only mode`
          : 'absent',
      },
    })
  })

  it('refuses every write-class operation under read-only and lets reads through', async () => {
    const workspace = await tempDir()
    await writeFile(join(workspace, 'existing.txt'), 'text')
    const { run } = start(undefined, readOnly(workspace))
    await expect(run(async (paths: { existing: string; added: string; dir: string }, env) => {
      const refusal = await env.fs.writeFile(paths.added, 'no')
        .then(() => undefined, (error: unknown) => error as NodeJS.ErrnoException)
      return {
        read: await env.fs.readFile(paths.existing, 'utf8'),
        write: refusal?.message,
        code: refusal?.code,
        unlink: await env.fs.unlink(paths.existing).catch((error: unknown) => (error as Error).message),
        truncated: await env.fs.truncate(paths.existing, 0).catch((error: unknown) => (error as Error).message),
        // A read-only handle still reads, but its mutating members are fenced like the path-based ones.
        handle: await (async () => {
          const handle = await env.fs.open(paths.existing, 'r')
          try {
            return {
              text: await handle.readFile('utf8'),
              chmod: await handle.chmod(0o600).then(() => undefined, (error: unknown) => (error as Error).message),
              utimes: await handle.utimes(new Date(0), new Date(0)).then(() => undefined, (error: unknown) => (error as Error).message),
            }
          } finally { await handle.close() }
        })(),

        // A symbol-named member is neither a path nor a fenced operation.
        tag: Object.prototype.toString.call(env.fs),
        canWrite: await env.sandbox.canWrite(paths.added),
      }
    }, { existing: join(workspace, 'existing.txt'), added: join(workspace, 'added.txt'), dir: workspace })).resolves.toEqual({
      value: {
        read: 'text',
        write: `cannot writeFile "${join(workspace, 'added.txt')}": file access denied under read-only mode`,
        code: SANDBOX_DENIED,
        unlink: `cannot unlink "${join(workspace, 'existing.txt')}": file access denied under read-only mode`,
        truncated: `cannot truncate "${join(workspace, 'existing.txt')}": file access denied under read-only mode`,
        handle: {
          text: 'text',
          chmod: `cannot open.chmod "${join(workspace, 'existing.txt')}": file access denied under read-only mode`,
          utimes: `cannot open.utimes "${join(workspace, 'existing.txt')}": file access denied under read-only mode`,
        },
        tag: '[object Object]',
        canWrite: false,
      },
    })
  })

  it('fences open by its write flags and leaves an unconfined run untouched', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const outsideFile = join(outside, 'file.txt')
    await writeFile(outsideFile, 'outside')
    const confined = start(undefined, workspaceWrite(workspace))
    await expect(confined.run(async (paths: { outside: string; inside: string }, env) => {
      const { outside: path } = paths
      const refused = await env.fs.open(path, 'w').then(() => undefined, (error: unknown) => (error as Error).message)
      const numeric = await env.fs.open(path, 0o2).then(() => undefined, (error: unknown) => (error as Error).message)
      const readable = await (async () => {
        const handle = await env.fs.open(path, 'r')
        try { return await handle.readFile('utf8') } finally { await handle.close() }
      })()
      // A path form this face does not document is Node's own failure, not a policy decision.
      const invalid = await env.fs.writeFile(1 as never, 'no').then(() => undefined, (error: unknown) => (error as NodeJS.ErrnoException).code)
      // A read-only handle reaches its real members once the fence admits the path, and a member naming a path outside
      // the roots is refused before it runs. Writing through a read-only descriptor is the kernel's EBADF, not the policy.
      await env.fs.writeFile(paths.inside, 'written')
      const readableHandle = await env.fs.open(paths.inside, 'r')
      const member = await readableHandle.write('x').then(() => 'wrote', (error: unknown) => (error as NodeJS.ErrnoException).code)
      await readableHandle.close()
      const outsideHandle = await env.fs.open(path, 'r')
      const refusedMember = await outsideHandle.utimes(new Date(0), new Date(0))
        .then(() => undefined, (error: unknown) => (error as Error).message)
      await outsideHandle.close()
      return {
        refused, numeric, readable, invalid, written: await env.fs.readFile(paths.inside, 'utf8'), member, refusedMember,
      }
    }, { outside: outsideFile, inside: join(workspace, 'inside.txt') })).resolves.toEqual({
      value: {
        refused: `cannot open "${outsideFile}": file access denied under workspace-write mode; writable roots: ${workspace}`,
        numeric: `cannot open "${outsideFile}": file access denied under workspace-write mode; writable roots: ${workspace}`,
        readable: 'outside',
        invalid: 'ERR_INVALID_ARG_TYPE',
        written: 'written',
        member: 'EBADF',
        refusedMember: `cannot open.utimes "${outsideFile}": file access denied under workspace-write mode; writable roots: ${workspace}`,
      },
    })
    const free = start(undefined, unconfined(outside))
    await expect(free.run(async (paths: { file: string; added: string }, env) => {
      await env.fs.writeFile(paths.added, 'free')
      return { added: await env.fs.readFile(paths.added, 'utf8'), canWrite: await env.sandbox.canWrite(paths.file), mode: env.sandbox.mode }
    }, { file: outsideFile, added: join(outside, 'added.txt') })).resolves.toEqual({
      value: { added: 'free', canWrite: true, mode: 'danger-full-access' },
    })
    expect(await readFile(join(outside, 'added.txt'), 'utf8')).toBe('free')
  })

  it('gives a run a policy it cannot widen', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const outsideFile = join(outside, 'file.txt')
    const { run } = start(undefined, workspaceWrite(workspace))
    await expect(run(async (paths: { file: string; root: string }, env) => {
      const path = paths.file
      const relaxed = (() => {
        try {
          (env.sandbox as { mode: string }).mode = 'danger-full-access'
          return env.sandbox.mode
        } catch (error) {
          return (error as Error).name
        }
      })()
      const widened = (() => {
        try {
          (env.sandbox.additionalWritableRoots as string[]).push(paths.root)
          return env.sandbox.additionalWritableRoots.length
        } catch (error) {
          return (error as Error).name
        }
      })()
      const refused = await env.fs.writeFile(path, 'no').then(() => undefined, (error: unknown) => (error as Error).message)
      return { relaxed, widened, refused }
    }, { file: outsideFile, root: outside })).resolves.toEqual({
      value: {
        relaxed: 'workspace-write',
        widened: 'TypeError',
        refused: `cannot writeFile "${outsideFile}": file access denied under workspace-write mode; writable roots: ${workspace}`,
      },
    })
  })
})

describe('env.files inside a run', () => {
  it('supports resolve, processPath, stat, lstat, listDir, readText, streamText, readBytes, writeText, writeBytes, editText, deleteFile, and moveFile', async () => {
    const dir = await tempDir()
    const linkPath = join(dir, 'sym.txt')
    const brokenLink = join(dir, 'broken.txt')
    await symlink(join(dir, 'missing-target.txt'), brokenLink)
    const { run } = start(undefined, unconfined(dir), undefined, fileOperation, { maxMessageBytes: 65_536 })
    const outcome = await run(async (args: { dir: string; linkPath: string }, env) => {
      const fileTarget = await env.files.resolve('hello.txt', { cwd: args.dir })
      const absentStat = await env.files.stat(fileTarget)
      const absentLstat = await env.files.lstat('hello.txt', { cwd: args.dir })
      const created = await env.files.writeText(fileTarget, 'alpha\r\nbeta\r\n', { kind: 'createIfAbsent' })
      const statAfterWrite = await env.files.stat(fileTarget)
      const lstatAfterWrite = await env.files.lstat('hello.txt', { cwd: args.dir })
      const processPath = env.files.processPath(fileTarget)
      const text = await env.files.readText(fileTarget)
      const chunks: string[] = []
      for await (const chunk of await env.files.streamText(fileTarget)) chunks.push(chunk)
      const rawBytes = await env.files.readBytes(fileTarget, undefined, 64)
      const edited = await env.files.editText(
        fileTarget,
        { oldString: 'beta', newString: 'gamma', replaceAll: false },
        { version: created.version },
      )
      await env.fs.symlink(processPath, args.linkPath)
      const symLstat = await env.files.lstat(args.linkPath)
      const dirTarget = await env.files.resolve(args.dir)
      const listed = await env.files.listDir(dirTarget)

      const binTarget = await env.files.resolve('data.bin', { cwd: args.dir })
      const writtenBytes = await env.files.writeBytes(binTarget, new Uint8Array([0, 1, 2, 255]))
      const readBackBytes = await env.files.readBytes(binTarget, undefined, 16)
      const notTextCode = await env.files.readText(binTarget).then(() => null, (error: unknown) => (error as { code?: unknown }).code)
      const tooLargeCode = await env.files.readBytes(binTarget, undefined, 2)
        .then(() => null, (error: unknown) => (error as { code?: unknown }).code)

      const movedTarget = await env.files.resolve('moved.txt', { cwd: args.dir })
      const moved = await env.files.moveFile(fileTarget, movedTarget, {
        expectedSource: { version: edited.version },
        expectedDestination: { kind: 'createIfAbsent' },
      })
      const movedText = await env.files.readText(movedTarget)
      const deleted = await env.files.deleteFile(movedTarget, { version: moved.destination.version })
      const deletedStat = await env.files.stat(movedTarget)

      return {
        absentStat,
        absentLstat,
        createdOp: created.operation,
        createdAfter: created.after,
        statType: statAfterWrite?.type,
        statSize: statAfterWrite?.size,
        lstatType: lstatAfterWrite?.type,
        processPath,
        text,
        streamed: chunks.join(''),
        rawBytesLen: rawBytes.byteLength,
        editedBefore: edited.before,
        editedAfter: edited.after,
        symLstatType: symLstat?.type,
        listed: listed.map(entry => ({ name: entry.name, type: entry.type, hasVersion: entry.version !== undefined, size: entry.size })),
        writtenBytesOp: writtenBytes.operation,
        readBackBytes: [...readBackBytes],
        notTextCode,
        tooLargeCode,
        movedSourceDeleted: moved.sourceDeleted,
        movedSourceBefore: moved.sourceBefore,
        movedDestOp: moved.destination.operation,
        movedText,
        deletedBefore: deleted.before,
        deletedStat,
      }
    }, { dir, linkPath })
    expect(outcome).toEqual({
      value: {
        absentStat: undefined,
        absentLstat: undefined,
        createdOp: 'create',
        createdAfter: 'alpha\nbeta\n',
        statType: 'file',
        statSize: 13,
        lstatType: 'file',
        processPath: join(dir, 'hello.txt'),
        text: 'alpha\r\nbeta\r\n',
        streamed: 'alpha\r\nbeta\r\n',
        rawBytesLen: 13,
        editedBefore: 'alpha\nbeta\n',
        editedAfter: 'alpha\ngamma\n',
        symLstatType: 'symlink',
        listed: [
          { name: 'broken.txt', type: 'other', hasVersion: false, size: undefined },
          { name: 'hello.txt', type: 'file', hasVersion: true, size: 14 },
          { name: 'sym.txt', type: 'file', hasVersion: true, size: 14 },
        ],
        writtenBytesOp: 'create',
        readBackBytes: [0, 1, 2, 255],
        notTextCode: 'FS_NOT_TEXT',
        tooLargeCode: 'FS_TOO_LARGE',
        movedSourceDeleted: true,
        movedSourceBefore: 'alpha\ngamma\n',
        movedDestOp: 'create',
        movedText: 'alpha\r\ngamma\r\n',
        deletedBefore: 'alpha\ngamma\n',
        deletedStat: undefined,
      },
    })
  })

  it('enforces sandbox policy and reports FS_* error codes, moveFile edge cases, and abort checks', async () => {
    const workspace = await tempDir()
    const outside = await tempDir()
    const insideFile = join(workspace, 'inside.txt')
    const outsideFile = join(outside, 'outside.txt')
    await writeFile(insideFile, 'inside')
    await writeFile(outsideFile, 'outside')

    const { run } = start(undefined, workspaceWrite(workspace), undefined, fileOperation, { maxMessageBytes: 65_536 })
    const sandboxOutcome = await run(async (paths: { inside: string; outside: string; outsideNew: string }, env) => {
      const catchInfo = (promise: Promise<unknown>): Promise<unknown> =>
        promise.then(() => null, (error: unknown) => {
          const err = error as { name?: unknown; code?: unknown }
          return { name: err.name, code: err.code }
        })
      const insideTarget = await env.files.resolve(paths.inside)
      const outsideTarget = await env.files.resolve(paths.outside)
      const outsideNewTarget = await env.files.resolve(paths.outsideNew)
      const aborted = AbortSignal.abort(new Error('stopped'))
      return {
        readOutside: await env.files.readText(outsideTarget),
        writeOutside: await catchInfo(env.files.writeText(outsideNewTarget, 'nope')),
        deleteOutside: await catchInfo(env.files.deleteFile(outsideTarget)),
        moveOutsideSource: await catchInfo(env.files.moveFile(outsideTarget, insideTarget, {})),
        moveSameTarget: await catchInfo(env.files.moveFile(insideTarget, insideTarget, {})),
        moveWithHunks: await catchInfo(env.files.moveFile(insideTarget, outsideNewTarget, { hunks: [] })),
        streamMissing: await catchInfo(env.files.streamText(outsideNewTarget)),
        abortedResolve: await catchInfo(env.files.resolve(paths.inside, { signal: aborted })),
        abortedRead: await catchInfo(env.files.readText(insideTarget, aborted)),
      }
    }, { inside: insideFile, outside: outsideFile, outsideNew: join(outside, 'new.txt') })
    expect(sandboxOutcome).toEqual({
      value: {
        readOutside: 'outside',
        writeOutside: { name: 'FsError', code: 'FS_SANDBOX_DENIED' },
        deleteOutside: { name: 'FsError', code: 'FS_SANDBOX_DENIED' },
        moveOutsideSource: { name: 'FsError', code: 'FS_SANDBOX_DENIED' },
        moveSameTarget: { name: 'FsError', code: 'FS_SAME_TARGET' },
        moveWithHunks: { name: 'FsError', code: 'FS_IO_ERROR' },
        streamMissing: { name: 'FsError', code: 'FS_NOT_FOUND' },
        abortedResolve: { name: 'FsError', code: 'FS_ABORTED' },
        abortedRead: { name: 'FsError', code: 'FS_ABORTED' },
      },
    })

    // Exercise moveFile sourceFailure retention, basisMaxBytes overflow (sourceBefore = null), and post-call abort in checkedOp.
    const customFileOp: typeof fileOperation = (async (request, opEnv) => {
      if (request.op === 'move') {
        return {
          operation: 'create',
          version: 'v-moved',
          before: null,
          sourceFailure: { code: 'FS_PERMISSION_DENIED', message: 'cannot delete source' },
        }
      }
      return await fileOperation(request, opEnv)
    }) as typeof fileOperation
    // maxMessageBytes = 4108 leaves basisMaxBytes = 6, so 'inside' (6 bytes) passes load fits() yet yields sourceBefore: null.
    const smallLimits = { maxMessageBytes: 4108 }
    const custom = start(undefined, unconfined(workspace), undefined, customFileOp, smallLimits)
    const edgeOutcome = await custom.run(async (paths: { source: string; dest: string }, env) => {
      const src = await env.files.resolve(paths.source)
      const dst = await env.files.resolve(paths.dest)
      const moved = await env.files.moveFile(src, dst, {})
      return { moved }
    }, { source: insideFile, dest: join(workspace, 'dest.txt') })
    expect(edgeOutcome).toEqual({
      value: {
        moved: {
          sourceBefore: null,
          destination: { operation: 'create', version: 'v-moved', before: null, after: 'inside' },
          sourceDeleted: false,
          sourceFailure: { code: 'FS_PERMISSION_DENIED', message: 'cannot delete source' },
        },
      },
    })
    // Trigger post-op abort via the run's own cancellation signal while checkedOp awaits fileOp.
    const entered = Promise.withResolvers<undefined>()
    const midAbort = start(undefined, unconfined(workspace), undefined, async (request, opEnv) => {
      const res = await fileOperation(request, opEnv)
      if (request.op === 'stat') {
        entered.resolve(undefined)
        await new Promise<undefined>((resolve) => { opEnv.signal?.addEventListener('abort', () => { resolve(undefined) }, { once: true }) })
      }
      return res
    }, { maxMessageBytes: 65_536 })
    const pending = midAbort.run(async (file: string, env) => {
      const target = await env.files.resolve(file)
      return await env.files.stat(target)
    }, insideFile)
    await entered.promise
    midAbort.send({ type: 'cancel', reason: { name: 'AbortError', message: 'cancelled mid-stat' } })
    await expect(pending).resolves.toEqual({
      error: { name: 'FsError', message: 'stat aborted', code: 'FS_ABORTED' },
    })

    // Non-FS_* defects thrown by fileOp propagate unchanged without being relabeled as FsError.
    const defectWorker = start(undefined, unconfined(workspace), undefined, () => {
      throw new RangeError('unexpected defect')
    }, { maxMessageBytes: 65_536 })
    await expect(defectWorker.run((file: string, env) => env.files.resolve(file), insideFile)).resolves.toEqual({
      error: { name: 'RangeError', message: 'unexpected defect' },
    })
  })
})
