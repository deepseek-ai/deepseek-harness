/**
 * Single-Session dual-host (`local` + `dev-01`) and multi-directory (`orders` + `web`)
 * integration suite exercised through the real exec-host daemon and real Typert Gateway,
 * configured strictly via the single `workspaceFileScope` lookup.
 */
import { watch as nativeWatch } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import { ConnectionAuthentication, HostConnectionService, Peer } from '@deepseek-ai/dsh-client-connection'
import { createWebConnectionRpc } from '@deepseek-ai/dsh-client-connection/src/client/rpc.ts'
import ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionStore from '@deepseek-ai/dsh-session-store'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { remoteErrorOf, type Principal, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { resolveRgPath } from '@deepseek-ai/dsh-util-ripgrep'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { ChangeFeed } from '../src/client/change-feed.ts'
import { createFileResourceProvider } from '../src/client/provider.ts'
import type { SupervisedStream, SupervisedStreamOptions, WorkspaceFilesRemote } from '../src/client/remote.ts'
import WorkspaceFiles, {
  type WorkspaceDirectoryListing,
  type WorkspaceFileScope,
  type WorkspaceFileStat,
  type WorkspaceFileWatchFrame,
  type WorkspaceLocation,
} from '../src/index.ts'
import { inProcessTransport } from './harness.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller for Gateway resource-access verification. */
    'dual-host-guest': { readonly kind: 'dual-host-guest'; readonly id: string }
  }
}

const GUEST_PRINCIPAL: Principal = { kind: 'dual-host-guest', id: 'outsider' }

describe('single Session with dual host (local + dev-01) and multi-dir roots through real Gateway and daemon', () => {
  let root: string
  let localRoot: string
  let localSecondRoot: string
  let localHandleRoot: string
  let ordersRoot: string
  let webRoot: string
  let forbiddenRoot: string
  let ctx: Context
  let connection: HostConnectionService
  let rpc: ReturnType<typeof createWebConnectionRpc>
  let guestRpc: ReturnType<typeof createWebConnectionRpc>
  let unregisterDev01: (() => void) | undefined
  let lookupCalls: number
  const sessionId = brandString<SessionId>('dual-host-session')
  const guestGrantedSessionId = brandString<SessionId>('guest-granted-session')

  beforeEach(async () => {
    lookupCalls = 0
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-dual-host-proof-')))
    localRoot = join(root, 'local')
    localSecondRoot = join(root, 'local-second')
    localHandleRoot = join(root, 'exec-local')
    ordersRoot = join(root, 'srv-orders')
    webRoot = join(root, 'srv-web')
    forbiddenRoot = join(root, 'srv-forbidden')
    await Promise.all([
      mkdir(localRoot, { recursive: true }),
      mkdir(localSecondRoot, { recursive: true }),
      mkdir(localHandleRoot, { recursive: true }),
      mkdir(join(ordersRoot, 'api'), { recursive: true }),
      mkdir(join(webRoot, 'ui'), { recursive: true }),
      mkdir(forbiddenRoot, { recursive: true }),
    ])

    await writeFile(join(localRoot, 'README.md'), 'LOCAL README CONTENT\n', 'utf8')
    await writeFile(join(localSecondRoot, 'README.md'), 'LOCAL SECOND ROOT README\n', 'utf8')
    await writeFile(join(localHandleRoot, 'README.md'), 'EXEC-HOST LOCAL HANDLE CONTENT\n', 'utf8')
    await writeFile(join(ordersRoot, 'README.md'), 'REMOTE ORDERS README\n', 'utf8')
    await writeFile(join(ordersRoot, 'api', 'order.ts'), 'export const order = 1\n', 'utf8')
    await writeFile(join(webRoot, 'README.md'), 'REMOTE WEB README\n', 'utf8')
    await writeFile(join(webRoot, 'ui', 'button.tsx'), 'export const Button = () => null\n', 'utf8')
    await writeFile(join(forbiddenRoot, 'secret.txt'), 'TOP SECRET\n', 'utf8')

    ctx = new Context()
    await ctx.use(LocalFileSystem, { cwd: localRoot })
    ctx.provide('sandboxPolicy', {
      workspaceRoot: localRoot,
      resolve: () => ({ mode: 'workspace-write', workspaceRoot: localRoot }),
    } as never)
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(TypertRegistry)
    await ctx.use(RemoteAccessService)
    await ctx.use(TypertGateway)
    await ctx.use((scope) => {
      new ConnectionAuthentication(scope)
      new HostConnectionService(scope, [])
    })
    const rgPath = await resolveRgPath().catch(() => undefined)
    await ctx.use(ExecHostRegistry, {
      maxFrameBytes: 64 * 1024,
      maxMessageBytes: 1024 * 1024,
      maxPending: 8,
      cancelGraceMs: 2000,
      killGraceMs: 500,
      connectTimeoutMs: 10_000,
    })
    ctx.effect(() => {
      const dispose = ctx.execHosts.register(
        { handle: ctx.execHosts.handle('dev-01'), displayName: 'dev-01' },
        inProcessTransport(rgPath),
      )
      unregisterDev01 = dispose
      return dispose
    })
    ctx.effect(() => ctx.execHosts.register(
      { handle: ctx.execHosts.handle('local'), displayName: 'exec-local' },
      inProcessTransport(rgPath),
    ))
    await ctx.use(WorkspaceFiles, {
      maxBytes: 1024 * 1024,
      maxFileBytes: 1024 * 1024,
      maxLines: 5000,
      maxEntries: 2000,
      search: { maxResults: 512, maxEntries: 100_000, graceMs: 3000, timeoutMs: 30_000, stderrMaxBytes: 65_536 },
    })
    await createLiveSession(ctx, { id: sessionId, meta: { cwd: localRoot, origin: 'subagent' } })
    await createLiveSession(ctx, { id: guestGrantedSessionId, meta: { cwd: localRoot, origin: 'subagent' } })

    // Grant the guest peer access ONLY to `guestGrantedSessionId`, never to `sessionId`.
    ctx.remoteAccess.registerPolicy('dual-host-guest', {
      bindings: () => [{
        role: {
          name: 'test:session-files',
          resource: 'session',
          actions: ['workspaceFiles/read', 'workspaceFiles/list', 'workspaceFiles/changes'],
        },
        resource: { kind: 'session', id: guestGrantedSessionId },
      }],
    })

    ctx.typert.lookups.configure('workspaceFileScope', async (id: SessionId) => {
      lookupCalls += 1
      if (id !== sessionId && id !== guestGrantedSessionId) return undefined
      return {
        sessionId: id,
        roots: [
          { host: { kind: 'local' }, rootDir: localRoot },
          { host: { kind: 'local' }, rootDir: localSecondRoot },
          { host: { kind: 'exec-host', id: 'dev-01' }, rootDir: ordersRoot },
          { host: { kind: 'exec-host', id: 'dev-01' }, rootDir: webRoot },
          { host: { kind: 'exec-host', id: 'local' }, rootDir: localHandleRoot },
        ],
      }
    })

    connection = ctx.get('connection') as HostConnectionService
    const handler = connection.createSharedFetchHandler('/api')
    rpc = createWebConnectionRpc(async (path, init) =>
      handler.fetch(new Request(new URL(path, 'http://host'), init), connection.browserPeer))
    const guestPeer = new Peer(ctx, { principal: GUEST_PRINCIPAL })
    guestRpc = createWebConnectionRpc(async (path, init) =>
      handler.fetch(new Request(new URL(path, 'http://host'), init), guestPeer))
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })

  /** Build a `WorkspaceFilesRemote` backed by the real Gateway for `ChangeFeed` and `createFileResourceProvider`. */
  function gatewayWorkspaceFilesRemote(): WorkspaceFilesRemote {
    return {
      $stream<Item>(options: SupervisedStreamOptions<Item>): SupervisedStream<Item> {
        const control = new AbortController()
        let active: AsyncIterator<Item> | undefined
        return {
          [Symbol.asyncIterator]() {
            const source = options.open(control.signal)
            const iterator = source[Symbol.asyncIterator]()
            active = iterator
            return {
              async next() {
                const step = await iterator.next()
                if (step.done) return { done: true as const, value: undefined }
                return { done: false as const, value: { value: step.value, accept: () => {} } }
              },
              async return() {
                control.abort()
                await iterator.return?.()
                return { done: true as const, value: undefined }
              },
            }
          },
          async dispose() {
            control.abort()
            await active?.return?.()
          },
        }
      },
      workspaceFiles: {
        stat: (id: SessionId, location: WorkspaceLocation, signal?: AbortSignal) => rpc.call('/api', 'workspaceFiles/stat', {
          args: { workspaceFileScopeId: id, location },
        }, signal) as Promise<RemoteResult<WorkspaceFileStat>>,
        changes: (id: SessionId, location: WorkspaceLocation, signal?: AbortSignal) => {
          const open = ctx.typertGateway.stream({
            namespace: 'workspaceFiles',
            method: 'changes',
            args: { workspaceFileScopeId: id, location },
            ...(signal === undefined ? {} : { signal }),
            peer: connection.browserPeer,
          })
          return {
            send: () => {},
            end: () => {},
            dispose: () => {},
            async *[Symbol.asyncIterator](): AsyncIterator<WorkspaceFileWatchFrame> {
              const stream = await open
              for await (const frame of stream) yield frame as WorkspaceFileWatchFrame
            },
          }
        },
      },
    }
  }

  it('bounds remote reads and lists nested remote directories for direct Host calls', async () => {
    const files = ctx.workspaceFiles
    const signal = new AbortController().signal
    const scope: WorkspaceFileScope = {
      sessionId,
      roots: [{ host: { kind: 'exec-host', id: 'dev-01' }, rootDir: ordersRoot }],
    }
    const path = join(ordersRoot, 'large.txt')
    await writeFile(path, 'a'.repeat(65535) + '雪\nnext\n' + 'b'.repeat(1024 * 1024 + 1))
    await expect(files.read(scope, { hostId: 'dev-01', path }, { limit: 1 }, signal))
      .resolves.toMatchObject({ text: 'a'.repeat(65535) + '雪', eof: false })
    await expect(files.read(scope, { hostId: 'dev-01', path }, { offset: 2, limit: 1 }, signal))
      .resolves.toMatchObject({ text: 'next', eof: false })
    await expect(files.read(scope, { hostId: 'dev-01', path }, { offset: 3 }, signal))
      .rejects.toMatchObject({ code: 'workspace-file/too-large' })
    await expect(files.readBytes(scope, { hostId: 'dev-01', path }, { range: { length: 1024 * 1024, offset: 0 } }, signal))
      .rejects.toMatchObject({ code: 'workspace-file/too-large', details: { limit: 1024 * 1024 - 4096 } })
    await mkdir(join(ordersRoot, 'nested'))
    await expect(files.list(scope, { hostId: 'dev-01', path: join(ordersRoot, 'nested') }, signal))
      .resolves.toMatchObject({ path: 'nested' })
  })

  it('writes on the addressed host only, and refuses stale versions and unauthorized hosts', async () => {
    const scope: WorkspaceFileScope = { sessionId, roots: [
      { host: { kind: 'local' }, rootDir: localRoot },
      { host: { kind: 'exec-host', id: 'dev-01' }, rootDir: ordersRoot },
    ] }
    const file = { hostId: 'dev-01', path: join(ordersRoot, 'write.txt') }
    const files = ctx.workspaceFiles
    const signal = new AbortController().signal
    const localWrite = vi.spyOn(ctx.fs, 'writeBytes')
    try {
      await writeFile(file.path, 'previous')
      const { version: baseVersion } = await files.stat(scope, file, signal)
      const data = Uint8Array.from([0, 0xff, 0x80, 0x0a])
      const encoded = Buffer.from(data).toString('base64')
      const written = await files.writeBytes(scope, file, encoded, { kind: 'replace', baseVersion }, signal)
      await expect(files.readBytes(scope, file, {}, signal)).resolves.toMatchObject({ data, version: written.version })
      await expect(files.writeBytes(scope, file, '', { kind: 'replace', baseVersion }, signal))
        .rejects.toMatchObject({ code: 'workspace-file/conflict' })
      await expect(files.writeBytes(scope, { ...file, hostId: 'unknown' }, '', { kind: 'create' }, signal))
        .rejects.toMatchObject({ code: 'workspace-file/host-not-authorized' })
      expect(localWrite).not.toHaveBeenCalled()
    } finally {
      localWrite.mockRestore()
    }
  })

  it('serves parallel read/stat on local and dev-01 under one sessionId and refuses relative paths, unauthorized hosts, and guests', async () => {
    const localReadme = join(localRoot, 'README.md')
    const remoteOrdersReadme = join(ordersRoot, 'README.md')
    const remoteWebReadme = join(webRoot, 'README.md')

    const [localPage, ordersPage, webPage, localStat, ordersStat] = await Promise.all([
      rpc.call('/api', 'workspaceFiles/read', {
        args: { workspaceFileScopeId: sessionId, location: { path: localReadme }, range: {} },
      }),
      rpc.call('/api', 'workspaceFiles/read', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: remoteOrdersReadme }, range: {} },
      }),
      rpc.call('/api', 'workspaceFiles/read', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: remoteWebReadme }, range: {} },
      }),
      rpc.call('/api', 'workspaceFiles/stat', {
        args: { workspaceFileScopeId: sessionId, location: { path: localReadme } },
      }),
      rpc.call('/api', 'workspaceFiles/stat', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: remoteOrdersReadme } },
      }),
    ])

    expect(localPage).toMatchObject({ ok: true, value: { text: 'LOCAL README CONTENT', absolutePath: localReadme } })
    expect(ordersPage).toMatchObject({ ok: true, value: { text: 'REMOTE ORDERS README', absolutePath: remoteOrdersReadme } })
    expect(webPage).toMatchObject({ ok: true, value: { text: 'REMOTE WEB README', absolutePath: remoteWebReadme } })
    expect(localStat).toMatchObject({ ok: true, value: { absolutePath: localReadme } })
    expect(ordersStat).toMatchObject({ ok: true, value: { absolutePath: remoteOrdersReadme } })

    // Relative paths are rejected with gateway/bad-request on single-file RPCs.
    expect(await rpc.call('/api', 'workspaceFiles/read', {
      args: { workspaceFileScopeId: sessionId, location: { path: 'README.md' }, range: {} },
    })).toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })

    // Unauthorized hostId fails closed.
    expect(await rpc.call('/api', 'workspaceFiles/stat', {
      args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-99', path: remoteOrdersReadme } },
    })).toMatchObject({ ok: false, error: { code: 'workspace-file/host-not-authorized' } })

    // Guest granted ONLY on guestGrantedSessionId succeeds there, but is denied on sessionId BEFORE lookup resolution.
    expect(await guestRpc.call('/api', 'workspaceFiles/read', {
      args: { workspaceFileScopeId: guestGrantedSessionId, location: { path: localReadme }, range: {} },
    })).toMatchObject({ ok: true, value: { text: 'LOCAL README CONTENT' } })
    const callsBeforeDeny = lookupCalls
    expect(await guestRpc.call('/api', 'workspaceFiles/read', {
      args: { workspaceFileScopeId: sessionId, location: { path: localReadme }, range: {} },
    })).toMatchObject({ ok: false, error: { code: 'remote-access/denied' } })
    expect(await guestRpc.call('/api', 'workspaceFiles/read', {
      args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: remoteOrdersReadme }, range: {} },
    })).toMatchObject({ ok: false, error: { code: 'remote-access/denied' } })
    expect(lookupCalls).toBe(callsBeforeDeny)

    // Negative control: disconnecting dev-01 while ordersRoot/README.md still exists on disk fails with
    // host-unavailable rather than reading the local filesystem, while local reads keep working.
    unregisterDev01!()
    expect(await rpc.call('/api', 'workspaceFiles/read', {
      args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: remoteOrdersReadme }, range: {} },
    })).toMatchObject({ ok: false, error: { code: 'workspace-file/host-unavailable' } })
    expect(await rpc.call('/api', 'workspaceFiles/stat', {
      args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: remoteOrdersReadme } },
    })).toMatchObject({ ok: false, error: { code: 'workspace-file/host-unavailable' } })
    expect(await rpc.call('/api', 'workspaceFiles/read', {
      args: { workspaceFileScopeId: sessionId, location: { path: localReadme }, range: {} },
    })).toMatchObject({ ok: true, value: { text: 'LOCAL README CONTENT' } })
  })

  it('serves parallel list, search (including subdirectories), and Gateway changes across roots with local confinement and remote watch-unsupported', async () => {
    const [ordersList, webList, ordersSearch, subDirSearch, webSearch, unauthorizedDir, guestList] = await Promise.all([
      rpc.call('/api', 'workspaceFiles/list', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: ordersRoot } },
      }),
      rpc.call('/api', 'workspaceFiles/list', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: webRoot } },
      }),
      rpc.call('/api', 'workspaceFiles/search', {
        args: {
          workspaceFileScopeId: sessionId,
          location: { hostId: 'dev-01', path: ordersRoot },
          request: { query: 'order', excludedPaths: [], includeHidden: false, respectGitignore: false },
        },
      }),
      rpc.call('/api', 'workspaceFiles/search', {
        args: {
          workspaceFileScopeId: sessionId,
          location: { hostId: 'dev-01', path: join(ordersRoot, 'api') },
          request: { query: 'order', excludedPaths: [], includeHidden: false, respectGitignore: false },
        },
      }),
      rpc.call('/api', 'workspaceFiles/search', {
        args: {
          workspaceFileScopeId: sessionId,
          location: { hostId: 'dev-01', path: webRoot },
          request: { query: 'button', excludedPaths: [], includeHidden: false, respectGitignore: false },
        },
      }),
      rpc.call('/api', 'workspaceFiles/list', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: forbiddenRoot } },
      }),
      guestRpc.call('/api', 'workspaceFiles/list', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: ordersRoot } },
      }),
    ])

    expect(ordersList).toMatchObject({ ok: true })
    if (ordersList.ok) {
      expect((ordersList.value as WorkspaceDirectoryListing).entries.map(e => e.name)).toEqual(['api', 'README.md'])
    }
    expect(webList).toMatchObject({ ok: true })
    if (webList.ok) {
      expect((webList.value as WorkspaceDirectoryListing).entries.map(e => e.name)).toEqual(['README.md', 'ui'])
    }

    expect(ordersSearch).toMatchObject({ ok: true, value: { matches: [{ path: 'api/order.ts', type: 'file' }] } })
    expect(subDirSearch).toMatchObject({ ok: true, value: { matches: [{ path: 'order.ts', type: 'file' }] } })
    expect(webSearch).toMatchObject({ ok: true, value: { matches: [{ path: 'ui/button.tsx', type: 'file' }] } })
    expect(unauthorizedDir).toMatchObject({ ok: false, error: { code: 'workspace-file/outside-workspace' } })
    expect(guestList).toMatchObject({ ok: false, error: { code: 'remote-access/denied' } })

    const openWatch = async (
      id: SessionId,
      location: WorkspaceLocation,
      peer = connection.browserPeer,
    ): Promise<string> => {
      const abort = new AbortController()
      try {
        const stream = await ctx.typertGateway.stream({
          namespace: 'workspaceFiles',
          method: 'changes',
          args: { workspaceFileScopeId: id, location },
          signal: abort.signal,
          peer,
        })
        const first = await stream[Symbol.asyncIterator]().next()
        return first.done ? 'ended' : (first.value as WorkspaceFileWatchFrame).kind
      } catch (error: unknown) {
        return remoteErrorOf(error)?.code ?? String(error)
      } finally {
        abort.abort()
      }
    }

    // Remote execution-host watches authorize host and absolute path, then report watch-unsupported without
    // imposing directory confinement on file paths.
    expect(await openWatch(sessionId, { hostId: 'dev-01', path: ordersRoot })).toBe('workspace-file/watch-unsupported')
    expect(await openWatch(sessionId, { hostId: 'dev-01', path: webRoot })).toBe('workspace-file/watch-unsupported')
    expect(await openWatch(sessionId, { hostId: 'dev-01', path: join(forbiddenRoot, 'secret.txt') }))
      .toBe('workspace-file/watch-unsupported')
    expect(await openWatch(sessionId, { hostId: 'dev-99', path: ordersRoot })).toBe('workspace-file/host-not-authorized')
    expect(await openWatch(sessionId, { hostId: 'dev-01', path: 'relative.txt' })).toBe('gateway/bad-request')

    // Guest granted ONLY on guestGrantedSessionId can list there, but is denied on sessionId before lookup runs.
    expect(await guestRpc.call('/api', 'workspaceFiles/list', {
      args: { workspaceFileScopeId: guestGrantedSessionId, location: { hostId: 'dev-01', path: ordersRoot } },
    })).toMatchObject({ ok: true })
    const callsBeforeDeny = lookupCalls
    expect(await guestRpc.call('/api', 'workspaceFiles/list', {
      args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: ordersRoot } },
    })).toMatchObject({ ok: false, error: { code: 'remote-access/denied' } })
    const guestPeer = new Peer(ctx, { principal: GUEST_PRINCIPAL })
    expect(await openWatch(sessionId, { hostId: 'dev-01', path: ordersRoot }, guestPeer))
      .toBe('remote-access/denied')
    expect(lookupCalls).toBe(callsBeforeDeny)

    // Two independent authorized local roots under ONE sessionId both reach ready and deliver isolated live frames.
    const alphaAbort = new AbortController()
    const betaAbort = new AbortController()
    const [alphaStream, betaStream] = await Promise.all([
      ctx.typertGateway.stream({
        namespace: 'workspaceFiles',
        method: 'changes',
        args: { workspaceFileScopeId: sessionId, location: { path: localRoot } },
        signal: alphaAbort.signal,
        peer: connection.browserPeer,
      }),
      ctx.typertGateway.stream({
        namespace: 'workspaceFiles',
        method: 'changes',
        args: { workspaceFileScopeId: sessionId, location: { path: localSecondRoot } },
        signal: betaAbort.signal,
        peer: connection.browserPeer,
      }),
    ])
    const alphaIter = alphaStream[Symbol.asyncIterator]()
    const betaIter = betaStream[Symbol.asyncIterator]()
    try {
      await expect(Promise.all([alphaIter.next(), betaIter.next()])).resolves.toEqual([
        { done: false, value: { kind: 'ready' } },
        { done: false, value: { kind: 'ready' } },
      ])
      // Darwin arms native watches after `ready`; closing another watch waits for them (see changes.spec.ts).
      nativeWatch(root).close()
      const alphaChanged = alphaIter.next()
      await writeFile(join(localRoot, 'added-alpha.txt'), 'alpha\n', 'utf8')
      await expect(alphaChanged).resolves.toMatchObject({
        done: false,
        value: { kind: 'change', change: { absolutePath: localRoot } },
      })
      const betaChanged = betaIter.next()
      await writeFile(join(localSecondRoot, 'added-beta.txt'), 'beta\n', 'utf8')
      await expect(betaChanged).resolves.toMatchObject({
        done: false,
        value: { kind: 'change', change: { absolutePath: localSecondRoot } },
      })
      expect(await openWatch(sessionId, { path: forbiddenRoot }))
        .toBe('workspace-file/outside-workspace')
      expect(await openWatch(sessionId, { path: join(forbiddenRoot, 'secret.txt') })).toBe('ready')
    } finally {
      alphaAbort.abort()
      betaAbort.abort()
      await Promise.all([alphaIter.return?.(), betaIter.return?.()])
    }
  })

  it('isolates ChangeFeed and FileResourceProvider streams across local, dev-01, and exec-host handle "local" through real Gateway', async () => {
    const localReadme = join(localRoot, 'README.md')
    const remoteOrdersReadme = join(ordersRoot, 'README.md')
    const execLocalReadme = join(localHandleRoot, 'README.md')
    const feed = new ChangeFeed(gatewayWorkspaceFilesRemote())
    const provider = createFileResourceProvider(gatewayWorkspaceFilesRemote(), feed)
    const localAbort = new AbortController()
    const remoteAbort = new AbortController()
    const execLocalAbort = new AbortController()

    const localIter = provider.open(sessionFileAddress(sessionId, localReadme), { signal: localAbort.signal })[Symbol.asyncIterator]()
    const remoteIter = provider.open(sessionFileAddress(sessionId, remoteOrdersReadme, 'dev-01'), { signal: remoteAbort.signal })[Symbol.asyncIterator]()
    const execLocalIter = provider.open(sessionFileAddress(sessionId, execLocalReadme, 'local'), { signal: execLocalAbort.signal })[Symbol.asyncIterator]()

    try {
      const [localFirst, remoteFirst, execLocalFirst] = await Promise.all([
        localIter.next(),
        remoteIter.next(),
        execLocalIter.next(),
      ])
      expect(localFirst).toMatchObject({
        done: false,
        value: { ok: true, value: { absolutePath: localReadme, bytes: 'LOCAL README CONTENT\n'.length } },
      })
      expect(remoteFirst).toMatchObject({
        done: false,
        value: { ok: true, value: { absolutePath: remoteOrdersReadme, bytes: 'REMOTE ORDERS README\n'.length } },
      })
      expect(execLocalFirst).toMatchObject({
        done: false,
        value: { ok: true, value: { absolutePath: execLocalReadme, bytes: 'EXEC-HOST LOCAL HANDLE CONTENT\n'.length } },
      })
      const localV1 = localFirst.done || !localFirst.value.ok ? undefined : localFirst.value.value.version
      const remoteV1 = remoteFirst.done || !remoteFirst.value.ok ? undefined : remoteFirst.value.value.version
      const execLocalV1 = execLocalFirst.done || !execLocalFirst.value.ok ? undefined : execLocalFirst.value.value.version
      expect(new Set([localV1, remoteV1, execLocalV1]).size).toBe(3)

      // Updating local README refreshes only the local stream with a new version; remote dev-01 version stays unchanged.
      const localUpdated = localIter.next()
      await writeFile(localReadme, 'LOCAL README UPDATED CONTENT\n', 'utf8')
      const updatedFrame = await localUpdated
      expect(updatedFrame).toMatchObject({
        done: false,
        value: { ok: true, value: { absolutePath: localReadme, bytes: 'LOCAL README UPDATED CONTENT\n'.length } },
      })
      const localV2 = updatedFrame.done || !updatedFrame.value.ok ? undefined : updatedFrame.value.value.version
      expect(localV2).not.toBe(localV1)
      expect(await rpc.call('/api', 'workspaceFiles/stat', {
        args: { workspaceFileScopeId: sessionId, location: { hostId: 'dev-01', path: remoteOrdersReadme } },
      })).toMatchObject({ ok: true, value: { version: remoteV1 } })
      // Remote stream ended after its watch-unsupported single stat without receiving local's change.
      await expect(remoteIter.next()).resolves.toEqual({ done: true, value: undefined })
      await expect(execLocalIter.next()).resolves.toEqual({ done: true, value: undefined })
    } finally {
      localAbort.abort()
      remoteAbort.abort()
      execLocalAbort.abort()
      await Promise.all([localIter.return?.(), remoteIter.return?.(), execLocalIter.return?.()])
      await feed.settle()
    }
  })
})
