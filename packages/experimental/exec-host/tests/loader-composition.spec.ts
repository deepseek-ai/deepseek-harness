import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { PassThrough, Writable } from 'node:stream'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { daemonHome } from '../src/daemon.ts'
import { ExecHostHandle } from '../src/handle.ts'
import { daemonLaunchArgv } from '@deepseek-ai/dsh-exec-host-local/src/launch.ts'
import ExecHostRegistry, {
  type Config, type ExecHostConfirmation, type ExecHostDefineOptions, type ExecHostErrorCode, type ExecHostFunction,
  type ExecHostHandlers, type ExecHostOpenContext, type ExecHostRunner, type ExecHostValue,
} from '../src/index.ts'

const withCode = (code: ExecHostErrorCode): Record<string, string> =>
  expect.objectContaining({ name: 'ExecHostError', code }) as Record<string, string>

import { authReply } from './fixtures/auth.ts'
import { decodeFrames } from './fixtures/frames.ts'
import * as StdioTransport from './fixtures/stdio-transport.ts'
import { serveConnection } from '../src/daemon.ts'
import { SANDBOX_UNAVAILABLE } from '../src/errors.ts'
import {
  asError, EXEC_HOST_CAPABILITIES, EXEC_HOST_PROTOCOL_UNSUPPORTED, EXEC_HOST_PROTOCOL_VERSION, EXEC_HOST_REQUIRED_CAPABILITIES,
  RemoteRequestError, RpcPeer, type RpcHandler,
} from '../src/protocol.ts'
import { daemonCapability, probeRunner } from '../src/sandbox.ts'
import { shipped } from './fixtures/definitions.ts'
import { exists } from './fixtures/processes.ts'

/** Define `fn` and call it once, for tests of a single run. */
function runOnce<A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>(
  registry: ExecHostRegistry, handle: ExecHostHandle, fn: ExecHostFunction<A, NoInfer<H>>, args: A,
  options: ExecHostDefineOptions<T, H> & Parameters<ExecHostRunner<A, T>>[2],
): Promise<T> {
  return registry.define(fn, options)(handle, args, options)
}

const node = process.execPath
/** Limits of the in-process daemon peers some tests build. */
const peerLimits = { maxFrameBytes: 65536, maxMessageBytes: 65536, maxPending: 4, cancelGraceMs: 1000 }
/** A trust question whose English text is `detail`. */
const question = (detail: string): ExecHostConfirmation => ({ hostname: 'box', port: 22, keys: [], detail })
const daemonEntry = fileURLToPath(new URL('../src/daemon-entry.ts', import.meta.url))
let context: Context | undefined
let root: string | undefined
const selections = new WeakMap<Context, ExecHostHandle>()
const target = (ctx: Context): ExecHostHandle => selections.get(ctx)!

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** A tool split into daemon I/O, a host state change reached from the daemon, and model formatting. */
const readTracked = {
  name: 'test-read-tracked',
  inject: ['tools', 'execHosts'],
  apply(ctx: Context) {
    const read = new Set<string>()
    const readFile = ctx.execHosts.define(async ({ path, node }: { path: string; node: string }, env) => {
      const text = await env.fs.readFile(path, 'utf8')
      const first = await env.origin.markRead(path)
      const daemon = (await env.exec([node, '-e', 'process.stdout.write(String(process.ppid))'])).stdout
      return { text, first, daemon }
    }, {
      result: z.object({ text: z.string(), first: z.boolean(), daemon: z.string() }),
      handlers: {
        markRead: (path: string) => {
          const first = !read.has(path)
          read.add(path)
          return first
        },
      },
    })
    ctx.tools.register(defineTool({
      name: 'read_tracked',
      description: 'Read a file on the remote machine and record it as read.',
      parameters: { path: { type: 'string', required: true }, node: { type: 'string', required: true } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true }, first: { type: 'boolean', required: true }, daemon: { type: 'string', required: true } } },
        render: (args, value) => [{ type: 'text', text: `${args.path}${value.first ? '' : ' (read before)'}: ${value.text} [${value.daemon}]` }],
      },
      execute: (args, exec) => readFile(ExecHostHandle('local'), { path: args.path, node: args.node }, { signal: exec.signal }),
    }))
  },
}

// The daemon entry is TypeScript source, so its launch carries the tsx hook that maps workspace imports to `src/`.
const serve = [...daemonLaunchArgv(node, daemonEntry), 'serve', '--stdio']

async function boot(command: readonly string[], config: Partial<Config> & { execHost?: string } = {}, cwd?: string): Promise<Context> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-')))
  const { execHost = 'local', ...limits } = config
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
    ['@deepseek-ai/dsh-sandbox-local', LocalSandbox],
    ['@deepseek-ai/dsh-sandbox-policy', SandboxPolicyService],
    ['@deepseek-ai/dsh-exec-host', ExecHostRegistry],
    ['test-read-tracked', readTracked],
    ['test-stdio-transport', StdioTransport],
  ])
  const lines = [...modules.keys()].flatMap(name => [
    `- name: 'cordis:${name}'`,
    ...name === '@deepseek-ai/dsh-sandbox-policy' ? ['  config:', '    mode: danger-full-access'] : [],
    ...name === '@deepseek-ai/dsh-exec-host' ? ['  config:', `    ${JSON.stringify(limits)}`] : [],
    ...name === 'test-stdio-transport' ? ['  config:', `    ${JSON.stringify({ execHost: 'local', command, cwd: cwd ?? root })}`] : [],
  ])
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, lines.join('\n') + '\n')
  context = new Context()
  selections.set(context, ExecHostHandle(execHost))
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.use(Loader)
  context.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) context.loader.builtins[specifier] = plugin
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  for (const entry of context.loader.entries()) await entry.fiber
  return context
}

const text = (result: { content: { type: string; text?: string }[] }) => result.content.map(block => block.text ?? '').join('')
let nextCall = 0
const invoke = (ctx: Context, path: string, signal = new AbortController().signal) => executeToolFixture(ctx, {
  name: 'read_tracked', callId: ToolCallId(`call-${++nextCall}`), arguments: { path, node }, signal,
})

describe('execution host through real Loader composition', () => {
  it('runs daemon I/O, a host state change and formatting for each call in one long-lived daemon', async () => {
    const ctx = await boot(serve)
    const file = join(root!, 'note.txt')
    await writeFile(file, 'remote text')
    const first = await invoke(ctx, file)
    const second = await invoke(ctx, file)
    expect(first.isError).not.toBe(true)
    const daemon = (first.value as { daemon: string }).daemon
    expect(text(first)).toBe(`${file}: remote text [${daemon}]`)
    expect(text(second)).toBe(`${file} (read before): remote text [${daemon}]`)
    expect(Number(daemon)).not.toBe(process.pid)
  })

  it('calls typed handlers and preserves omitted parameters and undefined results', async () => {
    const ctx = await boot(serve)
    const recorded: string[] = []
    const record: (text: string) => void = text => recorded.push(text)
    const signal = new AbortController().signal
    const value = await runOnce(ctx.execHosts, target(ctx), async (_args, env) => ({
      marked: await env.origin.mark({ path: 'note.txt' }),
      optional: await env.origin.optional(),
      explicit: await env.origin.optional('text'),
      nullable: await env.origin.nullable(null),
      count: await env.origin.count(),
      notified: await env.origin.notify(),
      recorded: await env.origin.record('note.txt'),
    }), null, {
      signal,
      result: z.object({
        marked: z.boolean(), optional: z.string(), explicit: z.string(), nullable: z.boolean(),
        count: z.number(), notified: z.undefined(), recorded: z.number(),
      }),
      handlers: {
        mark: async (params: { path: string }, handlerSignal: AbortSignal) => {
          expect(handlerSignal.aborted).toBe(false)
          return params.path === 'note.txt'
        },
        optional: (params?: string) => params === undefined ? 'omitted' : params,
        nullable: (params: null) => params === null,
        count: () => 42,
        notify: () => {},
        record,
      },
    })
    expect(value).toEqual({ marked: true, optional: 'omitted', explicit: 'text', nullable: true, count: 42, notified: undefined, recorded: 1 })
    expect(Object.hasOwn(value, 'notified')).toBe(true)
    expect(recorded).toEqual(['note.txt'])
  })

  it('exposes own handlers, enumerable or not, as own origin methods and supports calls without a receiver', async () => {
    const ctx = await boot(serve)
    const signal = new AbortController().signal
    const handlers = {
      echo: (text: string) => text,
      toString: () => 'handler',
      ['__proto__']: () => true,
      hidden: () => 'hidden',
    }
    Object.defineProperty(handlers, 'hidden', { enumerable: false })
    const result = await runOnce(ctx.execHosts, target(ctx), async (_args, env) => {
      const origin = await Promise.resolve(env.origin)
      const { echo, toString: stringify } = origin
      return {
        keys: Object.keys(origin).sort(),
        echoed: await echo('text'),
        named: await stringify(),
        special: await origin.__proto__(),
        hidden: typeof origin.hidden,
      }
    }, null, {
      signal,
      result: z.object({
        keys: z.array(z.string()), echoed: z.string(), named: z.string(), special: z.boolean(), hidden: z.string(),
      }),
      handlers,
    })
    expect(result).toEqual({
      keys: ['__proto__', 'echo', 'hidden', 'toString'], echoed: 'text', named: 'handler', special: true, hidden: 'function',
    })
    await expect(runOnce(ctx.execHosts, target(ctx), (_args, env) => ({
      keys: Object.keys(env.origin),
      ownsConstructor: Object.hasOwn(env.origin, 'constructor'),
      nativeHelper: typeof env.origin.toString === 'function',
      thenable: 'then' in env.origin,
    }), null, {
      signal,
      result: z.object({ keys: z.array(z.string()), ownsConstructor: z.boolean(), thenable: z.boolean(), nativeHelper: z.boolean() }),
    })).resolves.toEqual({ keys: [], ownsConstructor: false, thenable: false, nativeHelper: true })
    await expect(runOnce(ctx.execHosts, target(ctx), (_args, env) => env.origin.then('text'), null, {
      signal, result: z.number(), handlers: { then: (text: string) => text.length },
    })).resolves.toBe(4)
  })

  it('fixes the handler names when defining and looks each handler up on its object when called', async () => {
    const ctx = await boot(serve)
    const handlers: Record<string, () => string> = { kept: () => 'kept', removed: () => 'removed' }
    const call = ctx.execHosts.define(async (_args: null, env) => ({
      methods: Object.keys(env.origin),
      kept: await env.origin.kept!(),
      removed: await env.origin.removed!().then(() => 'served', (error: unknown) => (error as Error).message),
    }), { result: z.object({ methods: z.array(z.string()), kept: z.string(), removed: z.string() }), handlers })
    handlers.kept = () => 'replaced'
    delete handlers.removed
    handlers.added = () => 'added'
    await expect(call(target(ctx), null, { signal: new AbortController().signal })).resolves
      .toEqual({ methods: ['kept', 'removed'], kept: 'replaced', removed: 'Unknown host handler: removed' })
  })

  it('lists provider metadata and executes different execution hosts concurrently', async () => {
    const ctx = await boot(serve)
    const second = join(root!, 'second')
    await mkdir(second)
    await ctx.loader.create({ name: 'cordis:test-stdio-transport', config: { execHost: 'build', command: serve, cwd: second } })
    await ctx.loader.await()
    expect(ctx.execHosts.list()).toEqual([
      { handle: 'local', displayName: 'local' }, { handle: 'build', displayName: 'build' },
    ])
    expect(ctx.execHosts.get(ExecHostHandle('build'))).toEqual({ handle: 'build', displayName: 'build' })
    // One definition runs in whichever execution host each call names.
    const write = ctx.execHosts.define(async (text: string, env) => {
      await env.fs.writeFile(env.path.join(env.cwd, 'written.txt'), text)
      return env.cwd
    }, { result: z.string() })
    const options = { signal: new AbortController().signal }
    await expect(Promise.all([
      write(ExecHostHandle('local'), 'local output', options),
      write(ExecHostHandle('build'), 'build output', options),
    ])).resolves.toEqual([root, second])
    expect(await readFile(join(root!, 'written.txt'), 'utf8')).toBe('local output')
    expect(await readFile(join(second, 'written.txt'), 'utf8')).toBe('build output')
  })

  it('keeps concurrent calls of one definition and their handler signals separate', async () => {
    const ctx = await boot(serve)
    const entered = new Map<string, AbortSignal>()
    const bothEntered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const echo = ctx.execHosts.define(async (label: string, env) => {
      await env.origin.hold(label)
      return label
    }, {
      result: z.string(),
      handlers: {
        hold: async (label: string, signal: AbortSignal) => {
          entered.set(label, signal)
          if (entered.size === 2) bothEntered.resolve(undefined)
          await Promise.race([release.promise, new Promise((resolve) => { signal.addEventListener('abort', resolve) })])
        },
      },
    })
    const first = new AbortController()
    const cancelled = echo(target(ctx), 'first', { signal: first.signal })
    const kept = echo(target(ctx), 'second', { signal: new AbortController().signal })
    await bothEntered.promise
    first.abort(new Error('stop first'))
    await expect(cancelled).rejects.toThrow('stop first')
    expect(entered.get('first')?.aborted).toBe(true)
    expect(entered.get('second')?.aborted).toBe(false)
    release.resolve(undefined)
    await expect(kept).resolves.toBe('second')
  })

  it('keeps origin handlers scoped to the connection owning their run', async () => {
    const ctx = await boot(serve)
    const started = Promise.withResolvers<number>()
    const release = Promise.withResolvers<string>()
    let invoked = 0
    for (const name of ['owner', 'other']) {
      ctx.execHosts.register({ handle: ExecHostHandle(name), displayName: 'Same display name' }, {
        async open() {
          const toDaemon = new PassThrough()
          const toHost = new PassThrough()
          const peer: RpcPeer = new RpcPeer(toDaemon, toHost, peerLimits, async (method, params) => {
            if (method === 'auth') return authReply()
            const { run } = z.object({ run: z.number() }).parse(params)
            if (name === 'owner') {
              started.resolve(run)
              return await release.promise
            }
            try {
              await peer.request('call', { run: await started.promise, method: 'secret', params: null })
              return 'accepted'
            } catch (error) {
              return (error as Error).message
            }
          })
          return {
            input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended: peer.closed,
            close: () => { toDaemon.end(); toHost.end() },
          }
        },
      })
    }
    const signal = new AbortController().signal
    const owner = runOnce(ctx.execHosts, ExecHostHandle('owner'), () => null, null, {
      signal, result: z.string(), handlers: { secret: () => { invoked++; return 'secret' } },
    })
    await started.promise
    try {
      await expect(runOnce(ctx.execHosts, ExecHostHandle('other'), () => null, null, { signal, result: z.string() }))
        .resolves.toBe('Execution host run is no longer active')
      expect(invoked).toBe(0)
    } finally {
      release.resolve('done')
      await owner
    }
  })

  it('emits exec-hosts/change once per registration and effective unregistration, after list() reflects it', async () => {
    const ctx = await boot(serve)
    const seen: string[][] = []
    ctx.on('exec-hosts/change', () => { seen.push(ctx.execHosts.list().map(({ handle }) => handle)) })
    const id = await ctx.loader.create({ name: 'cordis:test-stdio-transport', config: { execHost: 'build', command: serve, cwd: root } })
    await ctx.loader.await()
    expect(seen).toEqual([['local', 'build']])
    // Hot reloading disposes the provider's fiber and applies the provider again.
    await ctx.loader.resolve(id).fiber!.restart()
    expect(seen.slice(1)).toEqual([['local'], ['local', 'build']])
    const fiber = ctx.loader.resolve(id).fiber!
    ctx.loader.remove(id)
    expect(await fiber.settle()).toEqual({ state: FiberState.DISPOSED })
    expect(seen.slice(3)).toEqual([['local']])
    expect(() => ctx.execHosts.get(ExecHostHandle('build'))).toThrow('not registered')
    const info = { handle: ExecHostHandle('direct'), displayName: 'Direct' }
    const transport = { open: () => Promise.reject(new Error('unused')) }
    const dispose = ctx.execHosts.register(info, transport)
    expect(() => ctx.execHosts.register(info, transport)).toThrow('already registered')
    dispose()
    dispose()
    const replacement = ctx.execHosts.register(info, transport)
    dispose()
    replacement()
    expect(seen.slice(4)).toEqual([['local', 'direct'], ['local'], ['local', 'direct'], ['local']])
  })

  it('logs failing change listeners without undoing the change or skipping other listeners', async () => {
    const ctx = await boot(serve)
    const warnings: string[] = []
    ctx.logger.exporter({ export: (message) => { if (message.type === 'warn') warnings.push(String(message.args[0])) } })
    ctx.on('exec-hosts/change', () => { throw new Error('listener threw') })
    // oxlint-disable-next-line typescript/no-misused-promises -- exercises rejected-listener containment
    ctx.on('exec-hosts/change', () => Promise.reject(new Error('listener rejected')))
    const seen: number[] = []
    ctx.on('exec-hosts/change', () => { seen.push(ctx.execHosts.list().length) })
    const dispose = ctx.execHosts.register({ handle: ExecHostHandle('observed'), displayName: 'Observed' }, {
      open: () => Promise.reject(new Error('unused')),
    })
    dispose()
    expect(seen).toEqual([2, 1])
    await vi.waitFor(() => { expect(warnings).toHaveLength(4) })
    expect(warnings.sort()).toEqual([
      'An exec-hosts/change listener failed: listener rejected', 'An exec-hosts/change listener failed: listener rejected',
      'An exec-hosts/change listener failed: listener threw', 'An exec-hosts/change listener failed: listener threw',
    ])
  })

  it('lets a change listener replace a removed registration without joining its aborted connection', async () => {
    const ctx = await boot(serve)
    const handle = ExecHostHandle('replaced-by-listener')
    const opened: string[] = []
    const run = ctx.execHosts.define(() => 'ran', { result: z.string() })
    const signal = new AbortController().signal
    // The old registration's connection is still opening when the registration is removed.
    const dispose = ctx.execHosts.register({ handle, displayName: 'Old' }, {
      open: () => {
        opened.push('old')
        return new Promise(() => {})
      },
    })
    const waiting = run(handle, null, { signal })
    let replacement: Promise<string> | undefined
    ctx.on('exec-hosts/change', () => {
      if (replacement !== undefined || ctx.execHosts.list().some(execHost => execHost.handle === handle)) return
      ctx.execHosts.register({ handle, displayName: 'New' }, {
        async open() {
          opened.push('new')
          const toDaemon = new PassThrough()
          const toHost = new PassThrough()
          const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 })
          return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
        },
      })
      replacement = run(handle, null, { signal })
    })
    dispose()
    await expect(waiting).rejects.toThrow('"replaced-by-listener" was unregistered')
    await expect(replacement).resolves.toBe('ran')
    expect(opened).toEqual(['old', 'new'])
  })

  it('does not let an old disposer remove a replacement with the same handle', async () => {
    const ctx = await boot(serve)
    const info = { handle: ExecHostHandle('replace'), displayName: 'Replacement' }
    const transport = { open: async () => { throw new Error('not opened') } }
    const old = ctx.execHosts.register(info, transport)
    old()
    const replacement = ctx.execHosts.register(info, transport)
    old()
    expect(ctx.execHosts.get(info.handle)).toEqual(info)
    replacement()
    expect(() => ctx.execHosts.get(info.handle)).toThrow('not registered')
  })

  it('reports a daemon exit with its stderr, then starts a new daemon on the next run', async () => {
    const ctx = await boot(serve)
    const file = join(root!, 'note.txt')
    await writeFile(file, 'x')
    const before = (await invoke(ctx, file)).value as { daemon: string }
    const killed = runOnce(ctx.execHosts, target(ctx), (args: string, env) => env.exec([args, '-e', 'process.kill(process.ppid, "SIGKILL")']), node, {
      signal: new AbortController().signal, result: z.unknown(),
    })
    await expect(killed).rejects.toEqual(withCode('EXEC_HOST_OUTCOME_UNKNOWN'))
    // Windows reports a forced termination as exit code 1 without a signal name.
    await expect(killed).rejects.toThrow('daemon exited with SIGKILL')
    const after = (await invoke(ctx, file)).value as { daemon: string }
    expect(after.daemon).not.toBe(before.daemon)
  })

  it('reports a launch command that exits before answering', async () => {
    const ctx = await boot([node, '-e', 'console.error("no daemon here"); process.exit(2)', '--'])
    const result = await invoke(ctx, '/unused')
    expect(result.isError).toBe(true)
    // The exit can close the connection before or after its output stream ends; either way it is reported once.
    const disconnected = '(?:Execution host peer disconnected; the outcome of pending requests is unknown; )?'
    expect(text(result)).toMatch(new RegExp(`^(?:Error: )?${disconnected}daemon exited with code 2: no daemon here$`))
    expect(result.isError && result.error.info).toEqual(expect.objectContaining({ code: 'EXEC_HOST_UNREACHABLE' }))
    const direct = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: new AbortController().signal, result: z.null() })
    await expect(direct).rejects.toEqual(withCode('EXEC_HOST_UNREACHABLE'))
  })

  it('reports an exit once when it closes the connection before the output stream ends', async () => {
    // A grandchild keeps standard output open after the launch command exits.
    const script = "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: ['ignore', 'inherit', 'ignore'] }); console.error('gone'); process.exit(3)"
    const ctx = await boot([node, '-e', script, '--'])
    await expect(runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: new AbortController().signal, result: z.null() }))
      .rejects.toThrow(/^daemon exited with code 3: gone$/)
  })

  it('reports a daemon that refuses the handshake, and one whose answer is invalid, without claiming an unknown outcome', async () => {
    /** A daemon that answers the first request with `fields` in one frame. */
    const answer = (fields: string): string => [
      "const v8 = require('node:v8')",
      "process.stdin.once('data', (data) => {",
      `  const body = v8.serialize({ id: v8.deserialize(data.subarray(4)).id, ${fields} })`,
      '  const header = Buffer.alloc(4)',
      '  header.writeUInt32BE(body.length)',
      '  process.stdout.write(Buffer.concat([header, body]))',
      '})',
    ].join('\n')
    const newer = `Execution host daemon speaks protocol ${EXEC_HOST_PROTOCOL_VERSION.major + 1}; the host speaks ${EXEC_HOST_PROTOCOL_VERSION.major}`
    let first = true
    for (const [fake, message] of [
      [answer("type: 'result', value: { mechanism: 'other' }"), /Invalid input/],
      [answer(`type: 'error', error: { name: 'Error', message: '${newer}' }`), new RegExp(`^${newer}$`)],
    ] as const) {
      if (!first) await rm(root!, { recursive: true, force: true })
      first = false
      const ctx = await boot([node, '-e', fake, '--'])
      const refused = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: new AbortController().signal, result: z.null() })
      await expect(refused).rejects.toThrow(message)
      await expect(refused).rejects.toEqual(withCode('EXEC_HOST_UNREACHABLE'))
      await context!.fiber.dispose()
    }
    context = undefined
  })

  it('fails unresolvable launch commands and retries them on the next run', async () => {
    const ctx = await boot(['/nonexistent/dsh-remote-daemon'])
    const run = () => runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: new AbortController().signal, result: z.null() })
    await expect(run()).rejects.toThrow('is not an executable file')
    await expect(run()).rejects.toThrow('is not an executable file')
    // Disposal waits for a launch that is still failing, which its abort may end first.
    const failing = expect(run()).rejects.toThrow(/is not an executable file|Execution host is disposed|"local" was unregistered/)
    await context!.fiber.dispose()
    context = undefined
    await failing
  })

  it('reports remote errors, unknown handlers, inactive runs and invalid results without restarting', async () => {
    const ctx = await boot(serve)
    const signal = new AbortController().signal
    const failed = runOnce(ctx.execHosts, target(ctx), () => { throw new Error('remote failure') }, null, { signal, result: z.null() })
    await expect(failed).rejects.toEqual(withCode('EXEC_HOST_RUN_FAILED'))
    await expect(failed).rejects.toThrow(/^remote failure$/)
    await expect(failed).rejects.toHaveProperty('remote', { name: 'Error', message: 'remote failure' })
    const missing: ExecHostFunction<null, { missing: () => null }> = (_args, env) => env.origin.missing()
    // @ts-expect-error -- an untyped remote caller can omit required handler implementations.
    await expect(runOnce(ctx.execHosts, target(ctx), missing, null, { signal, result: z.null() }))
      .rejects.toThrow('env.origin.missing is not a function')
    await expect(runOnce(ctx.execHosts, target(ctx), () => 'text', null, { signal, result: z.number() })).rejects.toThrow('Execution host result failed validation')
  })

  it('refuses daemon calls for inactive runs, unknown host methods and handlers added after defining', async () => {
    const ctx = await boot([node, fileURLToPath(new URL('fixtures/stray-calls-daemon.ts', import.meta.url))])
    const handlers: Record<string, () => string> = {}
    const call = ctx.execHosts.define(() => null, { result: z.array(z.string()), handlers })
    handlers.added = () => 'added'
    await expect(call(target(ctx), null, { signal: new AbortController().signal })).resolves.toEqual([
      'Execution host run is no longer active', 'Unknown host handler: toString', 'Unknown host handler: added',
      'Unknown execution host method: other',
    ])
  })

  it('aborts a run, then rejects new runs after disposal', async () => {
    const ctx = await boot(serve)
    const controller = new AbortController()
    const started = Promise.withResolvers<AbortSignal>()
    const pending = runOnce(ctx.execHosts, target(ctx), async (_args: null, env) => {
      await env.origin.hold()
      return null
    }, null, {
      signal: controller.signal,
      result: z.null(),
      handlers: {
        hold: (_params: unknown, signal: AbortSignal) => new Promise((resolve) => {
          started.resolve(signal)
          signal.addEventListener('abort', resolve)
        }),
      },
    })
    const handlerSignal = await started.promise
    controller.abort(new Error('stop'))
    // The host handler observes the abort without waiting for the daemon.
    expect(handlerSignal.aborted).toBe(true)
    await expect(pending).rejects.toThrow('stop')
    await expect(runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: AbortSignal.abort(new Error('early')), result: z.null() })).rejects.toThrow('early')

    const service = ctx.execHosts
    const inflight = runOnce(service, ExecHostHandle('local'), () => new Promise(() => {}), null, { signal: new AbortController().signal, result: z.null() })
    const stored = service.define(() => null, { result: z.null() })
    // The transport plugin unloads first, which closes the connection before the service itself is disposed.
    const rejected = expect(inflight).rejects.toThrow(/^Execution host "local" was unregistered/)
    await context!.fiber.dispose()
    context = undefined
    await rejected
    await expect(stored(ExecHostHandle('local'), null, { signal: new AbortController().signal })).rejects.toThrow('Execution host is disposed')
  })

  it('stops waiting for a starting daemon on abort and stops starting it on disposal', async () => {
    const ctx = await boot(serve)
    const controller = new AbortController()
    const waiting = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: controller.signal, result: z.null() })
    controller.abort(new Error('gave up'))
    await expect(waiting).rejects.toThrow('gave up')
    await context!.fiber.dispose()
    await rm(root!, { recursive: true, force: true })

    const restarted = await boot(serve)
    const starting = runOnce(restarted.execHosts, target(restarted), () => null, null, {
      signal: new AbortController().signal, result: z.null(),
    })
    // Unloading the transport plugin aborts the open before the service itself is disposed.
    const rejected = expect(starting).rejects.toThrow(/Execution host is disposed|"local" was unregistered/)
    await context!.fiber.dispose()
    context = undefined
    await rejected
  })

  it('reports a launch the subprocess provider cannot start', async () => {
    const ctx = await boot(serve, {}, '/nonexistent/dsh-exec-host')
    await expect(runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: new AbortController().signal, result: z.null() }))
      .rejects.toThrow('daemon failed')
  })

  it('terminates a cancelled run that ignores its signal and keeps its daemon for later runs', async () => {
    const ctx = await boot(serve, { maxPending: 1, cancelGraceMs: 2000 })
    const signal = new AbortController().signal
    const daemon = ctx.execHosts.define(async (node: string, env) =>
      (await env.exec([node, '-e', 'process.stdout.write(String(process.ppid))'])).stdout, { result: z.string() })
    const before = await daemon(target(ctx), node, { signal })
    const controller = new AbortController()
    const started = Promise.withResolvers<undefined>()
    const stuck = runOnce(ctx.execHosts, target(ctx), async (_args: null, env) => {
      await env.origin.started()
      return await new Promise(() => {})
    }, null, { signal: controller.signal, result: z.null(), handlers: { started: () => { started.resolve(undefined) } } })
    await started.promise
    const refused = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal, result: z.null() })
    await expect(refused).rejects.toEqual(withCode('EXEC_HOST_REQUEST_REFUSED'))
    await expect(refused).rejects.toThrow('Execution host pending request limit reached')
    controller.abort(new Error('stop'))
    await expect(stuck).rejects.toThrow('stop')
    // The run's slot returns when the daemon answers the cancellation; a host that waited out the grace would start a new daemon.
    await vi.waitFor(async () => {
      await expect(daemon(target(ctx), node, { signal })).resolves.toBe(before)
    }, { timeout: 10_000, interval: 100 })
  })

  it('serves other runs while a function blocks its worker', async () => {
    const ctx = await boot(serve, { cancelGraceMs: 400 })
    const signal = new AbortController().signal
    const controller = new AbortController()
    const started = Promise.withResolvers<undefined>()
    const blocked = runOnce(ctx.execHosts, target(ctx), async (_args: null, env) => {
      await env.origin.started()
      return /^(a+)+$/.test(`${'a'.repeat(64)}!`)
    }, null, { signal: controller.signal, result: z.boolean(), handlers: { started: () => { started.resolve(undefined) } } })
    await started.promise
    await expect(runOnce(ctx.execHosts, target(ctx), async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
      return 'served'
    }, null, { signal, result: z.string() })).resolves.toBe('served')
    controller.abort(new Error('stop'))
    await expect(blocked).rejects.toThrow('stop')
  })

  it('sends a definition once per connection and again after reconnecting', async () => {
    const ctx = await boot(serve)
    const handle = ExecHostHandle('cached')
    const written: Buffer[][] = []
    const channels: { close(): void; ended: Promise<Error> }[] = []
    // Origin method names travel only inside a run's definition.
    const runRequest = z.object({
      run: z.number(), hash: z.string(), definition: z.object({ source: z.string(), methods: z.array(z.string()) }).strict().optional(),
      args: z.unknown(),
    }).strict()
    /** The runs the host sent on each connection. */
    const sent = () => written.map(chunks => decodeFrames(Buffer.concat(chunks))
      .filter(frame => frame.type === 'request' && frame.method === 'run')
      .map(frame => runRequest.parse(frame.params)))
    /** Whether each run the host sent on each connection carried its definition. */
    const carried = (): boolean[][] => sent().map(runs => runs.map(({ definition }) => definition !== undefined))
    const transport = {
      async open() {
        const chunks: Buffer[] = []
        written.push(chunks)
        const fromHost = new PassThrough()
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        fromHost.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          toDaemon.write(chunk)
        })
        // The host peer destroys its output when it closes, which ends the daemon's input too.
        fromHost.on('close', () => { toDaemon.end() })
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 })
        const channel = { input: toHost, output: fromHost, security: { kind: 'authenticated-transport' as const }, ended, close: () => { toDaemon.end() } }
        channels.push(channel)
        return channel
      },
    }
    ctx.execHosts.register({ handle, displayName: 'Cached' }, transport)
    const signal = new AbortController().signal
    const increment = ctx.execHosts.define((n: number) => n + 1, { result: z.number() })
    const twin = ctx.execHosts.define((n: number) => n + 1, { result: z.number() })
    const other = ctx.execHosts.define((n: number) => n - 1, { result: z.number() })
    // Handler names belong to the definition, so equal source with other names is another definition.
    const handled = ctx.execHosts.define((n: number) => n + 1, { result: z.number(), handlers: { unused: () => null } })
    await expect(increment(handle, 1, { signal })).resolves.toBe(2)
    await expect(increment(handle, 2, { signal })).resolves.toBe(3)
    await expect(twin(handle, 3, { signal })).resolves.toBe(4)
    await expect(other(handle, 4, { signal })).resolves.toBe(3)
    await expect(handled(handle, 5, { signal })).resolves.toBe(6)
    await expect(handled(handle, 6, { signal })).resolves.toBe(7)
    expect(carried()).toEqual([[true, false, false, true, true, false]])
    const [runs] = sent()
    expect(runs!.map(({ definition }) => definition?.methods)).toEqual([[], undefined, undefined, [], ['unused'], undefined])
    expect(runs![4]!.definition?.source).toBe(runs![0]!.definition?.source)
    expect(runs![4]!.hash).not.toBe(runs![0]!.hash)
    channels[0]!.close()
    await channels[0]!.ended
    // The registry drops the closed connection in promise callbacks, which all run before the next macrotask.
    await new Promise(resolve => setImmediate(resolve))
    await expect(twin(handle, 5, { signal })).resolves.toBe(6)
    expect(carried()).toEqual([[true, false, false, true, true, false], [true]])
    // Another execution host's connection receives the same definition on its own first run.
    const elsewhere = ExecHostHandle('cached-elsewhere')
    ctx.execHosts.register({ handle: elsewhere, displayName: 'Cached elsewhere' }, transport)
    await expect(twin(elsewhere, 6, { signal })).resolves.toBe(7)
    await expect(twin(elsewhere, 7, { signal })).resolves.toBe(8)
    expect(carried()).toEqual([[true, false, false, true, true, false], [true], [true, false]])
  })

  it('refuses a call on an execution host that is not registered, without naming other registered hosts, and refuses duplicates', async () => {
    const ctx = await boot(serve, { execHost: 'elsewhere' })
    // Defining requires no registration; each call resolves the handle.
    const missing = ctx.execHosts.define(() => null, { result: z.null() })
    await expect(missing(target(ctx), null, { signal: new AbortController().signal })).rejects
      .toThrow(/Execution host "elsewhere" is not registered$/)
    expect(() => ctx.execHosts.register({ handle: ExecHostHandle('local'), displayName: 'local' }, { open: () => Promise.reject(new Error('unused')) })).toThrow('already registered')
    const owner = new Context()
    const empty = new ExecHostRegistry(owner, {
      maxFrameBytes: 1024, maxMessageBytes: 1024, maxPending: 1, cancelGraceMs: 1, killGraceMs: 1, connectTimeoutMs: 1000,
    })
    await expect(runOnce(empty, ExecHostHandle('none'), () => null, null, { signal: new AbortController().signal, result: z.null() })).rejects.toThrow(/Execution host "none" is not registered$/)
    await owner.fiber.dispose()
  })

  it('passes confirmation to the transport and closes the connection when its execution host is unregistered', async () => {
    const ctx = await boot(serve, { execHost: 'in-process' })
    const opens: ExecHostOpenContext[] = []
    const answers: boolean[] = []
    const ended = Promise.withResolvers<Error>()
    const dispose = ctx.execHosts.register({ handle: ExecHostHandle('in-process'), displayName: 'in-process' }, {
      open: async (open) => {
        opens.push(open)
        answers.push(await open.confirm!(question('d')))
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        void serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 }).then((reason) => { ended.resolve(reason) })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended: ended.promise, close: () => { toDaemon.end() } }
      },
    })
    const confirm = async () => true
    const signal = new AbortController().signal
    await expect(runOnce(ctx.execHosts, target(ctx), () => 1, null, { signal, result: z.number(), confirm })).resolves.toBe(1)
    expect(answers).toEqual([true])
    // Once no run waits for the connection, nobody can be asked.
    await expect(opens[0]!.confirm!(question('d'))).resolves.toBe(false)
    dispose()
    dispose()
    await expect(ended.promise).resolves.toBeInstanceOf(Error)
    await expect(runOnce(ctx.execHosts, target(ctx), () => 1, null, { signal: new AbortController().signal, result: z.number() }))
      .rejects.toThrow(/Execution host "in-process" is not registered$/)
  })

  it('uses a confirmer that joins after opening started', async () => {
    const ctx = await boot(serve)
    const entered = Promise.withResolvers<undefined>()
    const continueOpen = Promise.withResolvers<undefined>()
    let asked = 0
    const handle = ExecHostHandle('late-confirmer')
    ctx.execHosts.register({ handle, displayName: 'Late confirmer' }, {
      async open(open) {
        entered.resolve(undefined)
        await continueOpen.promise
        expect(await open.confirm!(question('fingerprint'))).toBe(true)
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
      },
    })
    const signal = new AbortController().signal
    const first = runOnce(ctx.execHosts, handle, () => 1, null, { signal, result: z.number() })
    await entered.promise
    const second = runOnce(ctx.execHosts, handle, () => 2, null, {
      signal, result: z.number(), confirm: async () => { asked++; return true },
    })
    continueOpen.resolve(undefined)
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2])
    expect(asked).toBe(1)
  })

  it('does not redirect an in-progress run to a replacement registration', async () => {
    const ctx = await boot(serve)
    const key = ExecHostHandle('replace-during-handshake')
    let disposeReplacement: (() => void) | undefined
    let replacementOpens = 0
    const disposeOld = ctx.execHosts.register({ handle: key, displayName: 'Old' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = Promise.withResolvers<Error>()
        void ended.promise.then(() => {
          disposeOld()
          disposeReplacement = ctx.execHosts.register({ handle: key, displayName: 'Replacement' }, {
            async open() { replacementOpens++; throw new Error('replacement should not open') },
          })
        })
        const peer: RpcPeer = new RpcPeer(toDaemon, toHost, peerLimits, () => {
          const reason = new Error('closed during authentication')
          ended.resolve(reason)
          peer.close(reason)
          return new Promise(() => {})
        })
        return {
          input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended: ended.promise,
          close() { peer.close(new Error('test finished')); toDaemon.end(); toHost.end() },
        }
      },
    })
    try {
      await expect(runOnce(ctx.execHosts, key, () => null, null, { signal: new AbortController().signal, result: z.null() }))
        .rejects.toThrow('was unregistered')
      expect(replacementOpens).toBe(0)
      expect(ctx.execHosts.get(key)).toEqual({ handle: key, displayName: 'Replacement' })
    } finally {
      disposeReplacement?.()
      disposeOld()
    }
  })

  it('publishes connection ownership before a provider can replace itself', async () => {
    const ctx = await boot(serve)
    const handle = ExecHostHandle('reentrant')
    const oldClosed = Promise.withResolvers<undefined>()
    let disposeNew: (() => void) | undefined
    let newOpens = 0
    const channel = (label: string) => {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const peer = new RpcPeer(toDaemon, toHost, peerLimits, async method =>
        method === 'auth' ? authReply() : label)
      return {
        input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: peer.closed,
        close() {
          peer.close(new Error('test finished'))
          toDaemon.end()
          toHost.end()
          if (label === 'old') oldClosed.resolve(undefined)
        },
      }
    }
    const disposeOld = ctx.execHosts.register({ handle, displayName: 'Old' }, {
      async open() {
        const old = channel('old')
        disposeOld()
        disposeNew = ctx.execHosts.register({ handle, displayName: 'New' }, {
          async open() { newOpens++; return channel('new') },
        })
        return old
      },
    })
    // One stored definition reaches whichever registration holds the called handle.
    const call = ctx.execHosts.define(() => null, { result: z.string() })
    const options = { signal: new AbortController().signal }
    try {
      await expect(call(handle, null, options)).rejects.toThrow('was unregistered')
      await oldClosed.promise
      await expect(call(handle, null, options)).resolves.toBe('new')
      expect(newOpens).toBe(1)
      expect(ctx.execHosts.get(handle).displayName).toBe('New')
    } finally {
      disposeNew?.()
      disposeOld()
    }
  })

  it('clears the connection deadline when a provider throws synchronously', async () => {
    const ctx = await boot(serve)
    const handle = ExecHostHandle('synchronous-failure')
    ctx.execHosts.register({ handle, displayName: 'Synchronous failure' }, {
      open() { throw new Error('provider failed before returning a promise') },
    })
    vi.useFakeTimers()
    try {
      await expect(runOnce(ctx.execHosts, handle, () => null, null, { signal: new AbortController().signal, result: z.null() }))
        .rejects.toThrow('provider failed before returning a promise')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not restart a connection deadline when confirmation finishes after cancellation', async () => {
    const ctx = await boot(serve)
    const entered = Promise.withResolvers<undefined>()
    const decision = Promise.withResolvers<boolean>()
    const finished = Promise.withResolvers<undefined>()
    const handle = ExecHostHandle('late-confirmation-result')
    ctx.execHosts.register({ handle, displayName: 'Late confirmation' }, {
      async open(open) {
        try {
          await open.confirm!(question('fingerprint'))
          throw new Error('confirmation finished after cancellation')
        } finally {
          finished.resolve(undefined)
        }
      },
    })
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const run = runOnce(ctx.execHosts, handle, () => null, null, {
        signal: controller.signal, result: z.null(),
        confirm: () => { entered.resolve(undefined); return decision.promise },
      })
      const rejected = expect(run).rejects.toThrow('cancelled caller')
      await entered.promise
      controller.abort(new Error('cancelled caller'))
      await rejected
      await ctx.fiber.dispose()
      context = undefined
      expect(vi.getTimerCount()).toBe(0)
      decision.resolve(false)
      await finished.promise
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      decision.resolve(false)
      vi.useRealTimers()
    }
  })

  it('stops waiting for a silent daemon on abort, and closes the open connection on disposal', async () => {
    const ctx = await boot(serve, { execHost: 'silent' })
    const ended = Promise.withResolvers<Error>()
    ctx.execHosts.register({ handle: ExecHostHandle('silent'), displayName: 'silent' }, {
      open: async () => ({
        input: new PassThrough(), output: new PassThrough(), security: { kind: 'authenticated-transport' },
        ended: ended.promise, close: () => { ended.resolve(new Error('silent channel closed')) },
      }),
    })
    const controller = new AbortController()
    const waiting = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: controller.signal, result: z.null() })
    await new Promise(resolve => setImmediate(resolve))
    controller.abort(new Error('gave up waiting'))
    await expect(waiting).rejects.toThrow('gave up waiting')
    await context!.fiber.dispose()
    context = undefined
    await expect(ended.promise).resolves.toEqual(new Error('silent channel closed'))
  })

  it('reconnects once when the channel ends during the handshake, and reports a second loss', async () => {
    const ctx = await boot(serve, { execHost: 'flaky' })
    let opens = 0
    const daemon = (healthy: boolean) => {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = Promise.withResolvers<Error>()
      if (healthy) void serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 1000 }).then(ended.resolve)
      else toDaemon.once('data', () => { toHost.end(); ended.resolve(new Error('daemon went idle')) })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: ended.promise, close: () => { toDaemon.end() } }
    }
    let healthyFrom = 2
    ctx.execHosts.register({ handle: ExecHostHandle('flaky'), displayName: 'flaky' }, { open: async () => daemon(++opens >= healthyFrom) })
    await expect(runOnce(ctx.execHosts, target(ctx), () => 'second try', null, { signal: new AbortController().signal, result: z.string() })).resolves.toBe('second try')
    expect(opens).toBe(2)
    healthyFrom = Number.POSITIVE_INFINITY
    opens = 0
    await context!.fiber.dispose()
    const again = await boot(serve, { execHost: 'flaky' })
    again.execHosts.register({ handle: ExecHostHandle('flaky'), displayName: 'flaky' }, { open: async () => daemon(++opens >= healthyFrom) })
    const lost = runOnce(again.execHosts, target(again), () => null, null, { signal: new AbortController().signal, result: z.null() })
    await expect(lost).rejects.toThrow(/daemon went idle/)
    await expect(lost).rejects.toEqual(withCode('EXEC_HOST_UNREACHABLE'))
    expect(opens).toBe(2)
  })

  it('times out an open that does not complete, excluding the time a person spends confirming', async () => {
    const ctx = await boot(serve, { execHost: 'slow', connectTimeoutMs: 100 })
    const seen: AbortSignal[] = []
    ctx.execHosts.register({ handle: ExecHostHandle('slow'), displayName: 'slow' }, {
      open: async (open) => {
        seen.push(open.signal)
        await open.confirm?.(question('slow person'))
        return await new Promise(() => {})
      },
    })
    const confirm = () => new Promise<boolean>(resolve => setTimeout(() => { resolve(true) }, 200))
    const timedOut = runOnce(ctx.execHosts, target(ctx), () => null, null, {
      signal: new AbortController().signal, result: z.null(), confirm,
    })
    await expect(timedOut).rejects.toThrow('Execution host "slow" did not connect within 100 ms')
    expect(seen[0]!.aborted).toBe(true)
  })

  it('asks any waiting run that can confirm, and aborts an open once every waiting run has left', async () => {
    const ctx = await boot(serve, { execHost: 'shared' })
    const asked: string[] = []
    const opening = Promise.withResolvers<AbortSignal>()
    const answered = Promise.withResolvers<boolean>()
    ctx.execHosts.register({ handle: ExecHostHandle('shared'), displayName: 'shared' }, {
      open: async (open) => {
        opening.resolve(open.signal)
        answered.resolve(await open.confirm!(question('fingerprint')))
        return await new Promise(() => {})
      },
    })
    const first = new AbortController()
    const second = new AbortController()
    const silent = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: first.signal, result: z.null(), confirm: async () => { asked.push('first'); return await new Promise(() => {}) } })
    void silent.catch(() => {})
    const signal = await opening.promise
    first.abort(new Error('first left'))
    const waiting = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: second.signal, result: z.null(), confirm: async () => { asked.push('second'); return true } })
    await expect(silent).rejects.toThrow('first left')
    expect(signal.aborted).toBe(false)
    second.abort(new Error('second left'))
    await expect(waiting).rejects.toThrow('second left')
    expect(signal.aborted).toBe(true)
    expect(signal.reason).toEqual(new Error('Every run waiting for the execution host connection was cancelled'))
    expect(asked).toEqual(['first'])
    void answered
  })

  it('closes a channel a transport hands over after its open was aborted', async () => {
    const ctx = await boot(serve, { execHost: 'late' })
    const handOver = Promise.withResolvers<undefined>()
    const closed = Promise.withResolvers<undefined>()
    ctx.execHosts.register({ handle: ExecHostHandle('late'), displayName: 'late' }, {
      open: async () => {
        await handOver.promise
        return { input: new PassThrough(), output: new PassThrough(), security: { kind: 'authenticated-transport' }, ended: new Promise(() => {}), close: () => { closed.resolve(undefined) } }
      },
    })
    const controller = new AbortController()
    const run = runOnce(ctx.execHosts, target(ctx), () => null, null, { signal: controller.signal, result: z.null() })
    controller.abort(new Error('gone'))
    await expect(run).rejects.toThrow('gone')
    handOver.resolve(undefined)
    await closed.promise
  })

  it('copies binary values and undefined in arguments, results and origin calls, and reports the message limit', async () => {
    const ctx = await boot(serve)
    expect(ctx.execHosts.limits).toEqual({ maxMessageBytes: 64 * 1024 * 1024 })
    const stored: unknown[] = []
    const value = await runOnce(ctx.execHosts, target(ctx), async (args: { bytes: Uint8Array; missing?: undefined }, env) => {
      const file = env.path.join(env.cwd, 'bytes.bin')
      await env.fs.writeFile(file, args.bytes)
      return {
        read: await env.fs.readFile(file), kept: 'missing' in args, limit: env.limits.maxMessageBytes,
        stored: await env.origin.store({ bytes: args.bytes, missing: undefined, at: new Date(0) }),
      }
    }, { bytes: new Uint8Array([0, 255, 128]), missing: undefined }, {
      signal: new AbortController().signal,
      result: z.object({ read: z.instanceof(Uint8Array), kept: z.boolean(), limit: z.number(), stored: z.undefined() }),
      handlers: { store: (params: { bytes: Uint8Array; missing?: undefined; at: Date }) => { stored.push(params) } },
    })
    expect(value).toEqual({ read: new Uint8Array([0, 255, 128]), kept: true, limit: 64 * 1024 * 1024, stored: undefined })
    // The daemon's worker boundary copies the Buffer that readFile returns as a plain Uint8Array.
    expect(Object.getPrototypeOf(value.read)).toBe(Uint8Array.prototype)
    expect(stored).toEqual([{ bytes: new Uint8Array([0, 255, 128]), missing: undefined, at: new Date(0) }])
    expect(Object.hasOwn(stored[0] as object, 'missing')).toBe(true)
  })

  it('sends messages over maxFrameBytes as several frames and refuses ones over maxMessageBytes on a connection it keeps', async () => {
    const ctx = await boot(serve, { maxFrameBytes: 1024, maxMessageBytes: 256 * 1024 })
    const signal = new AbortController().signal
    type RelayArgs = { data: Uint8Array; node: string; send: number; answer: number }
    const relay = ctx.execHosts.define(async ({ data, node, send, answer }: RelayArgs, env) => {
      const daemon = (await env.exec([node, '-e', 'process.stdout.write(String(process.ppid))'])).stdout
      const failure = (error: unknown) => (error as Error).message
      const sent = await env.origin.echo({ data: new Uint8Array(send), size: answer }).then(reply => reply.length, failure)
      return { data, daemon, sent }
    }, {
      result: z.object({ data: z.instanceof(Uint8Array), daemon: z.string(), sent: z.union([z.number(), z.string()]) }),
      handlers: { echo: ({ data, size }: { data: Uint8Array; size: number }) => size === 0 ? data : new Uint8Array(size) },
    })
    const data = new Uint8Array(100_000).map((_, index) => index % 251)
    const first = await relay(target(ctx), { data, node, send: 100_000, answer: 0 }, { signal })
    expect(first).toEqual({ data, daemon: first.daemon, sent: 100_000 })
    const over = 300 * 1024
    const refused = relay(target(ctx), { data: new Uint8Array(over), node, send: 0, answer: 0 }, { signal })
    await expect(refused).rejects.toEqual(withCode('EXEC_HOST_REQUEST_REFUSED'))
    await expect(refused).rejects.toThrow(/^Execution host message of 307\d{3} bytes exceeds maxMessageBytes \(262144\)$/)
    // Origin calls and their results over the limit fail inside the function.
    const origin = await relay(target(ctx), { data: new Uint8Array(0), node, send: over, answer: 0 }, { signal })
    expect(origin.sent).toMatch(/exceeds maxMessageBytes \(262144\)$/)
    const answer = await relay(target(ctx), { data: new Uint8Array(0), node, send: 0, answer: over }, { signal })
    expect(answer.sent).toMatch(/exceeds maxMessageBytes \(262144\)$/)
    const result = runOnce(ctx.execHosts, target(ctx), (size: number) => new Uint8Array(size), over, { signal, result: z.unknown() })
    await expect(result).rejects.toEqual(withCode('EXEC_HOST_RUN_FAILED'))
    await expect(result).rejects.toThrow(/exceeds maxMessageBytes \(262144\)$/)
    // Every refusal kept the connection and its daemon.
    expect(answer.daemon).toBe(first.daemon)
    expect((await relay(target(ctx), { data, node, send: 1, answer: 0 }, { signal })).daemon).toBe(first.daemon)
  })

  it.each([
    { description: 'a binary file larger than the RPC message limit', size: 320 * 1024 + 37, compression: false },
    { description: 'an empty file', size: 0, compression: false },
    { description: 'a compressed empty file', size: 0, compression: true },
  ])('uploads and downloads $description byte for byte', async ({ size, compression }) => {
    const ctx = await boot(serve, { maxFrameBytes: 1024, maxMessageBytes: 256 * 1024 })
    const localPath = join(root!, 'source.bin')
    const remotePath = join(root!, 'remote.bin')
    const downloaded = join(root!, 'downloaded.bin')
    const bytes = Buffer.alloc(size).map((_, i) => (i ^ (i >>> 8) ^ (i >>> 16)) & 0xff)
    await writeFile(localPath, bytes)
    const options = { signal: new AbortController().signal, compression }
    await ctx.execHosts.copy(target(ctx), { direction: 'upload', localPath, remotePath }, options)
    expect((await readFile(remotePath)).equals(bytes)).toBe(true)
    await ctx.execHosts.copy(target(ctx), { direction: 'download', localPath: downloaded, remotePath }, options)
    expect((await readFile(downloaded)).equals(bytes)).toBe(true)
  })

  it.each(['upload', 'download'] as const)('removes an incomplete %s without interrupting a warm RPC channel', async (direction) => {
    const ctx = await boot(serve)
    const localPath = join(root!, 'local.bin')
    const remotePath = join(root!, 'remote.bin')
    const source = direction === 'upload' ? localPath : remotePath
    const destination = direction === 'upload' ? remotePath : localPath
    const bytes = Buffer.alloc(160 * 1024, 0xa5)
    await writeFile(source, bytes)
    const daemon = ctx.execHosts.define(async (node: string, env) =>
      (await env.exec([node, '-e', 'process.stdout.write(String(process.ppid))'])).stdout, { result: z.string() })
    const rpc = { signal: new AbortController().signal }
    const warm = await daemon(target(ctx), node, rpc)
    const stop = new AbortController()
    const reason = new Error('test cancelled the copy')
    // A sender can burst by one chunk; the rate keeps the remaining bytes in flight until cancellation.
    const pending = ctx.execHosts.copy(target(ctx), { direction, localPath, remotePath }, { signal: stop.signal, maxBytesPerSecond: 1 })
    const settled = Promise.allSettled([pending])
    try {
      await expect.poll(async () => (await stat(destination)).size).toBeGreaterThan(0)
      expect((await stat(destination)).size).toBeLessThan(bytes.length)
      await expect(daemon(target(ctx), node, rpc)).resolves.toBe(warm)
    } finally {
      stop.abort(reason)
      await settled
    }
    await expect(pending).rejects.toBe(reason)
    await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(source)).toEqual(bytes)
    await expect(daemon(target(ctx), node, rpc)).resolves.toBe(warm)
  })

  it('rejects unregistered hosts, invalid paths, and missing remote files', async () => {
    const ctx = await boot(serve)
    const localPath = join(root!, 'downloaded.bin')
    const remotePath = join(root!, 'absent.bin')
    const request = { direction: 'download', localPath, remotePath } as const
    const options = { signal: new AbortController().signal }
    const unknown = ctx.execHosts.copy(ExecHostHandle('elsewhere'), request, options)
    await expect(unknown).rejects.toMatchObject(withCode('EXEC_HOST_UNREACHABLE'))
    await expect(unknown).rejects.toThrow(/Execution host "elsewhere" is not registered$/)
    for (const invalid of ['relative.bin', `${remotePath}\0suffix`]) {
      await expect(ctx.execHosts.copy(target(ctx), { ...request, remotePath: invalid }, options))
        .rejects.toMatchObject(withCode('EXEC_HOST_COPY_FAILED'))
    }
    const missing = ctx.execHosts.copy(target(ctx), request, options)
    await expect(missing).rejects.toMatchObject(withCode('EXEC_HOST_COPY_FAILED'))
    await expect(missing).rejects.toThrow(/ENOENT.*absent\.bin/)
    await expect(stat(localPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not overwrite a destination or retain a partial upload from an unreadable source', async () => {
    const ctx = await boot(serve)
    const localPath = join(root!, 'source.bin')
    const remotePath = join(root!, 'remote.bin')
    const request = { direction: 'upload', localPath, remotePath } as const
    const options = { signal: new AbortController().signal }
    await writeFile(localPath, 'new bytes')
    await writeFile(remotePath, 'original bytes')
    const existing = ctx.execHosts.copy(target(ctx), request, options)
    await expect(existing).rejects.toMatchObject(withCode('EXEC_HOST_COPY_FAILED'))
    await expect(existing).rejects.toThrow(/EEXIST.*remote\.bin/)
    expect(await readFile(remotePath, 'utf8')).toBe('original bytes')

    const partial = join(root!, 'partial.bin')
    const directory = ctx.execHosts.copy(target(ctx), { ...request, localPath: root!, remotePath: partial }, options)
    await expect(directory).rejects.toMatchObject(withCode('EXEC_HOST_COPY_FAILED'))
    await expect(directory).rejects.toThrow('not a regular file')
    await expect(stat(partial)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves the name, message and code of errors from the function and from host handlers', async () => {
    const ctx = await boot(serve)
    const signal = new AbortController().signal
    const missing = runOnce(ctx.execHosts, target(ctx), async (path: string, env) => await env.fs.readFile(path), '/nonexistent/dsh-exec-host', {
      signal, result: z.unknown(),
    })
    await expect(missing).rejects.toMatchObject({
      name: 'ExecHostError', code: 'EXEC_HOST_RUN_FAILED', message: expect.stringContaining('ENOENT') as string,
      remote: { name: 'Error', code: 'ENOENT', message: expect.stringContaining('/nonexistent/dsh-exec-host') as string },
    })
    await expect(runOnce(ctx.execHosts, target(ctx), async (_args: null, env) => {
      try {
        return await env.origin.deny()
      } catch (error) {
        const { name, message, code } = error as Error & { code?: string }
        return { name, message, code }
      }
    }, null, {
      signal, result: z.unknown(), handlers: { deny: () => { throw new HarnessError('denied by the host', 'HOST_DENIED') } },
    })).resolves.toEqual({ name: 'HarnessError', message: 'denied by the host', code: 'HOST_DENIED' })
  })

  it('rejects functions in arguments and results at run time', async () => {
    const ctx = await boot(serve)
    const signal = new AbortController().signal
    const argument = runOnce(ctx.execHosts, target(ctx), (args: { callback: () => number }) => typeof args.callback, {
      callback: () => 1,
    }, { signal, result: z.string() })
    await expect(argument).rejects.toEqual(withCode('EXEC_HOST_REQUEST_REFUSED'))
    await expect(argument).rejects.toThrow('Execution host cannot send a value that structured clone does not support: () => 1 could not be cloned.')
    const result = runOnce(ctx.execHosts, target(ctx), () => ({ callback: () => 2 }), null, { signal, result: z.unknown() })
    await expect(result).rejects.toEqual(withCode('EXEC_HOST_RUN_FAILED'))
    await expect(result).rejects.toHaveProperty('remote.message', 'Execution host cannot send a value that structured clone does not support: () => 2 could not be cloned.')
  })

  it('shares one opening connection between concurrent runs', async () => {
    const ctx = await boot(serve)
    const signal = new AbortController().signal
    const runs = [1, 2, 3].map(value => runOnce(ctx.execHosts, target(ctx), (n: number) => n * 2, value, { signal, result: z.number() }))
    await expect(Promise.all(runs)).resolves.toEqual([2, 4, 6])
  })

  it('admits provider handles and rejects invalid connection limits', async () => {
    const ctx = await boot(serve)
    expect(ctx.execHosts.handle('ssh-this.is.a.hostname')).toBe('ssh-this.is.a.hostname')
    expect(() => ctx.execHosts.handle('')).toThrow()
    const owners: Context[] = []
    /** A registry in a context of its own, where no other registry holds the service name. */
    const registry = (config: Config): ExecHostRegistry => {
      const owner = new Context()
      owners.push(owner)
      return new ExecHostRegistry(owner, config)
    }
    const valid = { maxFrameBytes: 1024, maxMessageBytes: 1024, maxPending: 1, cancelGraceMs: 1, killGraceMs: 1, connectTimeoutMs: 1000 }
    expect(registry(valid).limits).toEqual({ maxMessageBytes: 1024 })
    for (const [invalid, field] of [[{ maxFrameBytes: 0 }, 'maxFrameBytes'], [{ maxFrameBytes: 1023 }, 'maxFrameBytes'], [{ maxMessageBytes: 1023 }, 'maxMessageBytes']] as const) {
      expect(() => registry({ ...valid, ...invalid })).toThrow(`"${field}"`)
    }
    expect(() => registry({ ...valid, maxFrameBytes: 2048 })).toThrow('maxFrameBytes must not exceed maxMessageBytes')
    const { maxMessageBytes: _omitted, ...withoutMessageLimit } = valid
    // @ts-expect-error -- the message limit is a required field of the validated configuration.
    expect(() => registry(withoutMessageLimit)).toThrow('"maxMessageBytes"')
    for (const owner of owners) await owner.fiber.dispose()
  })
})

describe('execution host capability negotiation and run policy', () => {
  /** A channel whose daemon answers `auth` with these facts and every run with `answer`, recording the run requests. */
  function fakeDaemon(
    ctx: Context, handle: string, capabilities: Parameters<typeof authReply>[0], answer: (params: unknown) => unknown = () => null,
  ) {
    const requests: unknown[] = []
    ctx.execHosts.register({ handle: ExecHostHandle(handle), displayName: handle }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const peer: RpcPeer = new RpcPeer(toDaemon, toHost, peerLimits, async (method, params) => {
          if (method === 'auth') return authReply(capabilities)
          requests.push(params)
          return answer(params)
        })
        return {
          input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended: peer.closed,
          close: () => { toDaemon.end(); toHost.end() },
        }
      },
    })
    return requests
  }

  it('reports the daemon platform, working directory, home directory and sandbox capability', async () => {
    const ctx = await boot(serve)
    await expect(ctx.execHosts.capabilities(target(ctx), { signal: new AbortController().signal })).resolves.toEqual({
      platform: process.platform,
      cwd: root,
      home: daemonHome(),
      sandbox: daemonCapability(),
    })
  })

  it('reports a channel that ends during the handshake, a cancelled read and a disposed registry', async () => {
    const ctx = await boot(serve)
    const signal = new AbortController().signal
    const handle = ExecHostHandle('closing')
    let opens = 0
    ctx.execHosts.register({ handle, displayName: 'Closing' }, {
      async open() {
        opens++
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        // The daemon hangs up instead of answering `auth`, so the handshake learns nothing and nothing was sent.
        toDaemon.end()
        return {
          input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: Promise.resolve(new Error('closed')),
          close: () => { toDaemon.end(); toHost.end() },
        }
      },
    })
    await expect(ctx.execHosts.capabilities(handle, { signal })).rejects.toMatchObject(withCode('EXEC_HOST_UNREACHABLE'))
    // A handshake close is retried once, and the second attempt reports the transport's end reason.
    expect(opens).toBe(2)
    const disposal = new AbortController()
    disposal.abort(new Error('stopped'))
    await expect(ctx.execHosts.capabilities(handle, { signal: disposal.signal })).rejects.toThrow('stopped')
    // A provider replaced while its connection opens leaves a registration these facts do not belong to.
    const replacing = ExecHostHandle('replacing')
    let disposeReplacement: (() => void) | undefined
    const disposeReplaced = ctx.execHosts.register({ handle: replacing, displayName: 'Replaced' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const peer = new RpcPeer(toDaemon, toHost, peerLimits, async method => method === 'auth' ? authReply() : null)
        disposeReplaced()
        disposeReplacement = ctx.execHosts.register({ handle: replacing, displayName: 'Replacement' }, {
          async open() { throw new Error('the replacement should not open') },
        })
        return {
          input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: peer.closed,
          close: () => { toDaemon.end(); toHost.end() },
        }
      },
    })
    try {
      await expect(ctx.execHosts.capabilities(replacing, { signal })).rejects.toThrow('was unregistered')
    } finally {
      disposeReplacement?.()
    }
    // A registry keeps its service identity after disposal, so a later read reports the disposal rather than reconnecting.
    const owner = new Context()
    const registry = new ExecHostRegistry(owner, {
      maxFrameBytes: 1024, maxMessageBytes: 1024, maxPending: 1, cancelGraceMs: 1, killGraceMs: 1, connectTimeoutMs: 1000,
    })
    await owner.fiber.dispose()
    await expect(registry.capabilities(handle, { signal })).rejects.toMatchObject(withCode('EXEC_HOST_DISPOSED'))
  })

  it('sends a confined policy to a daemon with no usable runner, which fences the run itself', async () => {
    const ctx = await boot(serve)
    const requests = fakeDaemon(ctx, 'unconfined', { platform: 'linux', sandbox: { runners: [], enforcement: 'none' } }, () => 1)
    const signal = new AbortController().signal
    const call = ctx.execHosts.define(() => 1, { result: z.number() })
    await expect(call(ExecHostHandle('unconfined'), undefined, { signal, sandbox: { mode: 'read-only', workspaceRoot: '/' } }))
      .resolves.toBe(1)
    expect(requests).toEqual([{ run: 1, ...shipped(String(() => 1)), args: undefined, sandbox: { mode: 'read-only', workspaceRoot: '/' } }])
  })

  it('sends each run its policy without the session id, and a run that names none without one', async () => {
    const ctx = await boot(serve)
    const requests = fakeDaemon(ctx, 'confining', { sandbox: { runners: ['bwrap'], enforcement: 'full' } }, () => 'ran')
    const signal = new AbortController().signal
    const call = ctx.execHosts.define(() => 'ran', { result: z.string() })
    const sessionId = 'session-1' as NonNullable<SandboxExecutionPolicy['sessionId']>
    await expect(call(ExecHostHandle('confining'), undefined, {
      signal, sandbox: { mode: 'workspace-write', workspaceRoot: '/ws', additionalWritableRoots: ['/extra'], sessionId },
    })).resolves.toBe('ran')
    await expect(call(ExecHostHandle('confining'), undefined, { signal, sandbox: { mode: 'danger-full-access', workspaceRoot: '/ws', sessionId } }))
      .resolves.toBe('ran')
    await expect(call(ExecHostHandle('confining'), undefined, { signal })).resolves.toBe('ran')
    const held = shipped(String(() => 'ran'))
    expect(requests).toEqual([
      {
        run: 1, ...held, args: undefined,
        sandbox: { mode: 'workspace-write', workspaceRoot: '/ws', additionalWritableRoots: ['/extra'] },
      },
      // The daemon holds the definition after its first run, so later runs name it by hash alone.
      { run: 2, hash: held.hash, args: undefined, sandbox: { mode: 'danger-full-access', workspaceRoot: '/ws' } },
      { run: 3, hash: held.hash, args: undefined },
    ])
  })

  /** A channel whose daemon answers `auth` with this reply, recording each handshake request it received. */
  function negotiation(
    ctx: Context, handle: string, reply: () => unknown, answer: (params: unknown) => unknown = () => null,
  ): unknown[] {
    const handshakes: unknown[] = []
    ctx.execHosts.register({ handle: ExecHostHandle(handle), displayName: handle }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const peer: RpcPeer = new RpcPeer(toDaemon, toHost, peerLimits, async (method, params) => {
          if (method === 'auth') {
            handshakes.push(params)
            return reply()
          }
          return answer(params)
        })
        return {
          input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: peer.closed,
          close: () => { toDaemon.end(); toHost.end() },
        }
      },
    })
    return handshakes
  }

  it('sends the protocol, required capabilities and host identity, and fixes the verdict for the connection', async () => {
    const ctx = await boot(serve)
    // A reply with a field this host does not know still authenticates.
    const handshakes = negotiation(ctx, 'negotiated', () => ({ ...authReply(), surprise: 'ignored' }), () => 'ran')
    const signal = new AbortController().signal
    const handle = ExecHostHandle('negotiated')
    const caps = await ctx.execHosts.capabilities(handle, { signal })
    expect(caps).toMatchObject({ platform: process.platform, home: '/' })
    // A missing or empty `home` fails handshake validation.
    negotiation(ctx, 'missing-home', () => {
      const { home: _home, ...missing } = authReply()
      return missing
    })
    await expect(ctx.execHosts.capabilities(ExecHostHandle('missing-home'), { signal })).rejects.toThrow()
    negotiation(ctx, 'empty-home', () => ({ ...authReply(), home: '' }))
    await expect(ctx.execHosts.capabilities(ExecHostHandle('empty-home'), { signal })).rejects.toThrow()
    const call = ctx.execHosts.define(() => 'ran', { result: z.string() })
    await expect(call(handle, undefined, { signal })).resolves.toBe('ran')
    await expect(call(handle, undefined, { signal })).resolves.toBe('ran')
    // One handshake served the capability read and both runs: the verdict is fixed per connection.
    expect(handshakes).toHaveLength(1)
    const handshake = z.object({
      protocol: z.object({ major: z.number(), minor: z.number() }),
      requires: z.array(z.string()),
      host: z.object({ version: z.string() }),
      mechanisms: z.array(z.string()),
      limits: z.object({ maxMessageBytes: z.number() }),
    }).loose().parse(handshakes[0])
    expect(handshake.protocol).toEqual(EXEC_HOST_PROTOCOL_VERSION)
    expect(handshake.requires).toEqual([])
    expect(handshake.mechanisms).toEqual(['transport'])
    expect(handshake.host.version).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('refuses a daemon that speaks another protocol major, naming both ends and the daemon path', async () => {
    const ctx = await boot(serve)
    negotiation(ctx, 'major', () => ({ ...authReply(), protocol: { major: EXEC_HOST_PROTOCOL_VERSION.major + 1, minor: 0 } }))
    const refused = ctx.execHosts.capabilities(ExecHostHandle('major'), { signal: new AbortController().signal })
    await expect(refused).rejects.toMatchObject(withCode(EXEC_HOST_PROTOCOL_UNSUPPORTED))
    await expect(refused).rejects.toThrow(`speaking protocol ${EXEC_HOST_PROTOCOL_VERSION.major + 1}.0`)
    await expect(refused).rejects.toThrow('A connection never mixes protocol majors')
    await expect(refused).rejects.toThrow('/test/daemon.js')
    await expect(refused).rejects.toThrow(`Upgrade this Harness so both ends speak protocol ${EXEC_HOST_PROTOCOL_VERSION.major + 1}`)
  })

  it('reports a daemon that refuses the handshake with the protocol code rather than as an unreachable host', async () => {
    const ctx = await boot(serve)
    const refusal = new RemoteRequestError({ name: 'Error', message: 'the daemon speaks another protocol', code: EXEC_HOST_PROTOCOL_UNSUPPORTED })
    ctx.execHosts.register({ handle: ExecHostHandle('refusing'), displayName: 'Refusing' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const peer: RpcPeer = new RpcPeer(toDaemon, toHost, peerLimits, async () => await Promise.reject(refusal))
        return {
          input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: peer.closed,
          close: () => { toDaemon.end(); toHost.end() },
        }
      },
    })
    const refused = ctx.execHosts.capabilities(ExecHostHandle('refusing'), { signal: new AbortController().signal })
    await expect(refused).rejects.toMatchObject(withCode(EXEC_HOST_PROTOCOL_UNSUPPORTED))
    await expect(refused).rejects.toThrow('the daemon speaks another protocol')
  })

  it('reports a daemon refusal of the policy as an unavailable sandbox rather than a failed run', async () => {
    const ctx = await boot(serve)
    fakeDaemon(ctx, 'refusing', { sandbox: { runners: ['bwrap'], enforcement: 'full' } })
    const refuses: RpcHandler = async (method) => {
      if (method === 'auth') return authReply({ sandbox: { runners: ['bwrap'], enforcement: 'full' } })
      return Promise.reject(new RemoteRequestError({ name: 'HarnessError', message: 'the sandbox runner vanished before the run', code: SANDBOX_UNAVAILABLE }))
    }
    ctx.execHosts.register({ handle: ExecHostHandle('vanishing'), displayName: 'Vanishing' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const peer = new RpcPeer(toDaemon, toHost, peerLimits, refuses)
        return {
          input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: peer.closed,
          close: () => { toDaemon.end(); toHost.end() },
        }
      },
    })
    const signal = new AbortController().signal
    const call = ctx.execHosts.define(() => 1, { result: z.number() })
    const failure = await call(ExecHostHandle('vanishing'), undefined, {
      signal, sandbox: { mode: 'read-only', workspaceRoot: '/' },
    }).then(() => undefined, (error: unknown) => error as Error & { code?: string; remote?: { code?: string } })
    expect(failure).toMatchObject({ name: 'ExecHostError', code: SANDBOX_UNAVAILABLE })
    expect(failure?.remote).toEqual({
      name: 'HarnessError', message: 'the sandbox runner vanished before the run', code: SANDBOX_UNAVAILABLE,
    })
  })
})

describe('protocol 2.0 between this host and its daemon', () => {
  /** Whether this machine can run bubblewrap, which decides whether its daemon can confine a command. */
  const bwrapUsable = probeRunner('bwrap')

  it('handshakes with protocol 2.0 and no capability names on either end', async () => {
    const ctx = await boot(serve)
    const handle = ExecHostHandle('tapped')
    const fromHostBytes: Buffer[] = []
    const fromDaemonBytes: Buffer[] = []
    ctx.execHosts.register({ handle, displayName: 'Tapped' }, {
      async open() {
        const fromHost = new PassThrough()
        const toDaemon = new PassThrough()
        const fromDaemon = new PassThrough()
        const toHost = new PassThrough()
        fromHost.on('data', (chunk: Buffer) => {
          fromHostBytes.push(chunk)
          toDaemon.write(chunk)
        })
        // The host peer destroys its output when it closes, which ends the daemon's input too.
        fromHost.on('close', () => { toDaemon.end() })
        fromDaemon.on('data', (chunk: Buffer) => {
          fromDaemonBytes.push(chunk)
          toHost.write(chunk)
        })
        const ended = serveConnection({ input: toDaemon, output: fromDaemon, mechanisms: ['transport'], authTimeoutMs: 1000 })
        return { input: toHost, output: fromHost, security: { kind: 'authenticated-transport' as const }, ended, close: () => { toDaemon.end() } }
      },
    })
    await expect(ctx.execHosts.capabilities(handle, { signal: new AbortController().signal })).resolves
      .toMatchObject({ platform: process.platform })
    expect(EXEC_HOST_PROTOCOL_VERSION).toEqual({ major: 2, minor: 0 })
    expect([EXEC_HOST_CAPABILITIES, EXEC_HOST_REQUIRED_CAPABILITIES]).toEqual([[], []])
    const auth = decodeFrames(Buffer.concat(fromHostBytes)).find(frame => frame.type === 'request' && frame.method === 'auth')
    expect(auth?.params).toMatchObject({ protocol: { major: 2, minor: 0 }, requires: [] })
    const reply = decodeFrames(Buffer.concat(fromDaemonBytes)).find(frame => frame.type === 'result' && frame.id === auth?.id)
    expect(reply?.value).toMatchObject({ protocol: { major: 2, minor: 0 }, capabilities: [] })
  })

  it('fences the file writes of a confined call on any host', async () => {
    const ctx = await boot(serve)
    const inside = join(root!, 'inside.txt')
    // Outside every writable root, including the temp areas `workspace-write` grants; the guard refuses before writing.
    const outside = join('/', `${basename(root!)}-outside.txt`)
    const write = ctx.execHosts.define(async (paths: { inside: string; outside: string }, env) => {
      await env.fs.writeFile(paths.inside, 'kept')
      const fenced = await env.fs.writeFile(paths.outside, 'x').then(() => 'written', (error: unknown) => (error as NodeJS.ErrnoException).code)
      return { mode: env.sandbox.mode, fenced }
    }, { result: z.object({ mode: z.string(), fenced: z.string() }) })
    await expect(write(target(ctx), { inside, outside }, {
      signal: new AbortController().signal, sandbox: { mode: 'workspace-write', workspaceRoot: root! },
    })).resolves.toEqual({ mode: 'workspace-write', fenced: 'SANDBOX_DENIED' })
    expect(await readFile(inside, 'utf8')).toBe('kept')
    await expect(access(outside)).rejects.toThrow('ENOENT')
  })

  it('exposes FileSystem-aligned env.files inside real daemon runs and enforces sandbox writes', async () => {
    const ctx = await boot(serve)
    const inside = join(root!, 'env-files.txt')
    const outside = join('/', `${basename(root!)}-env-files-outside.txt`)
    const runFiles = ctx.execHosts.define(async (paths: { inside: string; outside: string }, env) => {
      const target = await env.files.resolve(paths.inside)
      const created = await env.files.writeText(target, 'line1\nline2\n', { createMode: 0o644, expected: { kind: 'createIfAbsent' } })
      const edited = await env.files.editText(target, { oldString: 'line2', newString: 'line2-edited', replaceAll: false }, { version: created.version })
      const text = await env.files.readText(target)
      const dir = await env.files.resolve(env.path.dirname(paths.inside))
      const names = (await env.files.listDir(dir)).map(entry => entry.name)
      const outsideTarget = await env.files.resolve(paths.outside)
      const deniedCode = await env.files.writeText(outsideTarget, 'nope', { createMode: 0o644 })
        .then(() => null, (error: unknown) => (error as { code?: unknown }).code)
      return { text, editedAfter: edited.after, hasFile: names.includes('env-files.txt'), deniedCode }
    }, { result: z.object({ text: z.string(), editedAfter: z.string(), hasFile: z.boolean(), deniedCode: z.string().nullable() }) })
    await expect(runFiles(target(ctx), { inside, outside }, {
      signal: new AbortController().signal, sandbox: { mode: 'workspace-write', workspaceRoot: root! },
    })).resolves.toEqual({
      text: 'line1\nline2-edited\n',
      editedAfter: 'line1\nline2-edited\n',
      hasFile: true,
      deniedCode: 'FS_SANDBOX_DENIED',
    })
    expect(await readFile(inside, 'utf8')).toBe('line1\nline2-edited\n')
    await expect(access(outside)).rejects.toThrow('ENOENT')
  })

  it.skipIf(!bwrapUsable)('runs a confined command wrapped where the daemon can confine it', async () => {
    const ctx = await boot(serve)
    const signal = new AbortController().signal
    await expect(ctx.execHosts.capabilities(target(ctx), { signal })).resolves
      .toMatchObject({ sandbox: { runners: ['bwrap'], enforcement: 'full' } })
    const allowed = join(root!, 'inside.txt')
    // The workspace's parent exists inside the runner's profile and stays read-only, so writing there is a denial.
    const denied = join(root!, '..', `${basename(root!)}-denied.txt`)
    const command = ctx.execHosts.define(async (paths: { allowed: string; denied: string }, env) => {
      const written = await env.exec(['sh', '-c', 'echo confined > "$0"', paths.allowed])
      const refused = await env.exec(['sh', '-c', 'echo x > "$0"', paths.denied])
      return {
        written: `${written.exitCode} ${written.sandbox?.denied} ${written.sandbox?.enforcement}`,
        refused: `${refused.exitCode === 0 ? 'ok' : 'failed'} ${refused.sandbox?.denied} ${refused.sandbox?.enforcement}`,
      }
    }, { result: z.object({ written: z.string(), refused: z.string() }) })
    await expect(command(target(ctx), { allowed, denied }, { signal, sandbox: { mode: 'workspace-write', workspaceRoot: root! } }))
      .resolves.toEqual({ written: '0 false full', refused: 'failed true full' })
    expect(await readFile(allowed, 'utf8')).toBe('confined\n')
    await expect(access(denied)).rejects.toThrow('ENOENT')
  })
})

describe('waiting for a cancelled run to stop', () => {
  /** Settles once `signal` aborts. */
  const aborted = (signal: AbortSignal): Promise<void> => new Promise((resolve) => { signal.addEventListener('abort', () => { resolve() }) })

  /** A daemon which serves each run with `answer`, given the run's signal and a function that ends the channel. */
  function daemonWith(ctx: Context, handle: string, answer: (signal: AbortSignal, hangUp: () => void) => unknown): void {
    ctx.execHosts.register({ handle: ExecHostHandle(handle), displayName: handle }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const hangUp = (): void => { toDaemon.end(); toHost.end() }
        const peer: RpcPeer = new RpcPeer(toDaemon, toHost, peerLimits, async (method, _params, signal) => {
          if (method === 'auth') return authReply()
          return await answer(signal, hangUp)
        })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' as const }, ended: peer.closed, close: hangUp }
      },
    })
  }

  it('reports a long command a real daemon stopped once its process has ended, and keeps the connection', async () => {
    const killGraceMs = 300
    const ctx = await boot(serve, { killGraceMs })
    const file = join(root!, 'pid')
    // The command ignores SIGTERM, so it ends only at the SIGKILL escalation, after the function itself has stopped.
    const script = [
      "process.on('SIGTERM', () => {})",
      `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.pid))`,
      'setInterval(() => {}, 1000)',
    ].join('; ')
    const started = Promise.withResolvers<undefined>()
    const controller = new AbortController()
    const pending = runOnce(ctx.execHosts, target(ctx), async (args: { node: string; script: string; file: string }, env) => {
      env.exec([args.node, '-e', args.script]).catch(() => {
        // The cancellation kills this child; its rejection is expected.
      })
      while (await env.fs.readFile(args.file, 'utf8').catch(() => '') === '') {
        // Wait for the child to record its pid.
      }
      await env.origin.started()
      // The cancellation can reach the run before the answer to `started` does.
      if (!env.signal.aborted) await new Promise((resolve) => { env.signal.addEventListener('abort', resolve) })
      throw new Error('stopped on cancellation')
    }, { node, script, file }, {
      signal: controller.signal, awaitStop: true, result: z.null(), handlers: { started: () => { started.resolve(undefined) } },
    })
    await started.promise
    const pid = Number(await readFile(file, 'utf8'))
    const cancelledAt = performance.now()
    controller.abort(new Error('stop'))
    const failure = await pending.then(() => undefined, (error: unknown) => error)
    expect(failure).toEqual(withCode('EXEC_HOST_RUN_STOPPED'))
    expect(failure).toMatchObject({ message: 'Execution host "local" stopped the cancelled run; every process it started has ended' })
    expect(performance.now() - cancelledAt).toBeGreaterThanOrEqual(killGraceMs - 5)
    expect(exists(pid)).toBe(false)
    await expect(runOnce(ctx.execHosts, target(ctx), () => 'next', null, { signal: new AbortController().signal, awaitStop: true, result: z.string() }))
      .resolves.toBe('next')
  })

  it('resolves with the result of a run that finished before its cancellation reached the daemon', async () => {
    const ctx = await boot(serve)
    const reached = Promise.withResolvers<undefined>()
    daemonWith(ctx, 'finishing', async (signal) => {
      reached.resolve(undefined)
      await aborted(signal)
      return 'finished'
    })
    const controller = new AbortController()
    const call = ctx.execHosts.define(() => 'finished', { result: z.string() })
    const pending = call(ExecHostHandle('finishing'), undefined, { signal: controller.signal, awaitStop: true })
    await reached.promise
    controller.abort(new Error('stop'))
    await expect(pending).resolves.toBe('finished')
  })

  it('reports an unknown outcome when the connection ends after the cancellation, or the registry is disposed, before the daemon answers', async () => {
    const ctx = await boot(serve)
    const reached = Promise.withResolvers<undefined>()
    daemonWith(ctx, 'hanging-up', async (signal, hangUp) => {
      reached.resolve(undefined)
      await aborted(signal)
      hangUp()
      return await new Promise(() => {})
    })
    const call = ctx.execHosts.define(() => null, { result: z.null() })
    const controller = new AbortController()
    const dropped = call(ExecHostHandle('hanging-up'), undefined, { signal: controller.signal, awaitStop: true })
    await reached.promise
    controller.abort(new Error('stop'))
    await expect(dropped).rejects.toEqual(withCode('EXEC_HOST_OUTCOME_UNKNOWN'))
    await expect(dropped).rejects.toThrow('Execution host peer disconnected; the outcome of pending requests is unknown')

    const waiting = Promise.withResolvers<undefined>()
    daemonWith(ctx, 'silent', async () => {
      waiting.resolve(undefined)
      return await new Promise(() => {})
    })
    const cancelling = new AbortController()
    const disposed = call(ExecHostHandle('silent'), undefined, { signal: cancelling.signal, awaitStop: true })
    await waiting.promise
    cancelling.abort(new Error('stop'))
    await context!.fiber.dispose()
    context = undefined
    await expect(disposed).rejects.toEqual(withCode('EXEC_HOST_OUTCOME_UNKNOWN'))
    await expect(disposed).rejects.toThrow('Execution host is disposed')
  })

  it('reports a run cancelled before it was sent as stopped: already cancelled, while connecting, or waiting to be sent as parts', async () => {
    const ctx = await boot(serve, { maxFrameBytes: 1024, maxMessageBytes: 8192 })
    const call = ctx.execHosts.define((bytes: Uint8Array | null) => bytes?.length ?? 0, { result: z.number() })
    const unsent = 'The run was cancelled before it was sent to execution host "queued"; nothing ran there'
    const early = call(ExecHostHandle('queued'), null, { signal: AbortSignal.abort(new Error('early')), awaitStop: true })
    await expect(early).rejects.toEqual(withCode('EXEC_HOST_RUN_STOPPED'))
    await expect(early).rejects.toThrow(unsent)

    const opening = Promise.withResolvers<undefined>()
    ctx.execHosts.register({ handle: ExecHostHandle('connecting'), displayName: 'Connecting' }, {
      open: ({ signal }) => {
        opening.resolve(undefined)
        return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(asError(signal.reason)) }) })
      },
    })
    const connecting = new AbortController()
    const waiting = call(ExecHostHandle('connecting'), null, { signal: connecting.signal, awaitStop: true })
    await opening.promise
    connecting.abort(new Error('stop'))
    await expect(waiting).rejects.toEqual(withCode('EXEC_HOST_RUN_STOPPED'))
    await expect(waiting).rejects.toThrow('The run was cancelled before it was sent to execution host "connecting"; nothing ran there')

    // A channel whose writes complete only when the test lets them, so a message sent as parts keeps its room.
    let hold = false
    const held: (() => void)[] = []
    const runs: unknown[] = []
    ctx.execHosts.register({ handle: ExecHostHandle('queued'), displayName: 'Queued' }, {
      async open() {
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const output = new Writable({
          write(chunk: Buffer, _encoding, callback) {
            toDaemon.write(chunk)
            if (hold) held.push(callback)
            else callback()
          },
        })
        const peer = new RpcPeer(toDaemon, toHost, peerLimits, async (method, params) => {
          if (method === 'auth') return authReply()
          runs.push(params)
          return 5000
        })
        return {
          input: toHost, output, security: { kind: 'authenticated-transport' as const }, ended: peer.closed,
          close: () => { output.destroy(); toDaemon.end(); toHost.end() },
        }
      },
    })
    const signal = new AbortController().signal
    await ctx.execHosts.capabilities(ExecHostHandle('queued'), { signal })
    hold = true
    const first = call(ExecHostHandle('queued'), new Uint8Array(5000), { signal })
    const controller = new AbortController()
    // Both runs are sent as parts and together exceed maxMessageBytes, so this one waits for the first to be sent.
    const queued = call(ExecHostHandle('queued'), new Uint8Array(5000), { signal: controller.signal, awaitStop: true })
    await new Promise(resolve => setImmediate(resolve))
    controller.abort(new Error('stop'))
    await expect(queued).rejects.toEqual(withCode('EXEC_HOST_RUN_STOPPED'))
    await expect(queued).rejects.toThrow(unsent)
    hold = false
    for (const release of held.splice(0)) release()
    await expect(first).resolves.toBe(5000)
    expect(runs).toHaveLength(1)
  })
})
