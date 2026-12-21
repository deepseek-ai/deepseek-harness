// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { createSectionLedger } from '@deepseek-ai/dsh-client-ui-plugin-manager/src/client/section-ledger.ts'
import { expect, it, onTestFinished, vi } from 'vitest'
import { inject, mountConnectors } from '../src/client/mount.ts'
import { ConnectorsController, type ConnectorsFace } from '../src/client/connectors-store.ts'
import { createConnectorsSectionSource } from '../src/client/connectors-section-source.ts'
import type { CustomServersFace } from '../src/client/custom-servers-store.ts'
import { CustomServersFailureToast } from '../src/client/CustomServersFailureToast.tsx'
import { CustomServersSection } from '../src/client/CustomServersSection.tsx'
import type { ImportServersFace } from '../src/client/import-store.ts'
import { ImportServersOverlay } from '../src/client/ImportServersAction.tsx'
import { StdioEnableConfirmation } from '../src/client/StdioEnableConfirmation.tsx'
import type { AddServerDialogFace } from '../src/client/AddServerDialog.tsx'
import type { CustomServersList } from '../src/types.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-connectors', descriptors: [] }

/** The Remote double, accepting the generated `connectors` contribution as the Client Remote service would. */
class MountingRemote extends TestRemote {
  readonly mounted = vi.fn()
  readonly unmounted = vi.fn(async () => {})

  override $mount(value?: TypertRemoteContribution): Promise<() => Promise<void>> {
    this.mounted(value)
    return Promise.resolve(this.unmounted)
  }
}

const defaultListBundles = () => Promise.resolve({ ok: true as const, value: [] })

async function bench(
  namespaces: Readonly<Record<string, object>> = { pluginManager: { listBundles: vi.fn(defaultListBundles) } },
) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const sectionLedger = createSectionLedger()
  ctx.provide('pluginSections', sectionLedger.registry)
  const navigation = { openBundle: vi.fn(), openList: vi.fn(), openSection: vi.fn() }
  ctx.provide('pluginNavigation', navigation)
  const remote = new MountingRemote(ctx, namespaces)
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      'plugins.section.detail': { kind: 'keyed', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountConnectors(child, contribution) })
  await fiber.await()
  return { ctx, locale, remote, slots, fiber, sectionLedger, navigation }
}

it('contributes the Connectors workspace section and detail slot, follows Host changes, and withdraws cleanly on dispose', async () => {
  const listBundles = vi.fn(() => Promise.resolve({ ok: true as const, value: [] }))
  const { ctx, locale, remote, slots, fiber, sectionLedger } = await bench({ pluginManager: { listBundles } })
  const [section] = sectionLedger.source.getSnapshot()
  expect(section?.id).toBe('connectors')
  expect(section?.snapshot.label).toBe('Connectors')
  expect(section?.snapshot.initiallyVisibleCount).toBe(6)
  expect(section?.snapshot.entries.map(item => item.id)).toEqual([
    'official:feishu', 'official:wecom', 'official:dingtalk', 'official:tencent-meeting',
    'official:notion', 'official:tencent-docs', 'official:linear',
  ])
  expect(section?.snapshot.action).toBeUndefined()

  const [detail] = slots.entries('plugins.section.detail')
  expect(detail?.options.key).toBe('connectors')
  remote.emit('plugin-manager/changed', [{ reason: 'install' }])
  ctx.emit('connection/reset')
  expect(listBundles).not.toHaveBeenCalled()

  const injected: object = detail!.inject!()
  const face = injected as ConnectorsFace
  expect(face.version).toBe(process.env.DSH_CLIENT_VERSION)
  expect(face.hooks.locale).toBe(locale)
  const snapBefore = sectionLedger.source.getSnapshot()
  expect(sectionLedger.source.getSnapshot()).toBe(snapBefore)
  const off1 = sectionLedger.source.subscribe(() => {})
  const off2 = sectionLedger.source.subscribe(() => {})
  await vi.waitFor(() => { expect(face.hooks.connectors.getSnapshot().status).toBe('ready') })
  remote.emit('plugin-manager/changed', [{ reason: 'install' }])
  ctx.emit('connection/reset')
  await vi.waitFor(() => { expect(listBundles).toHaveBeenCalledTimes(3) })
  off1()
  off2()

  expect(remote.mounted).toHaveBeenCalledWith(contribution)
  await fiber.dispose()
  expect(sectionLedger.source.getSnapshot()).toEqual([])
  expect(slots.entries('plugins.section.detail')).toEqual([])
  expect(locale.bind('connectors')('title')).toBe('title')
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('attaches custom MCP servers, the `+` action, the import action, and the stdio confirmation overlay once Remotes exist, and closes their stream before unmounting', async () => {
  const { remote, slots, fiber, sectionLedger, navigation } = await bench()
  expect(slots.entries('connectors.custom')).toEqual([])
  expect(slots.entries('shell.overlay')).toEqual([])

  const steps: string[] = []
  remote.unmounted.mockImplementation(async () => { steps.push('remote unmounted') })
  async function* watchServers(signal: AbortSignal): AsyncGenerator<CustomServersList> {
    steps.push('stream opened')
    const closed: PromiseWithResolvers<void> = Promise.withResolvers()
    signal.addEventListener('abort', () => {
      steps.push('stream closed')
      closed.resolve()
    }, { once: true })
    yield {
      available: true,
      revision: 'r1',
      servers: [{
        id: 'mcp-server-first',
        name: 'first',
        state: 'off',
        inherited: false,
        raw: { serverName: 'first', transport: 'streamable-http', url: 'https://first.example/mcp' },
      }, {
        id: 'mcp-server-docs',
        name: 'docs',
        state: 'on',
        inherited: false,
        raw: { serverName: 'docs', transport: 'streamable-http', url: 'https://docs.example/mcp' },
      }],
    }
    await closed.promise
  }
  const scanImports = vi.fn(() => Promise.resolve({ ok: true as const, value: [] }))
  const saveServer = vi.fn()
  const setServerEnabled = vi.fn(() => Promise.resolve({ ok: true as const, value: undefined }))
  const off = sectionLedger.source.subscribe(() => {})
  remote.provideNamespaces({
    connectors: {
      watchServers, saveServer, removeServer: vi.fn(), setServerEnabled, scanImports, importServers: vi.fn(),
    },
    mcpManager: { probe: vi.fn() },
  })
  await vi.waitFor(() => { expect(slots.entries('connectors.custom')).toHaveLength(1) })
  const [entry] = slots.entries('connectors.custom')
  expect(entry).toMatchObject({ locale: 'connectors', component: CustomServersSection })
  const overlay = slots.entries('shell.overlay').find(entry => entry.options.id === 'connectors.stdio-confirm')
  expect(overlay).toMatchObject({ locale: 'connectors', component: StdioEnableConfirmation })
  expect(overlay?.options.id).toBe('connectors.stdio-confirm')
  const failureOverlay = slots.entries('shell.overlay').find(entry => entry.options.id === 'connectors.failure')
  expect(failureOverlay).toMatchObject({ locale: 'connectors', component: CustomServersFailureToast })
  const injected: object = entry!.inject!()
  const face = injected as CustomServersFace
  expect(overlay!.inject!()).toBe(injected)
  const importOverlay = slots.entries('shell.overlay').find(entry => entry.options.id === 'connectors.import-servers')!
  expect(importOverlay).toMatchObject({ locale: 'connectors', component: ImportServersOverlay })
  const importInjected: object = importOverlay.inject!()
  const importing = importInjected as ImportServersFace
  expect(importing.hooks.customServers).toBe(face.hooks.customServers)
  await vi.waitFor(() => { expect(face.hooks.customServers.getSnapshot()).toMatchObject({ status: 'ready', revision: 'r1' }) })
  expect(steps).toEqual(['stream opened'])
  expect(scanImports).not.toHaveBeenCalled()
  importing.openImport()
  await vi.waitFor(() => { expect(importing.hooks.imports.getSnapshot()).toMatchObject({ phase: 'preview', sources: [] }) })
  const [section] = sectionLedger.source.getSnapshot()
  expect(section?.snapshot.action).toMatchObject({ id: 'add-server', label: 'Add MCP server',
    items: [{ id: 'add-server', label: 'Add MCP server' }, { id: 'import-servers', label: 'Import MCP servers' }] })
  const addOverlay = slots.entries('shell.overlay').find(entry => entry.options.id === 'connectors.add-server')!
  const creationInjected: object = addOverlay.inject!()
  const creation = creationInjected as AddServerDialogFace
  expect(failureOverlay!.inject!()).toBe(creationInjected)
  section!.snapshot.action!.items![0]!.onSelect()
  expect(creation.hooks.addServer.getSnapshot()).toBe(true)
  creation.closeAdd()
  expect(creation.hooks.addServer.getSnapshot()).toBe(false)
  section!.snapshot.action!.items![0]!.onSelect()
  const pendingSave = Promise.withResolvers<{ ok: true; value: CustomServersList }>()
  saveServer.mockReturnValueOnce(pendingSave.promise)
  const saving = creation.save({
    name: 'hold', transport: 'streamable-http', url: 'https://hold.example/mcp', headers: [], command: '', args: [], env: [], cwd: '',
    auth: 'none', token: '', clientId: '', scope: '',
  })
  creation.closeAdd()
  expect(creation.hooks.addServer.getSnapshot()).toBe(true)
  pendingSave.resolve({ ok: true, value: { available: true, revision: 'r2', servers: [] } })
  await saving
  creation.added('new-server')
  expect(navigation.openSection).toHaveBeenCalledWith('connectors', 'server:mcp-server-new-server')
  expect(creation.hooks.addServer.getSnapshot()).toBe(false)
  // Newly added custom MCP servers lead the Connectors section in newest-first order before official connectors.
  expect(section?.snapshot.entries.slice(0, 3).map(item => item.id)).toEqual([
    'server:mcp-server-docs', 'server:mcp-server-first', 'official:feishu',
  ])
  const customEntry = section?.snapshot.entries[0]
  expect(customEntry?.label).toBe('docs')
  customEntry?.toggle?.onChange(false)
  expect(setServerEnabled).toHaveBeenCalledWith('mcp-server-docs', false, 'r1')
  off()

  await fiber.dispose()
  expect(slots.entries('connectors.custom')).toEqual([])
  expect(slots.entries('shell.overlay')).toEqual([])
  expect(steps).toEqual(['stream opened', 'stream closed', 'remote unmounted'])
})

it('shows nothing of a scan that the Host answers after the plugin is gone', async () => {
  const { remote, slots, fiber } = await bench()
  const scan = Promise.withResolvers<{ ok: true; value: [] }>()
  remote.provideNamespaces({
    connectors: {
      watchServers: vi.fn(), saveServer: vi.fn(), removeServer: vi.fn(), setServerEnabled: vi.fn(),
      scanImports: vi.fn(() => scan.promise), importServers: vi.fn(),
    },
    mcpManager: { probe: vi.fn() },
  })
  await vi.waitFor(() => {
    expect(slots.entries('shell.overlay').some(entry => entry.options.id === 'connectors.import-servers')).toBe(true)
  })
  const importOverlay = slots.entries('shell.overlay').find(entry => entry.options.id === 'connectors.import-servers')!
  const injected: object = importOverlay.inject!()
  const importing = injected as ImportServersFace
  importing.openImport()
  expect(importing.hooks.imports.getSnapshot()).toEqual({ phase: 'scanning' })
  await fiber.dispose()
  scan.resolve({ ok: true, value: [] })
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(importing.hooks.imports.getSnapshot()).toEqual({ phase: 'scanning' })
})

it('loads the browser entry through its generated Remote contribution', async () => {
  vi.doMock('@deepseek-ai/dsh-client-ui-connectors/remote', () => ({ default: contribution }))
  onTestFinished(() => { vi.doUnmock('@deepseek-ai/dsh-client-ui-connectors/remote') })
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  const remote = new MountingRemote(ctx, { pluginManager: { listBundles: vi.fn() } })
  const fiber = ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber.await()
  expect(remote.mounted).toHaveBeenCalledWith(contribution)
  await fiber.dispose()
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('caches clean section snapshots and shares one subscription across multiple direct subscribers', () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  new MountingRemote(ctx, { pluginManager: { listBundles: vi.fn(() => Promise.resolve({ ok: true as const, value: [] })) } })
  const controller = new ConnectorsController(ctx)
  const source = createConnectorsSectionSource(ctx, key => key, controller)
  const first = source.observable.getSnapshot()
  expect(source.observable.getSnapshot()).toBe(first)
  const off1 = source.observable.subscribe(() => {})
  const off2 = source.observable.subscribe(() => {})
  off1()
  off2()

  // Locale changes while unsubscribed must not be masked by a stale cached snapshot on remount.
  const titleSpy = vi.fn((key: string) => `${locale.getSnapshot().active}:${key}`)
  const localized = createConnectorsSectionSource(ctx, titleSpy, controller)
  const offLocale = localized.observable.subscribe(() => {})
  expect(localized.observable.getSnapshot().label).toBe('en:title')
  offLocale()
  locale.setLocale('zh')
  expect(localized.observable.getSnapshot().label).toBe('zh:title')
  locale.setLocale('en')
  const offLocale2 = localized.observable.subscribe(() => {})
  expect(localized.observable.getSnapshot().label).toBe('en:title')
  offLocale2()
  controller.dispose()
})
