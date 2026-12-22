/** Models section registration: slot declaration injection, the locale-following label thunk, and HMR recovery. */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import Schema from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ModelCatalogState, ModelDirectoryResolver } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { resolveSlotLabel, type PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { RemoteError, syncedConfig, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { remoteDefaultResponses } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/remote-default-responses.ts'
import { ok, RemoteMock } from '@deepseek-ai/dsh-remote-mock'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { apply, inject, refreshIfLoaded } from '@deepseek-ai/dsh-client-ui-settings-models/client'
import {
  WELCOME_NOTICE_ACK_FIELD, WELCOME_NOTICE_SETTINGS_NAMESPACE, WELCOME_NOTICE_VERSION,
} from '../src/onboarding-copy.ts'
import { ModelsSection } from '../src/client/ModelsSection.tsx'
import { zh } from '../src/client/locales.ts'
import { DeepSeekOnboardingDialog } from '../src/client/DeepSeekOnboardingDialog.tsx'
import { WelcomeNotice } from '../src/client/WelcomeNotice.tsx'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import * as hostPlugin from '../src/index.ts'

afterEach(() => { vi.unstubAllGlobals() })

// These specs assert the shipped Chinese copy. The lane has no jsdom `window`,
// so browser-language detection never runs and a fresh LocaleRuntime opens on
// FALLBACK_LOCALE (en); bench stages zh explicitly on the locale instead.

async function bench(mock = RemoteMock.create().load(remoteDefaultResponses), services: object = {}) {
  onTestFinished(() => { mock.assertNoUnmatched() })
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const remote = new TestRemote(ctx, {
    credentials: {
      describe: vi.fn(() => Promise.resolve({ ok: true, value: {} })),
      set: vi.fn(),
      unset: vi.fn(),
    },
    llm: {
      listProviders: vi.fn(() => Promise.resolve({ ok: true, value: [] })),
      listConfigurableProviders: vi.fn(() => Promise.resolve({ ok: true, value: [] })),
      discoverModels: vi.fn(() => Promise.resolve({ ok: true, value: [] })),
      ...services,
    },
    settings: mock.remote.settings,
    models: { initializeDefaultModel: vi.fn(async () => ({ ok: true, value: undefined })) },
  })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  return { ctx, slots: ctx.get('slots') as SlotRegistry, locale, remote }
}

function declare(slots: SlotRegistry): () => void {
  return slots.register(
    {
      name: 'root',
      children: {
        'settings.section': { kind: 'list', scope: 'root' },
        'settings.onboarding': { kind: 'list', scope: 'root' },
      },
    } as never,
    () => null,
  )
}

/** The official-DeepSeek step's injected automatic-onboarding source. */
function automaticSource(slots: SlotRegistry): ObservableSnapshot<boolean> {
  const entry = slots.entries('settings.onboarding').find(candidate => candidate.options.id === 'deepseek-official')!
  return (entry.inject as () => { hooks: { automatic: ObservableSnapshot<boolean> } })().hooks.automatic
}

describe('ui-settings-models apply', () => {
  it('declares a live credential-onboarding switch without Host behavior', () => {
    expect(hostPlugin.Config({}).credentialOnboarding.get()).toBe(true)
    expect(hostPlugin.Config({ credentialOnboarding: false }).credentialOnboarding.get()).toBe(false)
    expect(hostPlugin.Config['~standard'].validate({ credentialOnboarding: 'false' })).toHaveProperty('issues')
    hostPlugin.apply(new Context(), hostPlugin.Config({}))
  })

  it('keeps manual credential onboarding available when automatic onboarding is off', async () => {
    const { ctx, slots } = await bench()
    declare(slots)
    try {
      const plugin = ctx.plugin({ inject: [...inject], apply }, syncedConfig({ credentialOnboarding: false }))
      await plugin.await()
      expect(slots.entries('settings.onboarding').map(entry => entry.options.id)).toEqual(['welcome-notice', 'deepseek-official'])
      expect(automaticSource(slots).getSnapshot()).toBe(false)
      expect(slots.entries('settings.section').map(entry => entry.options.id)).toEqual(['models'])
      await plugin.dispose()
      expect(slots.entries('settings.onboarding')).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('follows Host edits of the credential-onboarding switch and defaults it when absent', async () => {
    const { ctx, slots } = await bench()
    declare(slots)
    try {
      const value = createSnapshotStore<boolean | undefined>(undefined)
      const read = (): boolean | undefined => value.getSnapshot()
      const ref = { get: read, getSnapshot: read, subscribe: (fn: () => void) => value.subscribe(fn) }
      await ctx.plugin({ inject: [...inject], apply }, { credentialOnboarding: ref }).await()
      const source = automaticSource(slots)
      expect(source.getSnapshot()).toBe(true)
      const listener = vi.fn()
      const unsubscribe = source.subscribe(listener)
      value.set(false)
      expect(listener).toHaveBeenCalledTimes(1)
      expect(source.getSnapshot()).toBe(false)
      unsubscribe()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('leaves automatic onboarding and the welcome notice to the native shell', async () => {
    vi.stubGlobal('dshDesktop', {})
    const { ctx, slots } = await bench()
    declare(slots)
    try {
      await ctx.plugin({ inject: [...inject], apply }, syncedConfig({ credentialOnboarding: true })).await()
      expect(slots.entries('settings.onboarding').map(entry => entry.options.id)).toEqual(['deepseek-official'])
      expect(automaticSource(slots).getSnapshot()).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('declares the services it uses', () => {
    expect(inject).toEqual([
      'slots', 'locale', 'remote', 'remote:credentials', 'remote:llm', 'remote:settings', 'remote:models',
      'configForms', 'settingsSchema',
    ])
  })

  it('registers the models nav entry for declarations before or after apply', async () => {
    const before = await bench()
    declare(before.slots)
    await before.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    const entry = before.slots.entries('settings.section')[0]!
    expect(entry.component).toBe(ModelsSection)
    expect(entry.options).toMatchObject({ id: 'models', order: 10 })
    // The section claims its two extension seats in the same registration.
    expect(before.slots.spec('settings.models.provider-card')).toMatchObject({ kind: 'keyed', scope: 'root' })
    expect(before.slots.spec('settings.models.footer')).toMatchObject({ kind: 'list', scope: 'root' })
    // The nav label is a locale-following thunk; owners resolve at read time.
    expect(resolveSlotLabel(entry.options.label)).toBe('模型')
    const injected = (entry.inject as unknown as () => import('../src/client/ModelsSection.tsx').ModelsSectionInjected)()
    expect(injected.t('nav')).toBe('模型')
    expect(injected.t('deleteTitle')).toBe('删除 {provider}？')
    expect(typeof injected.controller.load).toBe('function')
    expect(injected.hooks.snapshot).toBe(injected.controller.store)
    expect(typeof injected.operations.writeSettings).toBe('function')
    const onboarding = before.slots.entries('settings.onboarding')
    expect(onboarding).toHaveLength(2)
    expect(onboarding.find(entry => entry.options.id === 'welcome-notice')).toMatchObject({
      component: WelcomeNotice,
      options: { id: 'welcome-notice', order: -100 },
    })
    const deepSeek = onboarding.find(entry => entry.options.id === 'deepseek-official')!
    expect(deepSeek.component).toBe(DeepSeekOnboardingDialog)
    const analytics = (deepSeek.inject!() as object) as import('../src/client/DeepSeekOnboardingDialog.tsx').DeepSeekOnboardingInjected
    analytics.track?.('api_key_save_click', {})
    const track = vi.fn()
    before.ctx.provide('productAnalytics', { track } as never)
    analytics.track?.('api_key_save_click', {})
    expect(track).toHaveBeenCalledWith('api_key_save_click', {})
    expect(deepSeek.options).toMatchObject({ id: 'deepseek-official', order: 0 })
    const deepSeekInjected = (
      deepSeek.inject as unknown as () => import('../src/client/DeepSeekOnboardingDialog.tsx').DeepSeekOnboardingInjected
    )()
    expect(deepSeekInjected.hooks.models).toBe(injected.controller.store)
    expect(typeof deepSeekInjected.operations.storeCredential).toBe('function')

    const after = await bench()
    await after.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    expect(after.slots.entries('settings.section')).toHaveLength(0)
    expect(after.slots.entries('settings.onboarding')).toHaveLength(0)
    declare(after.slots)
    await Promise.resolve()
    expect(after.slots.entries('settings.section')[0]!.component).toBe(ModelsSection)
    expect(after.slots.entries('settings.onboarding')).toHaveLength(2)
    // The self-inflicted ledger notifications hit the duplicate guard.
    expect(after.slots.entries('settings.section')).toHaveLength(1)
  })

  it('the label thunk follows the active locale without re-registration', async () => {
    const b = await bench()
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    b.locale.setLocale('en')
    expect(resolveSlotLabel(b.slots.entries('settings.section')[0]!.options.label)).toBe('Models')
    const injected = b.slots.entries('settings.section')[0]!.inject as unknown as () => import('../src/client/ModelsSection.tsx').ModelsSectionInjected
    expect(injected().t('deleteTitle')).toBe('Delete {provider}?')
    b.locale.setLocale('zh')
    expect(resolveSlotLabel(b.slots.entries('settings.section')[0]!.options.label)).toBe('模型')
    expect(injected().t('deleteTitle')).toBe('删除 {provider}？')
  })

  it('locale change while the slot is undeclared stays a no-op', async () => {
    const b = await bench()
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    b.locale.setLocale('en')
    expect(b.slots.entries('settings.section')).toHaveLength(0)
    b.locale.setLocale('zh')
  })

  it('re-registers after an HMR collapse re-declares the slot (stale disposer must not block)', async () => {
    const b = await bench()
    const redeclare = declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    expect(b.slots.entries('settings.section')).toHaveLength(1)
    // Declarer unload: the cascade removes our entry while our local
    // disposer variable goes stale.
    redeclare()
    expect(b.slots.entries('settings.section')).toHaveLength(0)
    expect(b.slots.entries('settings.onboarding')).toHaveLength(0)
    declare(b.slots)
    await Promise.resolve()
    expect(b.slots.entries('settings.section')[0]!.component).toBe(ModelsSection)
    expect(b.slots.entries('settings.onboarding')).toHaveLength(2)
    // The locale path also recovers through the same ledger re-check.
    b.locale.setLocale('en')
    expect(resolveSlotLabel(b.slots.entries('settings.section')[0]!.options.label)).toBe('Models')
    b.locale.setLocale('zh')
  })

  it('accepts extension entries under the declared seats and cascades them with the declarer', async () => {
    const b = await bench()
    declare(b.slots)
    const fiber = b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({}))
    await fiber.await()
    // A keyed card extension and a footer entry register through the ordinary
    // ledger once the section's registration declared the seats.
    const disposeCard = b.slots.register(
      { name: 'settings.models.provider-card', key: 'llm-pi-ai' } as never,
      () => null,
    )
    b.slots.register({ name: 'settings.models.footer', id: 'extra', order: 0 } as never, () => null)
    expect(b.slots.entries('settings.models.provider-card')).toHaveLength(1)
    expect(b.slots.entries('settings.models.footer')).toHaveLength(1)
    // Extension-side HMR safety: its own disposer removes the entry.
    disposeCard()
    expect(b.slots.entries('settings.models.provider-card')).toHaveLength(0)
    // Declarer unload cascades whatever extension entries remain.
    await fiber.dispose()
    expect(b.slots.entries('settings.models.footer')).toHaveLength(0)
  })

  const catalog = { default: { provider: 'p', model: 'm' }, groups: [], routableProviders: [], failures: [] }

  async function pluginModels(ready?: { value: ModelCatalog; occupied: string[] }) {
    const mock = RemoteMock.create().load(remoteDefaultResponses)
    const taskRows = ready?.value.auxiliarySlots?.map(task => task.settingsNs) ?? ['auxiliary-model-session-title']
    const namespaces = ['auxiliary-model', ...taskRows].map(ns => ({
      ns, revision: 1, schema: {}, value: {}, applies: 'live' as const, secrets: [], autoGenerate: false,
    }))
    mock.remote.settings.describe.mockResolvedValue(ok({ writable: true, hasDocument: false, namespaces }))
    const { ctx, slots } = await bench(mock)
    onTestFinished(() => ctx.fiber.dispose())
    const source = createSnapshotStore<ModelCatalogState>({
      status: 'loading', value: null, error: null,
    })
    const refreshCatalog = vi.fn<ModelDirectoryResolver['refreshCatalog']>().mockResolvedValue(undefined)
    const pickerGroups = vi.fn<ModelDirectoryResolver['pickerGroups']>(groups => groups)
    const service: Pick<ModelDirectoryResolver, 'catalogState' | 'refreshCatalog' | 'readCatalog' | 'pickerGroups'> = {
      catalogState: source, refreshCatalog, pickerGroups, readCatalog: async () => source.getSnapshot(),
    }
    ctx.provide('modelDirectories', service as ModelDirectoryResolver)
    slots.register({
      name: 'root',
      children: {
        'plugins.bundle.settings': { kind: 'list', scope: 'root' }, 'plugins.item': { kind: 'list', scope: 'root' },
        'settings.section': { kind: 'list', scope: 'root' },
      },
    }, ({ renderSlot }: PropsRenderSlots<'plugins.item' | 'plugins.bundle.settings'>) =>
      renderSlot('plugins.item', { view: 'summary' }))
    if (ready) {
      for (const id of ready.occupied) slots.register({ name: 'plugins.item', id }, () => null)
      source.set({ status: 'ready', error: null, value: ready.value })
    }
    const fiber = ctx.plugin({ inject: [...inject], apply }, syncedConfig({}))
    await fiber.await()
    await ctx.fiber.await()
    const bundle = slots.entries('plugins.bundle.settings')[0]!
    const injected = (bundle.inject as () => {
      reload(): Promise<string | null>
      pickerGroups: ModelDirectoryResolver['pickerGroups']
    })()
    expect(injected).toHaveProperty('hooks.catalog', source)
    return { source, slots, fiber, injected, refreshCatalog, pickerGroups, settings: ctx.configForms.describe(), mock }
  }

  it('uses the shared picker to present provider names, ordering and available levels in plugin settings', async () => {
    const { injected, pickerGroups } = await pluginModels()
    const choices = [{ id: 'local', name: 'Local', models: [
      { id: 'model', name: 'Model', reasoning: { efforts: [{ id: 'off', name: 'Off' }] } },
    ] }]
    expect(injected.pickerGroups(choices)).toEqual(choices)
    expect(pickerGroups).toHaveBeenCalledWith(choices)
  })

  it('recovers the shared catalog and built-in task page from Models retry', async () => {
    const { source, slots, refreshCatalog, settings, mock } = await pluginModels()
    await settings.ensure()
    const namespace = settings.getSnapshot().view!.namespaces[0]!
    source.set({ status: 'error', value: null, error: 'offline' })
    const entry = slots.entries('settings.section')[0]!
    const { controller } = (entry.inject!() as object) as import('../src/client/ModelsSection.tsx').ModelsSectionInjected
    await controller.load()
    expect(controller.store.getSnapshot().auxiliary).toMatchObject({ error: zh.loadFailed })
    expect(slots.entries('plugins.item')).toHaveLength(0)

    const recovered: ModelCatalog = {
      ...catalog, auxiliarySlots: [{
        id: 'session-title', settingsNs: 'auxiliary-model-session-title', label: 'Titles', defaultModel: 'auxiliary', defaultEffort: 'lowest',
      }],
    }
    refreshCatalog.mockImplementationOnce(async () => {
      source.set({ status: 'ready', value: recovered, error: null })
    })
    await expect(controller.reloadAuxiliary()).resolves.toBeNull()
    expect(refreshCatalog).toHaveBeenCalledOnce()
    expect(controller.store.getSnapshot().auxiliary).toEqual({ catalog: recovered, namespace })
    expect(slots.entries('plugins.item')).toHaveLength(1)

    mock.remote.settings.describe.mockResolvedValueOnce(ok({ writable: true, hasDocument: false, namespaces: [namespace] }))
    await settings.ensure({ refresh: true })
    expect(slots.entries('plugins.item')).toHaveLength(0)
    mock.remote.settings.describe.mockResolvedValueOnce({
      ok: false, error: new RemoteError('gateway/internal', 'read failed', {}),
    })
    await expect(controller.reloadAuxiliary()).resolves.toBe(zh.auxiliarySettingsFailed)
    expect(controller.store.getSnapshot().auxiliary).toEqual({ error: zh.auxiliarySettingsFailed })
    await expect(controller.reloadAuxiliary()).resolves.toBeNull()
    expect(controller.store.getSnapshot().auxiliary).toEqual({ catalog: recovered, namespace })
    expect(slots.entries('plugins.item')).toHaveLength(1)
  })

  it('waits for both plugin settings and catalog retries and reports their failures', async () => {
    const { injected, settings, source, refreshCatalog, mock } = await pluginModels()
    const pending = Promise.withResolvers<undefined>()
    refreshCatalog.mockReturnValueOnce(pending.promise)
    const retry = injected.reload()
    await settings.ensure()
    source.set({ value: null, status: 'error', error: 'catalog offline' })
    pending.resolve(undefined)
    await expect(retry).resolves.toBe(zh.loadFailed)
    expect(refreshCatalog).toHaveBeenCalledOnce()
    mock.remote.settings.describe.mockResolvedValueOnce({
      ok: false, error: new RemoteError('gateway/internal', 'read failed', {}),
    })
    await expect(injected.reload()).resolves.toBe(zh.auxiliarySettingsFailed)
    source.set({ value: catalog, status: 'ready', error: null })
    await expect(injected.reload()).resolves.toBeNull()
  })

  it('moves the title controls from the built-in list to the active bundle and removes stale registrations', async () => {
    const { source, slots, fiber } = await pluginModels()
    const task = {
      id: 'session-title', settingsNs: 'auxiliary-model-session-title', label: { en: 'Titles', zh: '标题' }, defaultModel: 'auxiliary', defaultEffort: 'lowest',
    } as const
    const set = (rowId?: string) => {
      const descriptor = rowId === undefined ? task : { ...task, rowId }
      source.set({ status: 'ready', error: null, value: { ...catalog, auxiliarySlots: [descriptor] } })
    }
    expect(slots.entries('plugins.item')).toHaveLength(0)
    set()
    await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(1) })
    const first = slots.entries('plugins.item')[0]!
    expect(resolveSlotLabel(first.options.label)).toBe('标题')
    expect((first.inject as () => object)()).toMatchObject({ taskId: task.id })
    set()
    expect(slots.entries('plugins.item')[0]).toBe(first)
    const renamed = { ...task, label: { en: 'New titles', zh: '新标题' } }
    source.set({ status: 'ready', error: null, value: { ...catalog, auxiliarySlots: [renamed] } })
    expect(resolveSlotLabel(slots.entries('plugins.item')[0]!.options.label)).toBe('新标题')
    const current = slots.entries('plugins.item')[0]
    source.set({ status: 'ready', error: null, value: { ...catalog, auxiliarySlots: [structuredClone(renamed)] } })
    expect(slots.entries('plugins.item')[0]).toBe(current)
    set('optional-session-title-all-prompts')
    await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(0) })
    source.set({ value: null, status: 'idle', error: null })
    expect(slots.entries('plugins.item')).toHaveLength(0)
    set()
    await vi.waitFor(() => { expect(slots.entries('plugins.item')).toHaveLength(1) })
    await fiber.dispose()
    set()
    expect(slots.entries('plugins.item')).toHaveLength(0)
    expect(slots.entries('plugins.bundle.settings')).toHaveLength(0)
  })

  it('isolates occupied plugin ids on initial catalog sync and releases the subscription on unload', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => { report.mockRestore() })
    const occupied = ['shell', 'auxiliary-model:blocked']
    const auxiliarySlots = ['shell', 'blocked', 'after'].map(id => ({
      id, settingsNs: `auxiliary-model-${id}`, label: id, defaultModel: 'auxiliary' as const, defaultEffort: 'lowest' as const,
    }))
    const { source, slots, fiber } = await pluginModels({ occupied, value: { ...catalog, auxiliarySlots } })
    const ids = () => slots.entries('plugins.item').map(entry => entry.options.id)
    expect(ids()).toEqual([...occupied, 'auxiliary-model:shell', 'auxiliary-model:after'])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('blocked'), expect.any(Error))
    await fiber.dispose()
    const read = vi.spyOn(source, 'getSnapshot')
    source.set({ status: 'ready', error: null, value: { ...catalog, auxiliarySlots: auxiliarySlots.slice(1) } })
    expect(read).not.toHaveBeenCalled()
    expect(ids()).toEqual(occupied)
  })

  it('registers the zh/en nav dictionaries and disposes everything with the fiber', async () => {
    const b = await bench()
    declare(b.slots)
    const fiber = b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({}))
    await fiber.await()
    expect(b.locale.bind('settings.models')('nav')).toBe('模型')
    await fiber.dispose()
    expect(b.slots.entries('settings.section')).toHaveLength(0)
    expect(b.slots.entries('settings.onboarding')).toHaveLength(0)
    // The (ns, locale) seats are free again — the dictionary disposers ran.
    expect(() => b.locale.register('settings.models', 'zh', {})).not.toThrow()
    expect(() => b.locale.register('settings.models', 'en', {})).not.toThrow()
  })
})

describe('pushed invalidations', () => {
  it('ignores invalidations before the page ever loaded', async () => {
    const b = await bench()
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    // The fake wire face has no methods: a fetch attempt would throw.
    b.remote.emit('settings/document-updated', ['llm-pi-ai', 1])
    b.remote.emit('credentials/reference-updated', ['OPENAI_API_KEY'])
    b.remote.emit('llm/adapters-updated', [])
    b.ctx.emit('connection/reset')
  })

  it('refreshes a loaded page and skips an idle one', () => {
    const loads: number[] = []
    const controller = {
      store: { getSnapshot: () => ({ status: 'ready' }) },
      load: () => { loads.push(1); return Promise.resolve() },
    }
    refreshIfLoaded(controller as import('../src/client/store.ts').ModelsSettingsStore)
    expect(loads).toHaveLength(1)
    const idle = {
      store: { getSnapshot: () => ({ status: 'idle' }) },
      load: () => { loads.push(2); return Promise.resolve() },
    }
    refreshIfLoaded(idle as import('../src/client/store.ts').ModelsSettingsStore)
    expect(loads).toHaveLength(1)
  })

  it('routes pushed credential invalidation into the shared onboarding join', async () => {
    const b = await bench()
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    const entry = b.slots.entries('settings.onboarding')
      .find(candidate => candidate.options.id === 'deepseek-official')!
    const injected = (
      entry.inject as unknown as
      () => import('../src/client/DeepSeekOnboardingDialog.tsx').DeepSeekOnboardingInjected
    )()
    injected.controller.store.update((state) => { state.status = 'ready' })
    const load = vi.spyOn(injected.controller, 'load').mockResolvedValue()
    b.remote.emit('credentials/reference-updated', ['DEEPSEEK_API_KEY'])
    b.remote.emit('llm/models-updated', ['deepseek-account'])
    b.remote.emit('auxiliary-model/changed', [])
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('welcome state follows the shared mirror across document commits', async () => {
    // The welcome notice derives from its settings scope: a document commit
    // reaches it through the mirror's one refresh, with no routing here.
    const mock = RemoteMock.create().load(remoteDefaultResponses)
    const namespace = {
      ns: WELCOME_NOTICE_SETTINGS_NAMESPACE,
      schema: JSON.parse(JSON.stringify(Schema.object({ [WELCOME_NOTICE_ACK_FIELD]: Schema.string() }).toJSON())) as JsonValue,
      value: {},
      autoGenerate: true, applies: 'live' as const,
      secrets: [],
      revision: 0,
    }
    const document = { writable: true, hasDocument: false, namespaces: [namespace] }
    mock.remote.settings.describe.mockResolvedValue(ok(document))
    const b = await bench(mock)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    const entry = b.slots.entries('settings.onboarding')
      .find(candidate => candidate.options.id === 'welcome-notice')!
    const injected = (
      entry.inject as unknown as
      () => import('../src/client/WelcomeNotice.tsx').WelcomeNoticeInjected
    )()
    await injected.controller.load()
    await vi.waitFor(() => {
      expect(injected.hooks.welcome.getSnapshot()).toMatchObject({ status: 'ready', acknowledged: false })
    })
    mock.remote.settings.describe.mockResolvedValue(ok({
      ...document,
      namespaces: [{ ...namespace, value: { [WELCOME_NOTICE_ACK_FIELD]: WELCOME_NOTICE_VERSION }, revision: 1 }],
    }))
    b.remote.emit('settings/document-updated', ['ui-settings-general', 1])
    await vi.waitFor(() => {
      expect(injected.hooks.welcome.getSnapshot()).toMatchObject({ status: 'ready', acknowledged: true })
    })
  })

  it('joins the refreshed mirror view on a settings invalidation', async () => {
    const mock = RemoteMock.create().load(remoteDefaultResponses)
    const namespace = { ns: 'llm-test', schema: {}, value: {}, autoGenerate: true, applies: 'live' as const, secrets: [], revision: 1 }
    const document = { writable: true, hasDocument: false, namespaces: [namespace] }
    const describe = mock.remote.settings.describe
    describe.mockResolvedValue(ok(document))
    const listProviders = vi.fn(() => Promise.resolve({ ok: true as const, value: [] }))
    const b = await bench(mock, { listProviders })
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({})).await()
    const entry = b.slots.entries('settings.section')
      .find(candidate => candidate.options.id === 'models')!
    const injected = (
      entry.inject as unknown as
      () => import('../src/client/ModelsSection.tsx').ModelsSectionInjected
    )()
    await injected.controller.load()
    expect(injected.hooks.snapshot.getSnapshot().namespaces.get('llm-test')?.revision).toBe(1)

    describe.mockResolvedValue(ok({ ...document, namespaces: [{ ...namespace, revision: 2 }] }))
    b.remote.emit('settings/document-updated', ['llm-test', 2])

    await vi.waitFor(() => {
      expect(injected.hooks.snapshot.getSnapshot().namespaces.get('llm-test')?.revision).toBe(2)
    })
    expect(describe).toHaveBeenCalledTimes(2)
  })
})
