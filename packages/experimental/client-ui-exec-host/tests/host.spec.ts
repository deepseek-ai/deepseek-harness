/**
 * The `execHostOption` Remote: the hosts it lists, the directory it checks on a host, and the allowed hosts and
 * current host it records through `ctx.execHostPolicy`. The last cases run the real exec-host-policy service over an
 * execution host whose remote functions execute in this process, so the committed `workspace-root/change` is the one
 * a Session keeps.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, parse, join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecHostDefineOptions, ExecHostFunction, ExecHostHandle, ExecHostOpenProgressReporter, ExecHostValue } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-error'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord, type Session } from '@deepseek-ai/dsh-session-store'
// Type-only: the worktree plugin's records, which a Session that cannot change hosts holds.
import type {} from '@deepseek-ai/dsh-experimental-worktree'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ExecHostPolicyPlugin from '@deepseek-ai/dsh-exec-host-policy'
import type { AllowedHost } from '@deepseek-ai/dsh-exec-host-policy'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { ExecHostOptionService, type ExecHostOptionConnectProgress } from '../src/index.ts'
import { inProcessRegistry, runFailure } from './fixtures/in-process-registry.ts'

const contexts: Context[] = []
let directory: string | undefined
let sessions = 0

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})


async function newSession(): Promise<Session> {
  const context = contexts.at(-1)
  if (context === undefined) throw new Error('no Context is booted for this test')
  return await createUnpublishedSession(context, { id: brandString<SessionId>(`exec-host-${++sessions}`) })
}

/**
 * Boot a context with the services one case needs and load this package's plugin.
 * @param services - service doubles to provide, each standing in for one Host service.
 * @returns the registered Remote.
 */
async function boot(services: {
  readonly execHostPolicy?: object
  readonly execHosts?: object
}): Promise<ExecHostOptionService> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  if (services.execHostPolicy !== undefined) ctx.provide('execHostPolicy', services.execHostPolicy)
  if (services.execHosts !== undefined) ctx.provide('execHosts', services.execHosts)
  await ctx.plugin(ExecHostOptionService)
  const remote = ctx.get('execHostOption')
  if (remote === undefined) throw new Error('the execution-host service did not register')
  return remote
}

const LOCAL_HOST: AllowedHost = { kind: 'local' }

/** One call, as an exec-host-policy service double received it. */
type ServiceCall = readonly ['setAllowedHosts', readonly AllowedHost[]] | readonly ['setCurrentHost', AllowedHost]

/**
 * An exec-host-policy service double that records the calls that change a Session, in order.
 * @param options - the list the Session starts with, the local machine alone by default, the machine its calls run
 *   on, the local machine by default, and the failure `setCurrentHost` raises.
 * @returns the service and the calls it received.
 */
function hostService(
  options: { readonly allowed?: readonly AllowedHost[]; readonly current?: AllowedHost; readonly failure?: unknown } = {},
): { service: object; calls: ServiceCall[] } {
  const calls: ServiceCall[] = []
  let allowed = options.allowed ?? [LOCAL_HOST]
  let current = options.current ?? LOCAL_HOST
  const service = {
    localAlias: 'local',
    allowedHosts: () => allowed,
    currentHost: () => current,
    setAllowedHosts: (_session: Session, hosts: readonly AllowedHost[]) => {
      calls.push(['setAllowedHosts', hosts])
      allowed = hosts
    },
    setCurrentHost: (_session: Session, host: AllowedHost) => {
      if (options.failure !== undefined) throw options.failure
      calls.push(['setCurrentHost', host])
      current = host
    },
  }
  return { service, calls }
}

/** A registry double that only lists its execution hosts, as choosing one needs. */
function listingRegistry(...handles: readonly string[]): object {
  return { list: () => handles.map(handle => execHostInfo(handle, `${handle} host`)) }
}

/** A registry over this machine's files, whose directory listing fails as an unreadable directory's would. */
function unlistableRegistry(): object {
  const registry = inProcessRegistry([execHostInfo('build', 'Build host')])
  return {
    ...registry,
    define: (fn: ExecHostFunction<ExecHostValue>, options: ExecHostDefineOptions<unknown>) => {
      const run = registry.define(fn, options)
      return async (handle: ExecHostHandle, args: Parameters<typeof run>[1], env: Parameters<typeof run>[2]) => {
        if ((args as { op?: string }).op === 'list') throw runFailure({ name: 'FsError', message: 'cannot list', code: 'FS_PERMISSION_DENIED' })
        return await run(handle, args, env)
      }
    },
  }
}

/** A registry over this machine's files whose stat fails as an unreachable host's would, after the path resolves. */
function failingStatRegistry(): object {
  const registry = inProcessRegistry([execHostInfo('build', 'Build host')])
  return {
    ...registry,
    define: (fn: ExecHostFunction<ExecHostValue>, options: ExecHostDefineOptions<unknown>) => {
      const run = registry.define(fn, options)
      return async (handle: ExecHostHandle, args: Parameters<typeof run>[1], env: Parameters<typeof run>[2]) => {
        if ((args as { op?: string }).op === 'stat') throw new HarnessError('the host closed', 'EXEC_HOST_UNREACHABLE')
        return await run(handle, args, env)
      }
    },
  }
}

/** A registry over this machine's files that calls `after` once a metadata read succeeded, before its answer returns. */
function afterStatRegistry(after: () => void): object {
  const registry = inProcessRegistry([execHostInfo('build', 'Build host')])
  return {
    ...registry,
    define: (fn: ExecHostFunction<ExecHostValue>, options: ExecHostDefineOptions<unknown>) => {
      const run = registry.define(fn, options)
      return async (handle: ExecHostHandle, args: Parameters<typeof run>[1], env: Parameters<typeof run>[2]) => {
        const answer = await run(handle, args, env)
        if ((args as { op?: string }).op === 'stat') after()
        return answer
      }
    },
  }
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
 * directory that holds the directories `alpha` and `beta` and the file `notes.txt`.
 * @param options - the working directory and home the host reports, and the exec-host-policy service double to provide.
 * @returns the Remote and the temporary directory.
 */
async function bench(
  options: {
    readonly cwd?: string
    readonly home?: string | ((root: string) => string)
    readonly execHostPolicy?: object
    readonly execHosts?: object
  } = {},
): Promise<{ remote: ExecHostOptionService; root: string }> {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-client-ui-exec-host-')))
  await mkdir(join(directory, 'alpha'))
  await mkdir(join(directory, 'beta'))
  await writeFile(join(directory, 'notes.txt'), 'readme\n')
  const home = typeof options.home === 'function' ? options.home(directory) : (options.home ?? directory)
  const remote = await boot({
    ...options.execHostPolicy === undefined ? {} : { execHostPolicy: options.execHostPolicy },
    execHosts: options.execHosts ?? inProcessRegistry([execHostInfo('build', 'Build host')], { cwd: options.cwd ?? directory, home }),
  })
  return { remote, root: directory }
}

describe('state', () => {
  it('lists the registered execution hosts with no selection on the local machine', async () => {
    const { service } = hostService()
    // An execution host that carries the local host's name cannot be chosen, so it is not offered.
    const remote = await boot({ execHostPolicy: service, execHosts: listingRegistry('local', 'build', 'ci') })
    await expect(remote.state(await newSession(), AbortSignal.timeout(5_000))).resolves.toEqual({
      hosts: [
        { handle: 'build', displayName: 'build host' },
        { handle: 'ci', displayName: 'ci host' },
      ],
      selection: null,
    })
  })

  it('reports the current host the service answers', async () => {
    const { service } = hostService({ current: { kind: 'exec-host', id: 'build', cwd: '/srv/app' } })
    const remote = await boot({ execHostPolicy: service })
    // Without a registry there is nothing to offer, while the selection stays visible.
    await expect(remote.state(await newSession(), AbortSignal.timeout(5_000))).resolves.toEqual({
      hosts: [], selection: { host: 'build', cwd: '/srv/app' },
    })
  })

  it('lists no hosts and no selection while the Host runs no exec-host-policy service', async () => {
    // A selection the log still holds stays hidden: without the service every call runs on this machine.
    const remote = await boot({ execHosts: listingRegistry('build') })
    await expect(remote.state(await newSession(), AbortSignal.timeout(5_000))).resolves.toEqual({
      hosts: [], selection: null,
    })
  })

  it('stops a cancelled read', async () => {
    const remote = await boot({})
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(remote.state(await newSession(), controller.signal)).rejects.toThrow('cancelled')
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
    const remote = await boot({ execHosts: inProcessRegistry([execHostInfo('build', 'Build host')]) })
    await expect(collect(remote.connect('build', AbortSignal.timeout(5_000)))).resolves.toEqual([])
  })

  it('reports a missing registry, unknown host, and unavailable host with the option error codes', async () => {
    const withoutRegistry = await boot({})
    await expect(collect(withoutRegistry.connect('build', AbortSignal.timeout(5_000)))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build' },
    })
    const unknown = await boot({ execHosts: inProcessRegistry([execHostInfo('build')]) })
    await expect(collect(unknown.connect('other', AbortSignal.timeout(5_000)))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'other' },
    })
    const unavailable = await boot({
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
    const remote = await boot({ execHosts: inProcessRegistry([execHostInfo('build')]) })
    const preCancelled = new AbortController()
    preCancelled.abort(new Error('cancelled before'))
    await expect(collect(remote.connect('build', preCancelled.signal))).rejects.toThrow('cancelled before')

    const controller = new AbortController()
    const reason = new Error('cancelled while connecting')
    const checking = await boot({
      execHosts: registryWith(async () => {
        controller.abort(reason)
        throw new HarnessError('the daemon closed', 'EXEC_HOST_UNREACHABLE')
      }),
    })
    await expect(collect(checking.connect('build', controller.signal))).rejects.toBe(reason)
  })
})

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
    const remote = await boot({ execHosts: missingRegistry() })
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
    const remote = await boot({ execHosts: missingRegistry() })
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

  it('reports an unknown host', async () => {
    const { remote, root } = await bench()
    await expect(remote.listDirectories('ghost', root, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'ghost' },
    })
  })

  it('reports an unreachable host as unavailable', async () => {
    const connectFailed = await boot({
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
    const remote = await boot({ execHosts: failingRegistry(new Error('connection failed', { cause })) })
    await expect(remote.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'connection failed',
      details: { host: 'build', reason: 'nodeNotFound' },
    })
  })

  it('reports a failure that is not a harness error as unavailable', async () => {
    const remote = await boot({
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

  it('refuses to read while the Host runs no execution-host registry', async () => {
    const remote = await boot({})
    await expect(remote.listDirectories('build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'this Host runs no execution-host registry',
    })
  })

  it('stops a cancelled read', async () => {
    const { remote, root } = await bench()
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(remote.listDirectories('build', root, controller.signal)).rejects.toThrow('cancelled')
  })
})

describe('setSelection', () => {
  it('allows the one host and directory the Session\'s following tool calls run in, then selects it', async () => {
    const { service, calls } = hostService()
    const { remote, root } = await bench({ execHostPolicy: service })
    const chosen: AllowedHost = { kind: 'exec-host', id: 'build', cwd: join(root, 'alpha') }
    // The requested spelling is not canonical; the Session records the directory the host reports.
    const spelled = [root, 'beta', '..', 'alpha'].join(sep)
    await expect(remote.setSelection(await newSession(), 'build', spelled, AbortSignal.timeout(5_000))).resolves.toEqual({
      host: 'build', cwd: join(root, 'alpha'),
    })
    expect(calls).toEqual([['setAllowedHosts', [chosen]], ['setCurrentHost', chosen]])
  })

  it('reads the directory on the host before it records anything', async () => {
    const { service, calls } = hostService()
    const { remote, root } = await bench({ execHostPolicy: service })
    const missing = join(root, 'gone')
    await expect(remote.setSelection(await newSession(), 'build', missing, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory',
      details: { path: missing, parent: root },
    })
    await expect(remote.setSelection(await newSession(), 'build', join(root, 'notes.txt'), AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/not-a-directory',
      details: { parent: root },
    })
    expect(calls).toEqual([])
  })

  it('refuses a host it does not list, writing nothing', async () => {
    const { service, calls } = hostService()
    const remote = await boot({ execHostPolicy: service, execHosts: listingRegistry('local', 'build') })
    await expect(remote.setSelection(await newSession(), 'local', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'local' },
    })
    await expect(remote.setSelection(await newSession(), 'ghost', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
    })
    expect(calls).toEqual([])
  })

  it('reports the refusal for a Session that used the worktree plugin, and records the allowed hosts again as they were', async () => {
    const reason = 'sessionLocked'
    const failure = new HarnessError('the Host refused the selection', 'HOST_SWITCH_AFTER_WORKTREE')
    const { service, calls } = hostService({ failure })
    const { remote, root } = await bench({ execHostPolicy: service })
    await expect(remote.setSelection(await newSession(), 'build', root, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/refused',
      message: 'the Host refused the selection',
      details: { host: 'build', reason },
    })
    expect(calls).toEqual([
      ['setAllowedHosts', [{ kind: 'exec-host', id: 'build', cwd: root }]],
      ['setAllowedHosts', [LOCAL_HOST]],
    ])
  })

  it.each([
    ['EXEC_HOST_UNREACHABLE', 'unreachable'],
    ['EXEC_HOST_SSH_NODE_NOT_FOUND', 'nodeNotFound'],
    ['EXEC_HOST_SSH_NODE_UNSUPPORTED', 'nodeUnsupported'],
    ['EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', 'nodeBootstrapFailed'],
    ['EXEC_HOST_SSH_DEPENDENCY_MISSING', 'sshDependencyMissing'],
    ['EXEC_HOST_SSH_HOST_KEY_UNTRUSTED', 'sshHostKeyUntrusted'],
    ['EXEC_HOST_SSH_DAEMON_INCOMPATIBLE', 'daemonIncompatible'],
    ['EXEC_HOST_DAEMON_UPGRADE_REQUIRED', 'daemonIncompatible'],
    ['EXEC_HOST_PROTOCOL_UNSUPPORTED', 'daemonIncompatible'],
    ['EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'bootstrapFailed'],
  ] as const)('reports %s from the host as unavailable for %s, writing nothing', async (code, reason) => {
    const { service, calls } = hostService()
    const failure = new HarnessError('the execution host is unavailable', code)
    const remote = await boot({ execHostPolicy: service, execHosts: failingRegistry(failure) })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build', reason },
    })
    expect(calls).toEqual([])
  })

  it('reports an unavailable failure whose cause cycle names no known reason', async () => {
    const failure = new HarnessError('cyclic failure', 'UNKNOWN_FAILURE')
    failure.cause = failure
    const { service } = hostService()
    const remote = await boot({ execHostPolicy: service, execHosts: failingRegistry(failure) })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build' },
    })
  })

  it('reports an unrecognized host failure as unavailable without a reason', async () => {
    const failure = new HarnessError('the host cannot read the directory', 'EXEC_HOST_RUN_FAILED')
    const { service } = hostService()
    const remote = await boot({ execHostPolicy: service, execHosts: failingRegistry(failure) })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'cannot resolve "/srv/app": the host cannot read the directory',
      details: { host: 'build' },
    })
  })

  it('reports a service failure that is not a harness error as unavailable', async () => {
    const { service } = hostService({ failure: 'nothing listens' })
    const { remote, root } = await bench({ execHostPolicy: service })
    await expect(remote.setSelection(await newSession(), 'build', root, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'nothing listens',
    })
  })

  it('refuses to record while the Host runs no exec-host-policy service', async () => {
    const remote = await boot({})
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'this Host runs no exec-host-policy service',
    })
  })

  it('refuses to record while the Host runs no execution-host registry', async () => {
    const { service, calls } = hostService()
    const remote = await boot({ execHostPolicy: service })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'this Host runs no execution-host registry',
      details: { host: 'build' },
    })
    expect(calls).toEqual([])
  })

  it('stops a cancelled selection', async () => {
    const { service } = hostService()
    const remote = await boot({ execHostPolicy: service, execHosts: listingRegistry('build') })
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', controller.signal)).rejects.toThrow('cancelled')
  })

  it('reports the cancellation that arrived while the Host checked the directory, writing nothing', async () => {
    const controller = new AbortController()
    const { service, calls } = hostService()
    const remote = await boot({
      execHostPolicy: service,
      execHosts: {
        limits: { maxMessageBytes: 1024 },
        list: () => [execHostInfo('build')],
        handle: (value: string) => value,
        capabilities: async () => await Promise.resolve({
          platform: process.platform, cwd: '/remote/cwd', home: '/remote/home', sandbox: { runners: [], enforcement: 'none' },
        }),
        define: () => async () => {
          controller.abort(new Error('cancelled'))
          throw new Error('the host closed')
        },
      },
    })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', controller.signal)).rejects.toThrow('cancelled')
    expect(calls).toEqual([])
  })

  it('reports the cancellation that arrived while the directory check succeeded, writing nothing', async () => {
    const controller = new AbortController()
    const { service, calls } = hostService()
    const { remote, root } = await bench({
      execHostPolicy: service, execHosts: afterStatRegistry(() => { controller.abort(new Error('cancelled')) }),
    })
    await expect(remote.setSelection(await newSession(), 'build', root, controller.signal)).rejects.toThrow('cancelled')
    expect(calls).toEqual([])
  })

  it('records nothing through an exec-host-policy service that unloaded while the Host checked the directory', async () => {
    const { service, calls } = hostService()
    let unload = (): void => {}
    const { remote, root } = await bench({ execHosts: afterStatRegistry(() => { unload() }) })
    unload = contexts.at(-1)!.provide('execHostPolicy', service)
    await expect(remote.setSelection(await newSession(), 'build', root, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'this Host runs no exec-host-policy service',
      details: { host: 'build' },
    })
    expect(calls).toEqual([])
  })

  it('accepts a directory whose entries cannot be listed, which a selection never reads', async () => {
    const { service, calls } = hostService()
    const { remote, root } = await bench({ execHostPolicy: service, execHosts: unlistableRegistry() })
    const chosen = { kind: 'exec-host', id: 'build', cwd: root } as const
    await expect(remote.setSelection(await newSession(), 'build', root, AbortSignal.timeout(5_000))).resolves.toEqual({
      host: 'build', cwd: root,
    })
    expect(calls).toEqual([['setAllowedHosts', [chosen]], ['setCurrentHost', chosen]])
  })

  it('reports an unavailable host when only the metadata read fails', async () => {
    const { service, calls } = hostService()
    // The path resolves, and reading its metadata fails as a broken host would after the resolve succeeded.
    const remote = await boot({ execHostPolicy: service, execHosts: failingStatRegistry() })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build' },
    })
    expect(calls).toEqual([])
  })
})

describe('clearSelection', () => {
  it('allows the local machine alone, then returns the Session\'s tool calls to it', async () => {
    const { service, calls } = hostService()
    const remote = await boot({ execHostPolicy: service })
    await expect(remote.clearSelection(await newSession(), AbortSignal.timeout(5_000))).resolves.toBeUndefined()
    expect(calls).toEqual([['setAllowedHosts', [LOCAL_HOST]], ['setCurrentHost', LOCAL_HOST]])
  })

  it('reports a refusal with the reason the Host service gave, and records the allowed hosts again as they were', async () => {
    const failure = new HarnessError('This Session has used the worktree plugin', 'HOST_SWITCH_AFTER_WORKTREE')
    const build: AllowedHost = { kind: 'exec-host', id: 'build', cwd: '/srv/app' }
    const { service, calls } = hostService({ allowed: [build], failure })
    const remote = await boot({ execHostPolicy: service, execHosts: listingRegistry('build') })
    await expect(remote.clearSelection(await newSession(), AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/refused',
      details: { host: null, reason: 'sessionLocked' },
    })
    expect(calls).toEqual([['setAllowedHosts', [LOCAL_HOST]], ['setAllowedHosts', [build]]])
  })

  it('stops a cancelled change', async () => {
    const { service } = hostService()
    const remote = await boot({ execHostPolicy: service, execHosts: listingRegistry('build') })
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(remote.clearSelection(await newSession(), controller.signal)).rejects.toThrow('cancelled')
  })
})

describe('a Session\'s recorded selection', () => {
  /**
   * Boot the real exec-host-policy service beside the Remote, over the `build` execution host whose remote functions
   * run in this process.
   * @returns the context, the Remote, the Sessions' local directory, and a directory below it to select.
   */
  async function real(): Promise<{ ctx: Context; remote: ExecHostOptionService; local: string; project: string }> {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-exec-host-selection-')))
    await mkdir(join(directory, 'project'))
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MemorySessionDataService)
    ctx.provide('execHosts', inProcessRegistry([execHostInfo('build', 'Build host')]))
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(LocalFileSystem, { cwd: directory })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: directory })
    await ctx.plugin(ExecHostPolicyPlugin, ExecHostPolicyPlugin.Config({}))
    await ctx.plugin(ExecHostOptionService)
    const remote = ctx.get('execHostOption')
    if (remote === undefined) throw new Error('the execution-host service did not register')
    return { ctx, remote, local: directory, project: join(directory, 'project') }
  }

  it('keeps the local directory and records the host and the directory the host reported', async () => {
    const { ctx, remote, local, project } = await real()
    const session = await newSession()

    const committed = await remote.setSelection(session, 'build', [local, 'project', '..', 'project'].join(sep), AbortSignal.timeout(10_000))
    expect(committed).toEqual({ host: 'build', cwd: project })
    expect(ctx.workingDirectory.host(session)).toEqual({ id: 'build', cwd: project })
    // The chosen host is the only machine the Session may use.
    expect(ctx.execHostPolicy.allowedHosts(session)).toEqual([{ kind: 'exec-host', id: 'build', cwd: project }])
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)).toEqual([
      { cwd: local, host: { id: 'build', cwd: project } },
    ])
    expect((await remote.state(session, AbortSignal.timeout(10_000))).selection).toEqual({ host: 'build', cwd: project })

    await remote.clearSelection(session, AbortSignal.timeout(10_000))
    expect(ctx.workingDirectory.host(session)).toBeUndefined()
    expect(ctx.execHostPolicy.allowedHosts(session)).toEqual([{ kind: 'local' }])
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)).toEqual([
      { cwd: local, host: { id: 'build', cwd: project } },
      { cwd: local },
    ])
  })

  it('leaves the allowed hosts and the selection of a Session that used the worktree plugin as they were', async () => {
    const { ctx, remote, project } = await real()
    const worktree = { path: '/checkouts/a', branch: 'a', baseCommit: 'b', repositoryRoot: '/local/project' }
    const refused = (host: string | null) => ({ code: 'execHostOption/refused', details: { host, reason: 'sessionLocked' } })

    const local = await newSession()
    appendPluginRecord(local, 'plugin:worktree/created', worktree)
    await expect(remote.setSelection(local, 'build', project, AbortSignal.timeout(10_000))).rejects.toMatchObject(refused('build'))
    expect(ctx.execHostPolicy.allowedHosts(local)).toEqual([{ kind: 'local' }])
    expect(ctx.workingDirectory.host(local)).toBeUndefined()

    const selected = await newSession()
    await remote.setSelection(selected, 'build', project, AbortSignal.timeout(10_000))
    appendPluginRecord(selected, 'plugin:worktree/created', worktree)
    await expect(remote.clearSelection(selected, AbortSignal.timeout(10_000))).rejects.toMatchObject(refused(null))
    expect(ctx.execHostPolicy.allowedHosts(selected)).toEqual([{ kind: 'exec-host', id: 'build', cwd: project }])
    expect(ctx.workingDirectory.host(selected)).toEqual({ id: 'build', cwd: project })
    // The selection the Session already has is not a move, so it is not refused.
    await expect(remote.setSelection(selected, 'build', project, AbortSignal.timeout(10_000))).resolves.toEqual({ host: 'build', cwd: project })
  })
})
