/**
 * The `execHostOption` Remote: the hosts it follows, the directories it reads on a host, the workspace directory it
 * creates for one of them, and the hosts it records on a new Session of such a workspace. The last cases run the real
 * exec-host-policy service over an execution host whose remote functions execute in this process, so the recorded
 * events are the ones a Session keeps.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, parse, join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent, type SessionStartSource } from '@deepseek-ai/dsh-agent'
import {
  createUnpublishedSession, MemorySessionDataService, scopedAgent,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecHostHandle, ExecHostOpenProgressReporter } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-error'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { SessionLogOffset, type SessionHeaderMeta, type SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ExecHostPolicyPlugin from '@deepseek-ai/dsh-exec-host-policy'
import type { AllowedHost } from '@deepseek-ai/dsh-exec-host-policy'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { ExecHostOptionService, type ExecHostOptionConnectProgress } from '../src/index.ts'
import { inProcessRegistry, runFailure, type InProcessRegistry } from './fixtures/in-process-registry.ts'

const contexts: Context[] = []
let directory: string | undefined

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

/** A store directory for the cases that create no workspace; nothing writes it. */
const NO_STORE = join(tmpdir(), 'dsh-client-ui-exec-host-no-store')

/**
 * Boot a context with the services one case needs and load this package's plugin.
 * @param services - service doubles to provide, each standing in for one Host service.
 * @param workspaces - the directory the plugin keeps remote workspaces in.
 * @returns the registered Remote.
 */
async function boot(services: {
  readonly execHostPolicy?: object
  readonly execHosts?: object
}, workspaces = NO_STORE): Promise<ExecHostOptionService> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  if (services.execHostPolicy !== undefined) ctx.provide('execHostPolicy', services.execHostPolicy)
  if (services.execHosts !== undefined) ctx.provide('execHosts', services.execHosts)
  await ctx.plugin(ExecHostOptionService, { workspaces })
  const remote = ctx.get('execHostOption')
  if (remote === undefined) throw new Error('the execution-host service did not register')
  return remote
}

/** One call that changes a Session, as an exec-host-policy service double received it; a selection with its signal. */
type ServiceCall =
  | readonly ['setAllowedHosts', readonly AllowedHost[]]
  | readonly ['setCurrentHost', AllowedHost, AbortSignal | undefined]

/**
 * An exec-host-policy service double that records the calls that change a Session, in order.
 * @param rejections - the errors its first selections reject with, one per call; later selections fulfill.
 * @returns the service and the calls it received.
 */
function hostService(rejections: readonly Error[] = []): { service: object; calls: ServiceCall[] } {
  const calls: ServiceCall[] = []
  const pending = [...rejections]
  const service = {
    localAlias: 'local',
    setAllowedHosts: (_session: Session, hosts: readonly AllowedHost[]) => { calls.push(['setAllowedHosts', hosts]) },
    setCurrentHost: async (_agent: Agent, host: AllowedHost, signal?: AbortSignal) => {
      calls.push(['setCurrentHost', host, signal])
      const rejection = pending.shift()
      if (rejection !== undefined) throw rejection
    },
  }
  return { service, calls }
}

/** A registry double that only lists its execution hosts, as choosing one needs. */
function listingRegistry(...handles: readonly string[]): object {
  return { list: () => handles.map(handle => execHostInfo(handle, `${handle} host`)) }
}

/** A registry whose every run reports a missing path, so a read fails without touching a filesystem. */
function missingRegistry(): object {
  return {
    limits: { maxMessageBytes: 1024 },
    list: () => [execHostInfo('build')],
    handle: (value: string) => value,
    capabilities: async () => await Promise.resolve({
      platform: process.platform, cwd: '/remote/cwd', home: '/remote/home', sandbox: { runners: [], enforcement: 'none' },
    }),
    define: () => async () => {
      throw runFailure({ name: 'FsError', message: 'cannot list: not found', code: 'FS_NOT_FOUND' })
    },
  }
}

/** A registry whose host answers nothing: reading its capabilities and every run raise the given failure. */
function failingRegistry(failure: unknown): object {
  return {
    limits: { maxMessageBytes: 1024 },
    list: () => [execHostInfo('build')],
    handle: (value: string) => value,
    capabilities: async () => { throw failure },
    define: () => async () => { throw failure },
  }
}

/** Execution host metadata the in-process registry lists. */
function execHostInfo(handle: string, displayName = handle): { readonly handle: ExecHostHandle; readonly displayName: string } {
  return { handle: brandString<ExecHostHandle>(handle), displayName }
}

/**
 * Boot the Remote over the `build` execution host, whose directory reads run in this process against a temporary
 * directory that holds the directories `alpha` and `beta` and the file `notes.txt`. The plugin keeps remote
 * workspaces in a directory beside them that does not exist yet.
 * @param options - the working directory and home the host reports, its display name, and the exec-host-policy service
 *   double to provide instead of one that records nothing.
 * @returns the Remote, the temporary directory, and the directory that holds the remote workspaces once one exists.
 */
async function bench(
  options: {
    readonly cwd?: string
    readonly home?: string | ((root: string) => string)
    readonly displayName?: string
    readonly execHostPolicy?: object
  } = {},
): Promise<{ remote: ExecHostOptionService; root: string; store: string }> {
  directory ??= await realpath(await mkdtemp(join(tmpdir(), 'dsh-client-ui-exec-host-')))
  for (const name of ['alpha', 'beta']) await mkdir(join(directory, name), { recursive: true })
  await writeFile(join(directory, 'notes.txt'), 'readme\n')
  const store = join(directory, 'store')
  const home = typeof options.home === 'function' ? options.home(directory) : (options.home ?? directory)
  const remote = await boot({
    execHostPolicy: options.execHostPolicy ?? hostService().service,
    execHosts: inProcessRegistry([execHostInfo('build', options.displayName ?? 'Build host')], { cwd: options.cwd ?? directory, home }),
  }, store)
  return { remote, root: directory, store }
}

describe('listDirectories', () => {
  it('lists the direct subdirectories of the requested directory with its ancestry', async () => {
    const { remote, root } = await bench()
    const listing = await remote.listDirectories('build', root, AbortSignal.timeout(5_000))
    expect(listing.path).toBe(root)
    expect(listing.root).toBe(parse(root).root)
    expect(listing.home).toBe(root)
    expect(listing.directories).toEqual([
      { name: 'alpha', path: join(root, 'alpha'), hidden: false },
      { name: 'beta', path: join(root, 'beta'), hidden: false },
    ])
    expect(listing.truncated).toBe(false)
    // The trail runs from the host's root to the level itself, one crumb per level, each a jump target.
    expect(listing.crumbs[0]).toEqual({ name: parse(root).root, path: parse(root).root, hidden: false })
    expect(listing.crumbs.at(-1)).toEqual({ name: basename(root), path: root, hidden: false })
    // Every crumb is an ancestor of the one after it, so the trail walks from the root to the level by construction.
    for (const [index, crumb] of listing.crumbs.entries()) {
      if (index === 0) continue
      expect(parse(crumb.path).dir).toBe(listing.crumbs[index - 1]?.path)
    }
    // The second read reuses the file operations the first one defined.
    await expect(remote.listDirectories('build', join(root, 'alpha'), AbortSignal.timeout(5_000))).resolves.toMatchObject({
      path: join(root, 'alpha'),
      home: root,
      directories: [],
    })
  })

  it('defaults to the execution host home directory when path is omitted', async () => {
    const { remote, root } = await bench({ home: base => join(base, 'alpha') })
    const homeDir = join(root, 'alpha')
    const initial = await remote.listDirectories('build', undefined, AbortSignal.timeout(5_000))
    expect(initial.path).toBe(homeDir)
    expect(initial.home).toBe(homeDir)
    expect(initial.directories).toEqual([])
    // Explicit paths keep the execution host's home anchor.
    const parent = await remote.listDirectories('build', root, AbortSignal.timeout(5_000))
    expect(parent.path).toBe(root)
    expect(parent.home).toBe(homeDir)
  })

  it('reports a missing default home directory with its resolved path and parent', async () => {
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: missingRegistry() })
    await expect(remote.listDirectories('build', undefined, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory',
      details: { path: '/remote/home', parent: '/remote' },
    })
  })

  it.skipIf(process.platform === 'win32')('roots the ancestry at the filesystem root itself', async () => {
    const { remote, root } = await bench()
    const listing = await remote.listDirectories('build', parse(root).root, AbortSignal.timeout(5_000))
    expect(listing.root).toBe(parse(root).root)
    expect(listing.crumbs).toEqual([{ name: parse(root).root, path: parse(root).root, hidden: false }])
  })

  it.skipIf(process.platform !== 'win32')('names the volume root in a failed read one level below it', async () => {
    const { remote, root } = await bench()
    const volumeRoot = parse(root).root
    await expect(remote.listDirectories('build', join(volumeRoot, 'no-such-directory'), AbortSignal.timeout(5_000)))
      .rejects.toMatchObject({ code: 'execHostOption/not-a-directory', details: { parent: volumeRoot } })
  })

  it('reports a missing directory with the parent the menu climbs to', async () => {
    const { remote, root } = await bench()
    const missing = join(root, 'gone')
    await expect(remote.listDirectories('build', missing, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory',
      details: { path: missing, parent: root },
    })
  })

  it('reports a file as not a directory, naming the directory above it', async () => {
    const { remote, root } = await bench()
    await expect(remote.listDirectories('build', join(root, 'notes.txt'), AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory',
      details: { parent: root },
    })
  })

  it('reads a failed path in the syntax the path itself shows', async () => {
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: missingRegistry() })
    // A Windows host behind a path the client was handed in Windows syntax.
    await expect(remote.listDirectories('build', 'C:\\Users\\qyj\\project', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory',
      details: { path: 'C:\\Users\\qyj\\project', parent: 'C:\\Users\\qyj' },
    })
    // At a root there is nowhere to climb, so the menu offers no way up.
    await expect(remote.listDirectories('build', '/', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      details: { path: '/', parent: null },
    })
  })

  it('reports a host it does not list as unknown, also one that carries the local host\'s name', async () => {
    const { remote, root } = await bench()
    await expect(remote.listDirectories('ghost', root, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'ghost' },
    })
    const named = await boot({ execHostPolicy: hostService().service, execHosts: listingRegistry('local', 'build') })
    await expect(named.listDirectories('local', root, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'local' },
    })
  })

  it('reports an unreachable host as unavailable', async () => {
    const connectFailed = await boot({
      execHostPolicy: hostService().service,
      execHosts: {
        limits: { maxMessageBytes: 1024 },
        list: () => [execHostInfo('build')],
        handle: (value: string) => value,
        capabilities: async () => { throw new HarnessError('the connection closed', 'EXEC_HOST_UNREACHABLE') },
        define: () => async () => { throw new HarnessError('the connection closed', 'EXEC_HOST_UNREACHABLE') },
      },
    })
    await expect(connectFailed.listDirectories('build', undefined, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build', reason: 'unreachable' },
    })
    const readFailed = await boot({
      execHostPolicy: hostService().service,
      execHosts: {
        limits: { maxMessageBytes: 1024 },
        list: () => [execHostInfo('build')],
        handle: (value: string) => value,
        capabilities: async () => await Promise.resolve({
          platform: process.platform, cwd: '/remote/cwd', home: '/remote/home', sandbox: { runners: [], enforcement: 'none' },
        }),
        define: () => async () => { throw new HarnessError('the connection closed', 'EXEC_HOST_UNREACHABLE') },
      },
    })
    await expect(readFailed.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build', reason: 'unreachable' },
    })
    // The failure keeps the transport's own diagnostic rather than a fixed sentence.
    await expect(readFailed.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toThrow('the connection closed')
  })

  it('recognizes a setup failure behind a plain error from the provider', async () => {
    const cause = new HarnessError('Node executable was not found', 'EXEC_HOST_SSH_NODE_NOT_FOUND')
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: failingRegistry(new Error('connection failed', { cause })) })
    await expect(remote.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'connection failed',
      details: { host: 'build', reason: 'nodeNotFound' },
    })
  })

  it('reports a failure that is not a harness error as unavailable', async () => {
    const remote = await boot({
      execHostPolicy: hostService().service,
      execHosts: {
        limits: { maxMessageBytes: 1024 },
        list: () => [execHostInfo('build')],
        handle: (value: string) => value,
        capabilities: async () => await Promise.resolve({
          platform: process.platform, cwd: '/remote/cwd', home: '/remote/home', sandbox: { runners: [], enforcement: 'none' },
        }),
        define: () => async () => { throw 'nothing listens' },
      },
    })
    await expect(remote.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'nothing listens',
    })
  })

  it('refuses to read while the Host runs no execution-host registry or no exec-host-policy service', async () => {
    const withoutRegistry = await boot({})
    await expect(withoutRegistry.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'this Host runs no execution-host registry',
    })
    const withoutPolicy = await boot({ execHosts: listingRegistry('build') })
    await expect(withoutPolicy.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'this Host runs no exec-host-policy service',
    })
  })

  it('stops a cancelled read', async () => {
    const { remote, root } = await bench()
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(remote.listDirectories('build', root, controller.signal)).rejects.toThrow('cancelled')
  })
})

describe('connect', () => {
  /** Read one connect stream to its end. */
  const collect = async (stream: AsyncIterable<ExecHostOptionConnectProgress>): Promise<ExecHostOptionConnectProgress[]> => {
    const items: ExecHostOptionConnectProgress[] = []
    for await (const item of stream) items.push(item)
    return items
  }

  /** A registry double whose one host opens as `capabilities` scripts it. */
  const registryWith = (
    capabilities: (handle: string, options: { readonly progress?: ExecHostOpenProgressReporter }) => Promise<unknown>,
  ) => ({
    limits: { maxMessageBytes: 1024 },
    list: () => [execHostInfo('build')],
    handle: (value: string) => value,
    capabilities,
    define: () => async () => { throw new HarnessError('unused', 'EXEC_HOST_RUN_FAILED') },
  })

  it('streams the stages and log lines the open reports and ends once the connection is open', async () => {
    const remote = await boot({
      execHostPolicy: hostService().service,
      execHosts: registryWith(async (_handle, { progress }) => {
        progress?.stage('connect')
        progress?.log('info', 'resolved build.example')
        // The stream has delivered the reports above and waits for the next one.
        await new Promise(resolve => setTimeout(resolve, 0))
        progress?.stage('node')
        progress?.log('warn', 'slow mirror')
      }),
    })
    await expect(collect(remote.connect('build', AbortSignal.timeout(5_000)))).resolves.toEqual([
      { kind: 'stage', stage: 'connect' },
      { kind: 'log', line: 'resolved build.example' },
      { kind: 'stage', stage: 'node' },
      { kind: 'log', line: 'warn: slow mirror' },
    ])
  })

  it('ends at once for a connection that is already open', async () => {
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: inProcessRegistry([execHostInfo('build', 'Build host')]) })
    await expect(collect(remote.connect('build', AbortSignal.timeout(5_000)))).resolves.toEqual([])
  })

  it('reports a missing registry or policy service, a host it does not list, and an unavailable host with the Remote\'s error codes', async () => {
    const withoutRegistry = await boot({})
    await expect(collect(withoutRegistry.connect('build', AbortSignal.timeout(5_000)))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build' },
    })
    // Without the exec-host-policy service no Session could use the host, so none is opened.
    const withoutPolicy = await boot({ execHosts: inProcessRegistry([execHostInfo('build')]) })
    await expect(collect(withoutPolicy.connect('build', AbortSignal.timeout(5_000)))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build' },
    })
    const unknown = await boot({ execHostPolicy: hostService().service, execHosts: inProcessRegistry([execHostInfo('build'), execHostInfo('local')]) })
    await expect(collect(unknown.connect('other', AbortSignal.timeout(5_000)))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'other' },
    })
    // A registered host that carries the local host's name is not listed, so it is not opened either.
    await expect(collect(unknown.connect('local', AbortSignal.timeout(5_000)))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'local' },
    })
    const unavailable = await boot({
      execHostPolicy: hostService().service,
      execHosts: registryWith(async (_handle, { progress }) => {
        progress?.log('error', 'the daemon is gone')
        throw new HarnessError('the daemon is gone', 'EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED')
      }),
    })
    const stream = unavailable.connect('build', AbortSignal.timeout(5_000))[Symbol.asyncIterator]()
    // The failure follows the lines the open reported before it.
    await expect(stream.next()).resolves.toEqual({ done: false, value: { kind: 'log', line: 'error: the daemon is gone' } })
    await expect(stream.next()).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'the daemon is gone',
      details: { host: 'build', reason: 'nodeBootstrapFailed' },
    })
  })

  it('stops a cancelled connection, including one cancelled while opening', async () => {
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: inProcessRegistry([execHostInfo('build')]) })
    const preCancelled = new AbortController()
    preCancelled.abort(new Error('cancelled before'))
    await expect(collect(remote.connect('build', preCancelled.signal))).rejects.toThrow('cancelled before')

    const controller = new AbortController()
    const reason = new Error('cancelled while connecting')
    const checking = await boot({
      execHostPolicy: hostService().service,
      execHosts: registryWith(async () => {
        controller.abort(reason)
        throw new HarnessError('the daemon closed', 'EXEC_HOST_UNREACHABLE')
      }),
    })
    await expect(collect(checking.connect('build', controller.signal))).rejects.toBe(reason)
  })
})

describe('configuration', () => {
  it('refuses to load without the directory of the remote workspaces', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await expect(ctx.plugin(ExecHostOptionService, {} as never)).rejects.toThrow('workspaces')
    expect(ctx.get('execHostOption')).toBeUndefined()
  })
})

describe('watchHosts', () => {
  it('yields the listed hosts now and after each change of the registry, until its signal ends it', async () => {
    const { service } = hostService()
    let handles = ['local', 'build']
    const remote = await boot({ execHostPolicy: service, execHosts: { list: () => handles.map(handle => execHostInfo(handle, `${handle} host`)) } })
    const stop = new AbortController()
    const lists = remote.watchHosts(stop.signal)[Symbol.asyncIterator]()
    // An execution host that carries the local host's name cannot be chosen, so it is not listed.
    await expect(lists.next()).resolves.toEqual({ done: false, value: [{ handle: 'build', displayName: 'build host' }] })

    const next = lists.next()
    handles = ['build', 'ci']
    contexts.at(-1)!.emit('exec-hosts/change')
    await expect(next).resolves.toEqual({
      done: false, value: [{ handle: 'build', displayName: 'build host' }, { handle: 'ci', displayName: 'ci host' }],
    })

    const last = lists.next()
    stop.abort()
    await expect(last).resolves.toEqual({ done: true, value: undefined })
    // A change after the stream ended wakes nothing.
    contexts.at(-1)!.emit('exec-hosts/change')
  })

  it.each([
    ['exec-host-policy service', 'execHostPolicy', 'execHosts'],
    ['execution-host registry', 'execHosts', 'execHostPolicy'],
  ] as const)('lists again when the %s loads or unloads after the stream opened, and not for another service', async (_case, late, present) => {
    const services = { execHostPolicy: hostService().service, execHosts: listingRegistry('build') }
    const remote = await boot({ [present]: services[present] })
    const ctx = contexts.at(-1)!
    const lists = remote.watchHosts(AbortSignal.timeout(5_000))[Symbol.asyncIterator]()
    const listed = [{ handle: 'build', displayName: 'build host' }]
    await expect(lists.next()).resolves.toEqual({ done: false, value: [] })

    let next = lists.next()
    const unload = ctx.provide(late, services[late] as never)
    await expect(next).resolves.toEqual({ done: false, value: listed })

    // A service the list does not read wakes no stream.
    next = lists.next()
    let settled = false
    void next.then(() => { settled = true })
    ctx.provide('unrelated' as never, {} as never)
    await new Promise((resolve) => { setImmediate(resolve) })
    expect(settled).toBe(false)
    unload()
    await expect(next).resolves.toEqual({ done: false, value: [] })
    await lists.return?.()
  })

  it('lists no host while the Host runs no exec-host-policy service or no registry', async () => {
    const withoutPolicy = await boot({ execHosts: listingRegistry('build') })
    const first = withoutPolicy.watchHosts(AbortSignal.timeout(5_000))[Symbol.asyncIterator]()
    await expect(first.next()).resolves.toEqual({ done: false, value: [] })
    await first.return?.()

    const withoutRegistry = await boot({ execHostPolicy: hostService().service })
    const second = withoutRegistry.watchHosts(AbortSignal.timeout(5_000))[Symbol.asyncIterator]()
    await expect(second.next()).resolves.toEqual({ done: false, value: [] })
    await second.return?.()
  })

  it('ends every open stream when the plugin unloads', async () => {
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: listingRegistry('build') })
    const lists = remote.watchHosts(new AbortController().signal)[Symbol.asyncIterator]()
    await lists.next()
    // The Host's services unload with the plugin here, so a last list may precede the end.
    const ended = (async () => {
      for (;;) {
        const item = await lists.next()
        if (item.done === true) return item
      }
    })()
    await contexts.pop()!.fiber.dispose()
    await expect(ended).resolves.toEqual({ done: true, value: undefined })
  })
})

describe('createWorkspace', () => {
  /** The marker beside one workspace directory. */
  const markerFile = (path: string): string => `${dirname(path)}.json`
  const markerOf = async (path: string): Promise<unknown> => JSON.parse(await readFile(markerFile(path), 'utf8'))

  it('creates an empty local directory named after the remote directory, beside a marker that names the host and the directory', async () => {
    const { service, calls } = hostService()
    const { remote, root, store } = await bench({ execHostPolicy: service })
    // The directory the host reports is the one recorded, whatever spelling the browser sent.
    const { path } = await remote.createWorkspace('build', [root, 'alpha', '..', 'alpha'].join(sep), AbortSignal.timeout(10_000))

    // The workspace registry titles a workspace after this name, so a folder on a host reads like a local one.
    expect(basename(path)).toBe('alpha')
    expect(dirname(dirname(path))).toBe(store)
    expect(basename(dirname(path))).toMatch(/^[0-9a-f]{16}$/u)
    await expect(readdir(path)).resolves.toEqual([])
    await expect(markerOf(path)).resolves.toEqual({ host: 'build', cwd: join(root, 'alpha'), directory: 'alpha' })
    // The marker lies beside the workspace's own directory, which holds the placeholder alone.
    await expect(readdir(dirname(path))).resolves.toEqual(['alpha'])
    // Creating the directory records nothing on any Session.
    expect(calls).toEqual([])
  })

  it('accepts every title, also the name of a marker file', async () => {
    const { remote } = await bench({ displayName: 'remote.json' })
    const { path } = await remote.createWorkspace('build', parse(process.cwd()).root, AbortSignal.timeout(10_000))
    expect(basename(path)).toBe('remote.json')
    await expect(remote.createWorkspace('build', parse(process.cwd()).root, AbortSignal.timeout(10_000))).resolves.toEqual({ path })
    await expect(markerOf(path)).resolves.toMatchObject({ directory: 'remote.json' })
  })

  it('gives two concurrent requests for one folder the same directory, whatever names their hosts show', async () => {
    const first = await bench({ displayName: 'Build host' })
    const second = await bench({ displayName: 'Renamed host' })
    // The root directory has no name of its own, so each request would title it after its host.
    const folder = parse(process.cwd()).root
    const [one, other] = await Promise.all([
      first.remote.createWorkspace('build', folder, AbortSignal.timeout(10_000)),
      second.remote.createWorkspace('build', folder, AbortSignal.timeout(10_000)),
    ])
    expect(other).toEqual(one)
    // One of the two titles won, and no directory was created under the other.
    await expect(readdir(dirname(one.path))).resolves.toEqual([basename(one.path)])
  })

  it('adds a directory whose entries cannot be listed, since it checks the directory without listing it', async () => {
    const { root, store } = await bench()
    const registry = inProcessRegistry([execHostInfo('build', 'Build host')], { cwd: root, home: root })
    const unlistable: InProcessRegistry = {
      ...registry,
      define: (fn, options) => {
        const run = registry.define(fn, options)
        return async (handle, args, runOptions) => {
          // A directory that holds a locked entry, as a Windows volume root does, or more entries than one answer carries.
          if (typeof args === 'object' && args !== null && 'op' in args && args.op === 'list') {
            throw runFailure({ name: 'FsError', message: 'cannot list: resource busy or locked', code: 'FS_IO_ERROR' })
          }
          return await run(handle, args, runOptions)
        }
      },
    }
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: unlistable }, store)
    await expect(remote.listDirectories('build', join(root, 'alpha'), AbortSignal.timeout(10_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
    })
    const { path } = await remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))
    expect(basename(path)).toBe('alpha')
    await expect(markerOf(path)).resolves.toMatchObject({ cwd: join(root, 'alpha') })
  })

  it.skipIf(process.platform === 'win32')('returns the canonical spelling of a store that is reached through a symbolic link', async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-client-ui-exec-host-')))
    await mkdir(join(directory, 'real-store'))
    await symlink(join(directory, 'real-store'), join(directory, 'store'))
    const { remote, root } = await bench()
    const { path } = await remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))
    expect(dirname(dirname(path))).toBe(join(root, 'real-store'))
  })

  it('stops waiting for a concurrent request when it is cancelled, and creates nothing', async () => {
    const { remote, root } = await bench()
    const { path } = await remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))
    await rm(dirname(path), { recursive: true })
    // Another request of this process holds the folder's lock.
    await writeFile(`${markerFile(path)}.lock`, `${process.pid}\n`)
    const waiting = new AbortController()
    const request = remote.createWorkspace('build', join(root, 'alpha'), waiting.signal)
    setTimeout(() => { waiting.abort(new Error('cancelled while waiting')) }, 50)
    await expect(request).rejects.toThrow('cancelled while waiting')
    await expect(readdir(dirname(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('returns the same directory for the same host and directory, also after the host was renamed', async () => {
    const { remote, root } = await bench({ execHostPolicy: hostService().service })
    const first = await remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))
    await writeFile(join(first.path, 'kept.txt'), '')
    await expect(remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))).resolves.toEqual(first)
    // Another directory of the host is another workspace.
    const other = await remote.createWorkspace('build', join(root, 'beta'), AbortSignal.timeout(10_000))
    expect(dirname(other.path)).not.toBe(dirname(first.path))

    const renamed = await bench({ execHostPolicy: hostService().service, displayName: 'Renamed host' })
    await expect(renamed.remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))).resolves.toEqual(first)
    await expect(readdir(first.path)).resolves.toEqual(['kept.txt'])
    // A workspace directory that was deleted is created again under the same name.
    await rm(first.path, { recursive: true })
    await expect(renamed.remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))).resolves.toEqual(first)
    await expect(readdir(first.path)).resolves.toEqual([])
  })

  it('names the workspace of a host\'s root directory, which has no name, after the host', async () => {
    const { remote } = await bench({ execHostPolicy: hostService().service })
    const { path } = await remote.createWorkspace('build', parse(process.cwd()).root, AbortSignal.timeout(10_000))
    expect(basename(path)).toBe('Build host')
    await expect(markerOf(path)).resolves.toMatchObject({ cwd: parse(process.cwd()).root })
  })

  it.each([
    ['a display name with characters a file name cannot hold', 'CI: lab/1 <fast>?', 'CI_ lab_1 _fast__'],
    ['a display name longer than a file name', '界'.repeat(200), '界'.repeat(40)],
  ])('keeps the directory name valid on every file system for %s', async (_case, displayName, expected) => {
    const { remote } = await bench({ execHostPolicy: hostService().service, displayName })
    const { path } = await remote.createWorkspace('build', parse(process.cwd()).root, AbortSignal.timeout(10_000))
    expect(basename(path)).toBe(expected)
  })

  it.each([['host. ', 'host'], ['..', '_']])('drops the trailing dots and spaces of the name %j', async (displayName, expected) => {
    const { remote } = await bench({ execHostPolicy: hostService().service, displayName })
    const { path } = await remote.createWorkspace('build', parse(process.cwd()).root, AbortSignal.timeout(10_000))
    expect(basename(path)).toBe(expected)
  })

  it.each([
    ['text that is not JSON', 'not json'],
    ['a value that is not an object', 'null'],
    ['a field of the wrong type', JSON.stringify({ host: 'build', cwd: 7, directory: 'alpha' })],
    ['a directory name that leaves the workspace', JSON.stringify({ host: 'build', cwd: '/srv', directory: '../elsewhere' })],
    ['another directory of the host', JSON.stringify({ host: 'build', cwd: '/srv/other', directory: 'other' })],
  ])('writes the marker again over %s', async (_case, content) => {
    const { remote, root } = await bench({ execHostPolicy: hostService().service })
    const { path } = await remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))
    await writeFile(markerFile(path), content)
    await expect(remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))).resolves.toEqual({ path })
    await expect(markerOf(path)).resolves.toEqual({ host: 'build', cwd: join(root, 'alpha'), directory: 'alpha' })
  })

  it('leaves a readable marker of the same host and directory as it is, and keeps its placeholder', async () => {
    const { remote, root } = await bench({ execHostPolicy: hostService().service })
    const first = await remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))
    // The same record in another spelling, with a placeholder name of its own, as one written under an earlier title.
    const spelled = `${JSON.stringify({ directory: 'renamed', cwd: join(root, 'alpha'), host: 'build' }, null, 2)}\n`
    await writeFile(markerFile(first.path), spelled)
    const { path } = await remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))
    expect(path).toBe(join(dirname(first.path), 'renamed'))
    await expect(readFile(markerFile(path), 'utf8')).resolves.toBe(spelled)
  })

  it('checks the directory on the host before it creates anything', async () => {
    const { remote, root, store } = await bench({ execHostPolicy: hostService().service })
    await expect(remote.createWorkspace('build', join(root, 'gone'), AbortSignal.timeout(10_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory', details: { path: join(root, 'gone'), parent: root },
    })
    await expect(remote.createWorkspace('build', join(root, 'notes.txt'), AbortSignal.timeout(10_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory', details: { path: join(root, 'notes.txt'), parent: root },
    })
    await expect(readdir(store)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports an unreachable host with the reason the Client explains', async () => {
    const remote = await boot({
      execHostPolicy: hostService().service,
      execHosts: failingRegistry(new HarnessError('the connection closed', 'EXEC_HOST_UNREACHABLE')),
    })
    await expect(remote.createWorkspace('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable', details: { host: 'build', reason: 'unreachable' },
    })
  })

  it('refuses a host it does not list', async () => {
    const remote = await boot({ execHostPolicy: hostService().service, execHosts: listingRegistry('local', 'build') })
    for (const handle of ['ghost', 'local']) {
      await expect(remote.createWorkspace(handle, '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
        code: 'execHostOption/unknown-host', details: { handle },
      })
    }
  })

  it('refuses while the Host runs no exec-host-policy service or no execution-host registry', async () => {
    const withoutPolicy = await boot({ execHosts: listingRegistry('build') })
    await expect(withoutPolicy.createWorkspace('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable', message: 'this Host runs no exec-host-policy service', details: { host: 'build' },
    })
    const withoutRegistry = await boot({ execHostPolicy: hostService().service })
    await expect(withoutRegistry.createWorkspace('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable', message: 'this Host runs no execution-host registry', details: { host: 'build' },
    })
  })

  it('reports that the local directory could not be created', async () => {
    const { remote, root, store } = await bench({ execHostPolicy: hostService().service })
    // A file where the store belongs makes every directory below it impossible.
    await writeFile(store, '')
    await expect(remote.createWorkspace('build', join(root, 'alpha'), AbortSignal.timeout(10_000))).rejects.toMatchObject({
      code: 'execHostOption/workspace-failed', details: { host: 'build', cwd: join(root, 'alpha') },
    })
  })

  it('stops a cancelled request, also one cancelled while the Host read the host, creating nothing', async () => {
    const before = await bench({ execHostPolicy: hostService().service })
    const cancelled = new AbortController()
    cancelled.abort(new Error('cancelled'))
    await expect(before.remote.createWorkspace('build', before.root, cancelled.signal)).rejects.toThrow('cancelled')

    const during = new AbortController()
    const remote = await boot({
      execHostPolicy: hostService().service,
      execHosts: {
        limits: { maxMessageBytes: 1024 },
        list: () => [execHostInfo('build')],
        handle: (value: string) => value,
        define: () => async () => {
          during.abort(new Error('cancelled during the read'))
          return await Promise.reject(new Error('the read was abandoned'))
        },
      },
    })
    await expect(remote.createWorkspace('build', '/srv/app', during.signal)).rejects.toThrow('cancelled during the read')
    await expect(readdir(before.store)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('a new Session of a remote workspace', () => {
  let agents = 0

  /**
   * Boot the real exec-host-policy service and the Agent registry beside the Remote, over the `build` execution host
   * whose remote functions run in this process.
   * @param linked - whether the configured store is a symbolic link to the directory `real-store`.
   * @returns the context, the Remote, the Sessions' local directory, a directory below it on the host, and the
   *   exec-host-policy plugin.
   */
  async function real(linked = false): Promise<{
    ctx: Context
    remote: ExecHostOptionService
    local: string
    project: string
    policy: ReturnType<Context['plugin']>
  }> {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-workspace-')))
    await mkdir(join(directory, 'project'))
    if (linked) {
      await mkdir(join(directory, 'real-store'))
      await symlink(join(directory, 'real-store'), join(directory, 'store'))
    }
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MemorySessionDataService)
    ctx.provide('execHosts', inProcessRegistry([execHostInfo('build', 'Build host')]))
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(LocalFileSystem, { cwd: directory })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: directory })
    const policy = ctx.plugin(ExecHostPolicyPlugin, ExecHostPolicyPlugin.Config({}))
    await policy
    await ctx.plugin(ExecHostOptionService, { workspaces: join(directory, 'store') })
    const remote = ctx.get('execHostOption')
    if (remote === undefined) throw new Error('the execution-host service did not register')
    return { ctx, remote, local: directory, project: join(directory, 'project'), policy }
  }

  /**
   * Replace the exec-host-policy service with a double, once the workspace of `project` exists.
   * @param rejections - the errors the double's first selections reject with.
   * @returns the context, the workspace's local directory, its host entry, and the calls the double received.
   */
  async function doubled(rejections: readonly Error[] = []): Promise<{
    ctx: Context
    path: string
    host: AllowedHost
    calls: ServiceCall[]
  }> {
    const { ctx, remote, project, policy } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    await policy.dispose()
    const { service, calls } = hostService(rejections)
    ctx.provide('execHostPolicy', service)
    return { ctx, path, host: { kind: 'exec-host', id: 'build', cwd: project }, calls }
  }

  /**
   * Create a Session whose header names a directory, and announce its Agent as the Agent loop does.
   * @param meta - header fields of the Session; `cwd` is the directory it was created in.
   * @param source - why the Session's lifecycle began; `resume` for one loaded from its log.
   */
  async function start(ctx: Context, meta: SessionHeaderMeta, source: SessionStartSource = 'startup'): Promise<Session> {
    const id = brandString<SessionId>(`remote-workspace-${++agents}`)
    const seeded = meta.isSeeded === true ? { seed: [], inheritedEventCount: SessionLogOffset(0) } : {}
    const session = await createUnpublishedSession(ctx, { id, meta, ...seeded })
    await announce(ctx, session, source)
    return session
  }

  /**
   * Announce an Agent over one Session, as the Agent loop does when a Session's lifecycle begins.
   * @param session - the Session, whose earlier Agent has left the registry.
   * @param source - why this lifecycle began.
   * @param signal - cancellation of the Agent's creation, when the creator passes one.
   * @returns the call that takes the Agent out of the registry; a refused Agent has left it already.
   */
  async function announce(ctx: Context, session: Session, source: SessionStartSource, signal?: AbortSignal): Promise<() => Promise<void>> {
    // An Agent over the Session, which the registry has not announced yet.
    const agent = await scopedAgent(ctx, session)
    const leave = ctx.effect(() => ctx.agents.enter(agent))
    try {
      await ctx.agents.announce(agent, source, signal)
    } catch (error) {
      await leave()
      throw error
    }
    return async () => { await leave() }
  }

  /** The payloads one Session recorded under one event type. */
  function recorded(session: Session, type: string): unknown[] {
    return session.snapshotEvents().flatMap(event => event.type === type ? [event.data] : [])
  }

  it('may use the workspace\'s host alone and runs its tool calls in the workspace\'s directory there', async () => {
    const { ctx, remote, project } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    const session = await start(ctx, { cwd: path })

    const host = { kind: 'exec-host', id: 'build', cwd: project }
    expect(ctx.execHostPolicy.allowedHosts(session)).toEqual([host])
    expect(ctx.execHostPolicy.currentHost(session)).toEqual(host)
    expect(recorded(session, 'plugin:exec-host-policy/allowed-hosts')).toEqual([{ hosts: [host] }])
    // The Session's local directory stays the placeholder; only the host and its directory are selected.
    expect(recorded(session, 'workspace-root/change')).toEqual([{ cwd: path, host: { id: 'build', cwd: project } }])
  })

  it.each(['clear', 'compact'] as const)('places a Session whose lifecycle begins with the source %s, which loads no stored log', async (source) => {
    const { ctx, remote, project } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    const session = await start(ctx, { cwd: path }, source)
    expect(ctx.execHostPolicy.currentHost(session)).toEqual({ kind: 'exec-host', id: 'build', cwd: project })
  })

  it.skipIf(process.platform === 'win32')('places a Session of a workspace whose store is reached through a symbolic link', async () => {
    const { ctx, remote, local, project } = await real(true)
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    expect(path.startsWith(join(local, 'real-store') + sep)).toBe(true)
    const session = await start(ctx, { cwd: path })
    expect(ctx.execHostPolicy.currentHost(session)).toEqual({ kind: 'exec-host', id: 'build', cwd: project })
  })

  it('leaves a child Session and a fork to the hosts their logs hold', async () => {
    const { ctx, remote, project } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    const parent = await start(ctx, { cwd: path })
    const untouched = [
      await start(ctx, { cwd: path, parentSession: parent.id, origin: 'subagent' }),
      await start(ctx, { cwd: path, isSeeded: true }),
    ]
    for (const session of untouched) {
      expect(ctx.execHostPolicy.allowedHosts(session)).toEqual([{ kind: 'local' }])
      expect(recorded(session, 'plugin:exec-host-policy/allowed-hosts')).toEqual([])
      expect(recorded(session, 'workspace-root/change')).toEqual([])
    }
  })

  it('leaves a resumed Session whose log selects its host as it is, also after the workspace\'s marker was lost', async () => {
    const { ctx, remote, project } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('remote-workspace-placed'), meta: { cwd: path } })
    await (await announce(ctx, session, 'startup'))()
    const events = session.snapshotEvents().length
    await rm(`${dirname(path)}.json`)
    await announce(ctx, session, 'resume')
    expect(session.snapshotEvents()).toHaveLength(events)
    expect(ctx.execHostPolicy.currentHost(session)).toEqual({ kind: 'exec-host', id: 'build', cwd: project })
  })

  it('refuses to resume a placed Session while the Host runs no exec-host-policy service, which would run its calls on this machine', async () => {
    const { ctx, remote, project, policy } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('remote-workspace-unrouted'), meta: { cwd: path } })
    await (await announce(ctx, session, 'startup'))()
    await policy.dispose()
    await expect(announce(ctx, session, 'resume')).rejects.toMatchObject({
      name: 'ExecHostWorkspaceError', code: 'EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE',
    })
  })

  it('places a resumed Session whose earlier start failed before it selected a host, and refuses it while it still cannot be placed', async () => {
    const { ctx, remote, project } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    const marker = `${dirname(path)}.json`
    const kept = await readFile(marker, 'utf8')
    await rm(marker)
    const unknown = { name: 'ExecHostWorkspaceError', code: 'EXEC_HOST_WORKSPACE_UNKNOWN' }
    // The first start fails after the Session exists, as it does once another listener wrote to its log.
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('remote-workspace-unplaced'), meta: { cwd: path } })
    await expect(announce(ctx, session, 'startup')).rejects.toMatchObject(unknown)
    // Starting it again resumes the stored Session.
    await expect(announce(ctx, session, 'resume')).rejects.toMatchObject(unknown)
    expect(recorded(session, 'workspace-root/change')).toEqual([])

    await writeFile(marker, kept)
    await announce(ctx, session, 'resume')
    const host = { kind: 'exec-host', id: 'build', cwd: project }
    expect(ctx.execHostPolicy.allowedHosts(session)).toEqual([host])
    expect(ctx.execHostPolicy.currentHost(session)).toEqual(host)
  })

  it('leaves a Session of a local directory on the local machine', async () => {
    const { ctx, remote, local, project } = await real()
    // Before any remote workspace exists, and after one does.
    const early = await start(ctx, { cwd: local })
    await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    // The store itself is no workspace, and a directory whose path only starts like the store's is outside it.
    const store = await realpath(join(local, 'store'))
    const sessions = [
      early, await start(ctx, { cwd: local }), await start(ctx, { cwd: store }), await start(ctx, { cwd: `${store}-beside` }),
      await start(ctx, {}), await start(ctx, { cwd: local }, 'resume'),
    ]
    for (const session of sessions) {
      expect(ctx.execHostPolicy.allowedHosts(session)).toEqual([{ kind: 'local' }])
      expect(session.snapshotEvents()).toEqual([])
    }
  })

  it('refuses to start a Session in a directory of the remote workspace store that is not a remote workspace', async () => {
    const { ctx, remote, project } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    const unknown = { name: 'ExecHostWorkspaceError', code: 'EXEC_HOST_WORKSPACE_UNKNOWN' }
    const store = dirname(dirname(path))
    // A workspace's own directory, a directory beside or below the placeholder, and an id without a marker.
    for (const cwd of [dirname(path), join(dirname(path), 'other'), join(path, 'below'), join(store, '0000000000000000', 'x')]) {
      const starting = start(ctx, { cwd })
      await expect(starting).rejects.toMatchObject(unknown)
      await expect(starting).rejects.toThrow(JSON.stringify(cwd))
    }
    // A workspace whose marker was lost cannot say where its Sessions run.
    await rm(`${dirname(path)}.json`)
    await expect(start(ctx, { cwd: path })).rejects.toMatchObject(unknown)
  })

  it('refuses to start a Session of a remote workspace while the Host runs no exec-host-policy service', async () => {
    const { ctx, remote, project, policy } = await real()
    const { path } = await remote.createWorkspace('build', project, AbortSignal.timeout(10_000))
    await policy.dispose()
    const starting = start(ctx, { cwd: path })
    await expect(starting).rejects.toMatchObject({ name: 'ExecHostWorkspaceError', code: 'EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE' })
    await expect(starting).rejects.toThrow('"build"')
  })

  it('fails the start of a Session with the rejection of its host selection, after its list was recorded', async () => {
    const refusal = new Error('the selection was refused')
    const { ctx, path, host, calls } = await doubled([refusal])
    await expect(start(ctx, { cwd: path })).rejects.toBe(refusal)
    expect(calls).toEqual([['setAllowedHosts', [host]], ['setCurrentHost', host, undefined]])
    // The refusal is that call's alone: the next Session of the workspace is placed.
    await start(ctx, { cwd: path })
    expect(calls.slice(2)).toEqual([['setAllowedHosts', [host]], ['setCurrentHost', host, undefined]])
  })

  it('selects the host under the cancellation signal of the Agent\'s creation', async () => {
    const { ctx, path, calls } = await doubled()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('remote-workspace-cancellable'), meta: { cwd: path } })
    const creation = new AbortController()
    await announce(ctx, session, 'startup', creation.signal)
    const signals = calls.flatMap(call => call[0] === 'setCurrentHost' ? [call[2]] : [])
    expect(signals).toHaveLength(1)
    expect(signals[0]).toBe(creation.signal)
  })
})
