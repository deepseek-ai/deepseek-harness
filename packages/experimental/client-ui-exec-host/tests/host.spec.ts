/**
 * The `execHostOption` Remote: the hosts it lists, the directories it reads on a host, and the allowed hosts it
 * records through `ctx.toolExecHosts`. The last case runs the real tool-exec-host service over an execution host
 * whose remote functions execute in this process, so the committed `workspace-root/change` is the one a Session keeps.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, parse, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecHostHandle, ExecHostOpenProgressReporter } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-error'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolExecHostPlugin from '@deepseek-ai/dsh-tool-exec-host'
import type { AllowedHost } from '@deepseek-ai/dsh-tool-exec-host'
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
  readonly toolExecHosts?: object
  readonly execHosts?: object
  readonly workingDirectory?: object
}): Promise<ExecHostOptionService> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  if (services.toolExecHosts !== undefined) ctx.provide('toolExecHosts', services.toolExecHosts)
  if (services.execHosts !== undefined) ctx.provide('execHosts', services.execHosts)
  if (services.workingDirectory !== undefined) ctx.provide('workingDirectory', services.workingDirectory)
  await ctx.plugin(ExecHostOptionService)
  const remote = ctx.get('execHostOption')
  if (remote === undefined) throw new Error('the execution-host service did not register')
  return remote
}

/**
 * A tool-exec-host service double that records the list each call commits.
 * @param options - the failure each call raises.
 * @returns the service and the lists it recorded.
 */
function hostService(options: { readonly failure?: unknown } = {}): { service: object; lists: (readonly AllowedHost[])[] } {
  const lists: (readonly AllowedHost[])[] = []
  const service = {
    localAlias: 'local',
    setAllowedHosts: async (_session: Session, hosts: readonly AllowedHost[]) => {
      if (options.failure !== undefined) throw options.failure
      lists.push(hosts)
      return hosts
    },
  }
  return { service, lists }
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

/** Execution host metadata the in-process registry lists. */
function execHostInfo(handle: string, displayName = handle): { readonly handle: ExecHostHandle; readonly displayName: string } {
  return { handle: brandString<ExecHostHandle>(handle), displayName }
}

describe('state', () => {
  it('lists the registered execution hosts with no selection on the local machine', async () => {
    const { service } = hostService()
    // An execution host that carries the local host's name cannot be chosen, so it is not offered.
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('local', 'build', 'ci') })
    await expect(remote.state(await newSession(), AbortSignal.timeout(5_000))).resolves.toEqual({
      hosts: [
        { handle: 'build', displayName: 'build host' },
        { handle: 'ci', displayName: 'ci host' },
      ],
      selection: null,
    })
  })

  it('reports the selection the Session recorded', async () => {
    const { service } = hostService()
    const remote = await boot({
      toolExecHosts: service,
      workingDirectory: { host: () => ({ id: 'build', cwd: '/srv/app' }) },
    })
    // Without a registry there is nothing to offer, while the recorded selection stays visible.
    await expect(remote.state(await newSession(), AbortSignal.timeout(5_000))).resolves.toEqual({
      hosts: [], selection: { host: 'build', cwd: '/srv/app' },
    })
  })

  it('lists no hosts and no selection while the Host runs no tool-exec-host service', async () => {
    const remote = await boot({
      execHosts: listingRegistry('build'),
      workingDirectory: { host: () => ({ id: 'build', cwd: '/srv/app' }) },
    })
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
  /** Create the temporary directory the reads below walk. */
  async function bench(
    capabilities: { readonly cwd?: string; readonly home?: string | ((root: string) => string) } = {},
  ): Promise<{ remote: ExecHostOptionService; root: string }> {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-client-ui-exec-host-')))
    await mkdir(join(directory, 'alpha'))
    await mkdir(join(directory, 'beta'))
    await writeFile(join(directory, 'notes.txt'), 'readme\n')
    const home = typeof capabilities.home === 'function' ? capabilities.home(directory) : (capabilities.home ?? directory)
    const remote = await boot({
      execHosts: inProcessRegistry([execHostInfo('build', 'Build host')], {
        cwd: capabilities.cwd ?? directory,
        home,
      }),
    })
    return { remote, root: directory }
  }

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
    const { service } = hostService({ failure: new Error('connection failed', { cause }) })
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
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
  it('allows the one host and directory the Session\'s following tool calls run in', async () => {
    const { service, lists } = hostService()
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).resolves.toEqual({
      host: 'build', cwd: '/srv/app',
    })
    expect(lists).toEqual([[{ kind: 'exec-host', id: 'build', cwd: '/srv/app' }]])
  })

  it('refuses a host it does not list, writing nothing', async () => {
    const { service, lists } = hostService()
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('local', 'build') })
    await expect(remote.setSelection(await newSession(), 'local', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
      details: { handle: 'local' },
    })
    await expect(remote.setSelection(await newSession(), 'ghost', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unknown-host',
    })
    expect(lists).toEqual([])
  })

  it.each([
    ['HOST_SWITCH_AFTER_WORKTREE', 'sessionLocked'],
    ['TOOL_EXEC_HOST_SELECTION_INVALID', 'invalidSelection'],
    ['EXEC_HOST_ALIAS_CONFLICT', 'aliasConflict'],
  ] as const)('reports a %s refusal as %s', async (code, reason) => {
    const failure = new HarnessError('the Host refused the selection', code)
    const { service } = hostService({ failure })
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/refused',
      message: 'the Host refused the selection',
      details: { host: 'build', reason },
    })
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
  ] as const)('reports %s as unavailable for %s', async (code, reason) => {
    const failure = new HarnessError('the execution host is unavailable', code)
    const { service } = hostService({ failure })
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build', reason },
    })
  })

  it('reports an unavailable failure whose cause cycle names no known reason', async () => {
    const failure = new HarnessError('cyclic failure', 'UNKNOWN_FAILURE')
    failure.cause = failure
    const { service } = hostService({ failure })
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      details: { host: 'build' },
    })
  })

  it('reports an unrecognized Host failure as unavailable without a reason', async () => {
    const failure = new HarnessError('the host cannot check the directory', 'EXEC_HOST_RUN_FAILED')
    const { service } = hostService({ failure })
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'the host cannot check the directory',
      details: { host: 'build' },
    })
  })

  it('reports a failure that is not a harness error as unavailable', async () => {
    const { service } = hostService({ failure: 'nothing listens' })
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'nothing listens',
    })
  })

  it('refuses to record while the Host runs no tool-exec-host service', async () => {
    const remote = await boot({})
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/unavailable',
      message: 'this Host runs no tool-exec-host service',
    })
  })

  it('stops a cancelled selection', async () => {
    const { service } = hostService()
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', controller.signal)).rejects.toThrow('cancelled')
  })
})

describe('a cancelled selection', () => {
  it('reports the cancellation that arrived while the Host checked the host', async () => {
    const selection = new AbortController()
    const clearing = new AbortController()
    const service = {
      localAlias: 'local',
      setAllowedHosts: async (_session: Session, hosts: readonly AllowedHost[]) => {
        // The cancellation that arrives while the Host checks the host reaches the call that asked for it.
        ;(hosts[0]?.kind === 'local' ? clearing : selection).abort(new Error('cancelled'))
        throw new Error('the host closed')
      },
    }
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.setSelection(await newSession(), 'build', '/srv/app', selection.signal)).rejects.toThrow('cancelled')
    await expect(remote.clearSelection(await newSession(), clearing.signal)).rejects.toThrow('cancelled')
  })
})

describe('clearSelection', () => {
  it('allows the local machine alone, which returns the Session\'s tool calls to it', async () => {
    const { service, lists } = hostService()
    const remote = await boot({ toolExecHosts: service })
    await expect(remote.clearSelection(await newSession(), AbortSignal.timeout(5_000))).resolves.toBeUndefined()
    expect(lists).toEqual([[{ kind: 'local' }]])
  })

  it('reports a refusal with the reason the Host service gave', async () => {
    const failure = new HarnessError('This Session has used the worktree plugin', 'HOST_SWITCH_AFTER_WORKTREE')
    const { service } = hostService({ failure })
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    await expect(remote.clearSelection(await newSession(), AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'execHostOption/refused',
      details: { host: null, reason: 'sessionLocked' },
    })
  })

  it('stops a cancelled change', async () => {
    const { service } = hostService()
    const remote = await boot({ toolExecHosts: service, execHosts: listingRegistry('build') })
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(remote.clearSelection(await newSession(), controller.signal)).rejects.toThrow('cancelled')
  })
})

describe('a Session\'s recorded selection', () => {
  it('keeps the local directory and records the host and directory the tool-exec-host service validated', async () => {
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
    await ctx.plugin(ToolExecHostPlugin, ToolExecHostPlugin.Config({}))
    await ctx.plugin(ExecHostOptionService)
    const remote = ctx.get('execHostOption')
    if (remote === undefined) throw new Error('the execution-host service did not register')
    const session = await newSession()

    const committed = await remote.setSelection(session, 'build', join(directory, 'project'), AbortSignal.timeout(10_000))
    expect(committed).toEqual({ host: 'build', cwd: join(directory, 'project') })
    expect(ctx.workingDirectory.host(session)).toEqual({ id: 'build', cwd: join(directory, 'project') })
    // The chosen host is the only machine the Session may use.
    expect(ctx.toolExecHosts.allowedHosts(session)).toEqual([{ kind: 'exec-host', id: 'build', cwd: join(directory, 'project') }])
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)).toEqual([
      { cwd: directory, host: { id: 'build', cwd: join(directory, 'project') } },
    ])
    expect((await remote.state(session, AbortSignal.timeout(10_000))).selection).toEqual({ host: 'build', cwd: join(directory, 'project') })

    await remote.clearSelection(session, AbortSignal.timeout(10_000))
    expect(ctx.workingDirectory.host(session)).toBeUndefined()
    expect(ctx.toolExecHosts.allowedHosts(session)).toEqual([{ kind: 'local' }])
    expect(session.snapshotEvents().filter(event => event.type === 'workspace-root/change').map(event => event.data)).toEqual([
      { cwd: directory, host: { id: 'build', cwd: join(directory, 'project') } },
      { cwd: directory },
    ])
  })
})
