/**
 * The owner's per-share viewer endpoint selection at the Host: the offer list the panel reads (the
 * platform catalog), the write that validates against it, and the same stored selection reaching the
 * `share-viewer` policy that decides each viewer call.
 */
import { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import RemoteAccessService, {
  type RemoteAccessAction,
  type RemoteAccessFrame,
  type RemoteAccessGrant,
} from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { TunnelRegistrationToken, TunnelWorkerEvent } from '@deepseek-ai/dsh-experimental-liveshare-protocol'
import { identityKeyOf } from '@deepseek-ai/dsh-experimental-liveshare-protocol'
import type { BundleTitleBundle, BundleTitleSource } from '../src/host/bundle-titles.ts'
import * as ShareHost from '../src/host/share-host.ts'
import { apply, type Config } from '../src/host/share-host.ts'
import type {} from '../src/index.ts'
import { shareViewerPrincipal } from '../src/host/viewer-principal.ts'
import { endpointContribution } from './viewer-endpoint-fixture.ts'

// The reads a reader decision must never make: every one is observed, and each still reaches the disk.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    existsSync: vi.fn(actual.existsSync),
    readFileSync: vi.fn(actual.readFileSync),
    statSync: vi.fn(actual.statSync),
  }
})

const worker = vi.hoisted(() => ({ event: undefined as ((event: TunnelWorkerEvent) => void) | undefined }))
vi.mock('../src/host/tunnel-worker.ts', () => ({ TunnelWorker: class {
  start() {}
  onEvent(callback: (event: TunnelWorkerEvent) => void) { worker.event = callback; return () => {} }
  send() {}
  stop() { worker.event = undefined; return Promise.resolve() }
} }))

const actor = { providerId: 'fixture', tenantId: 'tenant', subjectId: 'viewer' }
/** The catalog group this host can offer because the fixture registers both endpoints. */
const CATALOG = {
  plugin: 'mekGit',
  package: '@fixture/platform',
  endpoints: ['mekGit/getGraph', 'mekGit/graphMeta'],
}
const GLOBAL = { kind: 'global' } as const
const READ_ONLY = { kind: 'deny', reason: 'liveshare/read-only' }
/** A core profile bundle, so the components its rows mount are never offered. */
const CORE_BUNDLE = '@deepseek-ai/dsh-base'
/** A plugin manager that reports no bundle: every component groups by its namespace. */
const NO_BUNDLES: BundleTitleSource = { listBundles: async () => [] }
/** Longest wait for an access frame the case expects; a frame that never comes fails the case. */
const FRAME_WAIT_MS = 5_000

type OwnerRoutes = Map<string, (request: Request) => Promise<Response>>

function connectionService(routes: OwnerRoutes) {
  return {
    fetch: {
      register: (route: { readonly path: string; readonly fetch: (request: Request) => Promise<Response> }) => {
        routes.set(route.path, route.fetch)
        return Promise.resolve(async () => {})
      },
    },
  } as never
}

/** Answer every Relay request this host makes during a case: no owner credential, one admitted share. */
function stubRelay(): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(new Request(input, init).url)
    return url.pathname.endsWith('/owner-credential')
      ? Response.json({ supported: false })
      : Response.json({ version: 1, accessMode: 'open', allowedSubjectIds: [identityKeyOf(actor)],
        sessionMode: 'write', requests: [] })
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
}

/** Let every pending listing and microtask the host started settle. */
async function settle(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 0) })
}

/**
 * One mounted owner host with a single stored share and Typert registrations for the catalog
 * endpoints this case can select.
 * @param services - Services provided before the host mounts; by default a plugin manager reporting no bundle.
 * @returns The mounted host and the calls these cases make against it.
 */
async function harness(services: Readonly<Record<string, unknown>> = { pluginManager: NO_BUNDLES }) {
  const directory = mkdtempSync(join(tmpdir(), 'liveshare-capabilities-'))
  onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
  const file = join(directory, 'owner.json')
  writeFileSync(file, JSON.stringify({ instanceId: 'owner', relayUrl: 'https://relay.test', shares: [{
    relay: 'https://relay.test', shareId: 'share', sessionId: 'source', sessionTitle: 'Source', accessMode: 'open',
    gatewayToken: 'token', allowedSubjectIds: [identityKeyOf(actor)], createdAt: '2026-10-08T00:00:00Z',
    sessionMode: 'write', allowsFork: true,
  }] }))
  const routes: OwnerRoutes = new Map()
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('connection', connectionService(routes))
  for (const [name, service] of Object.entries(services)) ctx.provide(name, service as never)
  await ctx.use(TypertRegistry)
  ctx.typert.register(endpointContribution('@fixture/platform', [...CATALOG.endpoints]))
  await ctx.use(RemoteAccessService)
  stubRelay()
  const config: Config = { ownerStateFile: file }
  const stop = await apply(ctx, config)
  onTestFinished(stop)
  await settle()
  worker.event?.({ type: 'share-access-state', registrationToken: randomUUID() as TunnelRegistrationToken,
    shareId: 'share', version: 1, accessMode: 'open', allowedSubjectIds: [identityKeyOf(actor)], sessionMode: 'write' })
  const setCapabilities = async (viewerPlugins: unknown, viewerPluginAccess?: 'all' | 'none', shareId = 'share') =>
    await ctx.liveshareShares.setCapabilities({ shareId, viewerPlugins, viewerPluginAccess } as never)
  const storedShares = async () => (await ctx.liveshareShares.list()).shares
  const decide = (action: RemoteAccessAction, resource: { kind: 'global' } = GLOBAL) =>
    ctx.remoteAccess.decide({ principal: shareViewerPrincipal('share', actor), action, resources: [resource] })
  const grants = (): readonly RemoteAccessGrant[] => {
    const baseline = ctx.remoteAccess.snapshotFor(shareViewerPrincipal('share', actor))
    return baseline.owner ? [] : baseline.grants
  }
  const snapshotted = (action: string): boolean =>
    grants().some(grant => [...grant.actions].some(granted => granted === action))
  const persisted = (): Record<string, unknown> => {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { shares: readonly Record<string, unknown>[] }
    const share = parsed.shares.find(entry => entry.shareId === 'share')
    if (share === undefined) throw new Error('share missing from the owner state file')
    return share
  }
  const catalog = () => ctx.liveshareShares.capabilities().capabilities
  return { ctx, setCapabilities, storedShares, decide, snapshotted, persisted, catalog, follow: () => readerAccess(ctx) }
}

/**
 * Follow the share reader's own access snapshot, the stream its page keeps open.
 * @param ctx - The owner host.
 * @returns A reader of the next frame and of the next frame that names the global resource.
 */
function readerAccess(ctx: Context) {
  const abort = new AbortController()
  onTestFinished(() => { abort.abort() })
  const invocation: RemoteInvocation = {
    request: { namespace: 'remoteAccess', method: 'follow', args: {} },
    service: 'remoteAccess',
    peer: new Peer(ctx, { principal: shareViewerPrincipal('share', actor) }),
    signal: abort.signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  }
  const frames = ctx.extend({ invocation }).remoteAccess.follow(abort.signal)[Symbol.asyncIterator]()
  const next = async (): Promise<RemoteAccessFrame> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        frames.next(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => { reject(new Error('no access frame arrived')) }, FRAME_WAIT_MS)
        }),
      ])
      if (result.done === true) throw new Error('the access stream ended')
      return result.value
    } finally {
      clearTimeout(timer)
    }
  }
  /** The actions of the next global grant the stream pushes, skipping grants on other resources. */
  const nextGlobalActions = async (): Promise<readonly string[]> => {
    for (;;) {
      const frame = await next()
      if (frame.type === 'upsert' && frame.grant.resource.kind === 'global') return frame.grant.actions
    }
  }
  return { next, nextGlobalActions }
}

/** The actions an opening access snapshot grants on the global resource. */
function globalActions(frame: RemoteAccessFrame): readonly string[] {
  if (frame.type !== 'baseline' || frame.owner) throw new Error(`expected a reader baseline, got ${frame.type}`)
  return frame.grants.find(grant => grant.resource.kind === 'global')?.actions ?? []
}

/** Clear the observed filesystem calls. */
function clearFilesystemCalls(): void {
  vi.mocked(existsSync).mockClear()
  vi.mocked(readFileSync).mockClear()
  vi.mocked(statSync).mockClear()
}

/** Assert that no observed filesystem call happened since the last clear. */
function expectNoFilesystemCalls(): void {
  expect(vi.mocked(existsSync)).not.toHaveBeenCalled()
  expect(vi.mocked(readFileSync)).not.toHaveBeenCalled()
  expect(vi.mocked(statSync)).not.toHaveBeenCalled()
}

/**
 * Mount a plugin manager as its own plugin, so a case can withdraw it.
 * @param ctx - The owner host.
 * @param listBundles - The listing the manager answers with.
 * @returns The plugin fiber that provides the manager, once active.
 */
async function mountPluginManager(ctx: Context, listBundles: BundleTitleSource['listBundles']) {
  const fiber = ctx.use({
    name: 'fixture-plugin-manager',
    apply: (scope: Context) => { scope.provide('pluginManager', { listBundles } as never) },
  })
  await fiber
  return { fiber }
}

/** A listing whose answer the case decides. */
function pendingListing() {
  return Promise.withResolvers<readonly BundleTitleBundle[]>()
}

describe('owner endpoint selection over the platform catalog', () => {
  it('offers the registered catalog endpoints and exposes one only after the owner selects it', async () => {
    const host = await harness()
    expect(host.ctx.liveshareShares.capabilities().capabilities).toEqual([CATALOG])
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'deny', reason: 'liveshare/read-only' })
    const accepted = await host.setCapabilities([
      { plugin: 'mekGit', mode: 'selected', endpoints: ['mekGit/getGraph'] },
    ])
    expect(accepted).toEqual({ shareId: 'share', viewerPluginAccess: 'custom', viewerPlugins: [
      { plugin: 'mekGit', mode: 'selected', endpoints: ['mekGit/getGraph'] },
    ] })
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
    expect(host.snapshotted('mekGit/getGraph')).toBe(true)
    expect(host.decide('mekGit/graphMeta')).toEqual({ kind: 'deny', reason: 'liveshare/read-only' })
  })

  it('withdraws exposure at once when the owner clears the selection', async () => {
    const host = await harness()
    await host.setCapabilities([{ plugin: 'mekGit', mode: 'all' }])
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
    const cleared = await host.setCapabilities([])
    expect(cleared.viewerPlugins).toEqual([])
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'deny', reason: 'liveshare/read-only' })
    expect(host.persisted()).not.toHaveProperty('viewerPlugins')
  })

  it('refuses an endpoint the catalog does not offer, naming it', async () => {
    const host = await harness()
    await expect(host.setCapabilities([
      { plugin: 'mekGit', mode: 'selected', endpoints: ['mekGit/unknown'] },
    ]))
      .rejects.toMatchObject({ code: 'liveshareShares/endpoint-not-offered' })
    expect(host.persisted()).not.toHaveProperty('viewerPlugins')
  })

  it('refuses a plugin the catalog does not name', async () => {
    const host = await harness()
    await expect(host.setCapabilities([{ plugin: 'gone', mode: 'all' }]))
      .rejects.toMatchObject({ code: 'liveshareShares/unknown-plugin' })
  })

  it('keeps the previous selection when a later submission is refused', async () => {
    const host = await harness()
    await host.setCapabilities([{ plugin: 'mekGit', mode: 'all' }])
    await expect(host.setCapabilities([
      { plugin: 'mekGit', mode: 'selected', endpoints: ['mekGit/unknown'] },
    ]))
      .rejects.toMatchObject({ code: 'liveshareShares/endpoint-not-offered' })
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
  })

  it('opens every offered method when the global switch is all', async () => {
    const host = await harness()
    const accepted = await host.setCapabilities([], 'all')
    expect(accepted.viewerPluginAccess).toBe('all')
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
    expect(host.decide('mekGit/graphMeta')).toEqual({ kind: 'allow' })
    expect(host.persisted()).toMatchObject({ viewerPluginAccess: 'all' })
  })

  it('refuses an unknown global switch', async () => {
    const host = await harness()
    await expect(host.setCapabilities([], 'maybe' as never))
      .rejects.toMatchObject({ code: 'liveshareShares/invalid-capabilities' })
  })

  it('refuses a share this host does not hold', async () => {
    const host = await harness()
    await expect(host.setCapabilities([], undefined, 'missing')).rejects.toMatchObject({ code: 'liveshareShares/share-not-found' })
  })
})

describe('reader decisions over the platform offer', () => {
  it('decides without reading a file, even while the offer is rebuilt for a package no bundle title names', async () => {
    const host = await harness()
    await host.setCapabilities([], 'all')
    clearFilesystemCalls()
    // A registration changes the registry, so the next decision rebuilds the offer.
    host.ctx.typert.register(endpointContribution('@fixture/late', ['mekLate/read']))
    for (let call = 0; call < 20; call += 1) {
      expect(host.decide('mekLate/read')).toEqual({ kind: 'allow' })
      expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
      expect(host.decide('commands/list')).toEqual({ kind: 'allow' })
    }
    expect(host.snapshotted('mekGit/graphMeta')).toBe(true)
    expectNoFilesystemCalls()
    // The dialog still names the package that registered the methods.
    expect(host.catalog()).toEqual([CATALOG, { plugin: 'mekLate', package: '@fixture/late', endpoints: ['mekLate/read'] }])
  })

  it('pushes the reader snapshot when a method registers or withdraws after the share exposed every method', async () => {
    const host = await harness()
    await host.setCapabilities([], 'all')
    const reader = host.follow()
    expect(globalActions(await reader.next())).not.toContain('mekLate/read')
    expect(host.decide('mekLate/read')).toEqual(READ_ONLY)
    const withdraw = host.ctx.typert.register(endpointContribution('@fixture/late', ['mekLate/read']))
    expect(await reader.nextGlobalActions()).toContain('mekLate/read')
    expect(host.decide('mekLate/read')).toEqual({ kind: 'allow' })
    await withdraw()
    expect(await reader.nextGlobalActions()).not.toContain('mekLate/read')
    expect(host.decide('mekLate/read')).toEqual(READ_ONLY)
  })

  it('groups the offer under the bundle that mounts a component once the bundle titles arrive', async () => {
    const host = await harness({
      pluginManager: {
        listBundles: async () => [{ name: '@fixture/git-bundle', meta: { title: 'Git' }, rows: [{ moduleName: '@fixture/platform' }] }],
      },
    })
    await vi.waitFor(() => {
      expect(host.catalog().map(group => group.plugin)).toEqual(['@fixture/git-bundle'])
    })
    await expect(host.setCapabilities([{ plugin: 'mekGit', mode: 'all' }]))
      .rejects.toMatchObject({ code: 'liveshareShares/unknown-plugin' })
    await host.setCapabilities([{ plugin: '@fixture/git-bundle', mode: 'all' }])
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
  })
})

describe('the plugin manager report the offer waits for', () => {
  it('offers no plugin method before a plugin manager reports its bundles, then leaves core components out', async () => {
    const host = await harness({})
    host.ctx.typert.register(endpointContribution('@fixture/core', ['coreThing/run']))
    await host.setCapabilities([], 'all')
    expect(host.catalog()).toEqual([])
    expect(host.decide('mekGit/getGraph')).toEqual(READ_ONLY)
    expect(host.decide('coreThing/run')).toEqual(READ_ONLY)
    const reader = host.follow()
    expect(globalActions(await reader.next())).not.toContain('mekGit/getGraph')

    // The manager starts after the host mounted, and answers only when the case releases its listing.
    const listing = pendingListing()
    await mountPluginManager(host.ctx, () => listing.promise)
    expect(host.decide('mekGit/getGraph')).toEqual(READ_ONLY)
    listing.resolve([
      { name: CORE_BUNDLE, rows: [{ moduleName: '@fixture/core' }] },
      { name: '@fixture/git-bundle', meta: { title: 'Git' }, rows: [{ moduleName: '@fixture/platform' }] },
    ])
    const granted = await reader.nextGlobalActions()
    expect(granted).toContain('mekGit/getGraph')
    expect(granted).not.toContain('coreThing/run')
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
    expect(host.decide('coreThing/run')).toEqual(READ_ONLY)
    expect(host.catalog()).toEqual([{ ...CATALOG, plugin: '@fixture/git-bundle', titles: { en: 'Git' } }])
  })

  it('regroups an offer it already read when another plugin manager reports different bundles', async () => {
    const host = await harness({})
    const { fiber: first } = await mountPluginManager(host.ctx, async () => [
      { name: '@fixture/git-bundle', meta: { title: 'Git' }, rows: [{ moduleName: '@fixture/platform' }] },
    ])
    await settle()
    await host.setCapabilities([{ plugin: '@fixture/git-bundle', mode: 'all' }])
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })

    // The replacement answers later; until it does, the host keeps deciding with the bundles it was told.
    await first.dispose()
    const listing = pendingListing()
    await mountPluginManager(host.ctx, () => listing.promise)
    expect(host.decide('mekGit/getGraph')).toEqual({ kind: 'allow' })
    listing.resolve([{ name: '@fixture/other-bundle', meta: { title: 'Other' }, rows: [{ moduleName: '@fixture/platform' }] }])
    await settle()
    // The stored selection names a row the offer no longer has, so it exposes nothing.
    expect(host.decide('mekGit/getGraph')).toEqual(READ_ONLY)
    expect(host.catalog().map(group => group.plugin)).toEqual(['@fixture/other-bundle'])
  })

  it('applies nothing from a listing whose plugin manager went away before it answered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })
    const host = await harness({})
    const answered = pendingListing()
    const { fiber: answeredManager } = await mountPluginManager(host.ctx, () => answered.promise)
    await answeredManager.dispose()
    answered.resolve([{ name: '@fixture/git-bundle', meta: { title: 'Git' }, rows: [{ moduleName: '@fixture/platform' }] }])
    const failed = pendingListing()
    const { fiber: failedManager } = await mountPluginManager(host.ctx, () => failed.promise)
    await failedManager.dispose()
    failed.reject(new Error('bundle listing failed'))
    await settle()
    expect(host.catalog()).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('stops following the registry and the plugin manager once the host plugin is disposed', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'liveshare-capabilities-'))
    onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
    stubRelay()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('connection', connectionService(new Map()))
    await ctx.use(TypertRegistry)
    await ctx.use(RemoteAccessService)
    const listBundles = vi.fn(async () => [])
    const { fiber: manager } = await mountPluginManager(ctx, listBundles)
    const host = ctx.use(ShareHost, { ownerStateFile: join(directory, 'owner.json') } satisfies Config)
    await host
    await settle()
    expect(listBundles).toHaveBeenCalledTimes(1)
    const invalidate = vi.spyOn(ctx.remoteAccess, 'invalidate')
    ctx.typert.register(endpointContribution('@fixture/early', ['mekEarly/read']))
    expect(invalidate).toHaveBeenCalled()

    await host.dispose()
    invalidate.mockClear()
    ctx.typert.register(endpointContribution('@fixture/late', ['mekLate/read']))
    // A plugin manager that starts again lists its bundles for no one.
    await manager.dispose()
    await mountPluginManager(ctx, listBundles)
    await settle()
    expect(invalidate).not.toHaveBeenCalled()
    expect(listBundles).toHaveBeenCalledTimes(1)
  })

  it('reports a plugin manager that cannot list its bundles and offers no plugin method', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })
    const host = await harness({ pluginManager: { listBundles: async () => { throw new Error('bundle listing failed') } } })
    await host.setCapabilities([], 'all')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bundle listing failed'))
    expect(host.catalog()).toEqual([])
    expect(host.decide('mekGit/getGraph')).toEqual(READ_ONLY)
  })
})
