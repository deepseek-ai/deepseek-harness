/** The browser half registers every contribution on existing extension points and withdraws them with its fiber. */
import { Context } from '@deepseek-ai/cordis'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-remotes/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import type { AutoReviewSettings, ReviewSettingsInjected } from '../src/client/ReviewSettings.tsx'

const PACKAGE = '@deepseek-ai/dsh-experimental-auto-review'
const CATALOG: ModelCatalog = { default: { provider: 'p', model: 'm' }, routableProviders: [], groups: [], failures: [] }

/** Narrow an injected face after checking the members the test calls. */
function assertFace<T extends object>(value: object, members: readonly (keyof T & string)[]): asserts value is T {
  for (const member of members) expect(member in value).toBe(true)
}

async function fixture() {
  const ctx = new Context()
  const handlers = new Map<string, () => void>()
  const modelCatalog = vi.fn(async () => ({ ok: true as const, value: CATALOG }))
  const session = { modelCatalog }
  ctx.provide('remote', {
    session,
    $on: (name: string, listener: () => void) => {
      handlers.set(name, listener)
      return () => { handlers.delete(name) }
    },
  } as never)
  ctx.provide('remote.session', session as never)
  const form = stubConfigForm<AutoReviewSettings>()
  let release: (() => void) | undefined
  ctx.provide('configForms', {
    get: (entry: string) => {
      expect(entry).toBe('auto-review')
      return form.scope
    },
    whileServed: (namespaces: readonly string[], register: () => () => void) => {
      expect(namespaces).toEqual(['auto-review'])
      release = register()
      return () => { release?.() }
    },
  } as never)
  const openTab = vi.fn()
  const registerTab = vi.fn(() => () => {})
  ctx.provide('sidebarRight', { openTab } as never)
  ctx.provide('sidebarRightTabs', { register: registerTab } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'tool.call.annotation': { kind: 'list', scope: 'session', inline: true },
    'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
    'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  return { ctx, handlers, modelCatalog, form, openTab, registerTab }
}

it('registers only the tool mark and settings, without a sidebar tab or header entry, then withdraws them', async () => {
  const f = await fixture()
  try {
    const fiber = f.ctx.plugin({ inject: [...inject], apply })
    await fiber
    expect(f.ctx.slots.entries('tool.call.annotation')).toHaveLength(1)
    expect(f.ctx.slots.entries('sidebar.right.pane.tab')).toHaveLength(0)
    expect(f.ctx.slots.entries('conversation.session.header.utilities')).toHaveLength(0)
    expect(f.registerTab).not.toHaveBeenCalled()
    expect(f.openTab).not.toHaveBeenCalled()

    const settingsEntry = f.ctx.slots.entries('plugins.bundle.config')[0]!
    expect(settingsEntry.options.key).toBe(PACKAGE)
    const settings = settingsEntry.inject!()
    assertFace<ReviewSettingsInjected>(settings, ['save', 'retryCatalog', 'hooks'])
    expect(await settings.save({ field: 'safeCalls', value: false })).toBe(true)
    expect(f.form.set).toHaveBeenCalledWith('safeCalls', false)
    f.form.set.mockRejectedValueOnce(new Error('transport closed'))
    expect(await settings.save({ field: 'omitToolResults', value: true })).toBe(false)

    const off = settings.hooks.catalog.subscribe(() => {})
    await vi.waitFor(() => { expect(settings.hooks.catalog.getSnapshot().status).toBe('ready') })
    settings.retryCatalog()
    // Every event the conversation model picker reloads on reloads this catalog too.
    const events = ['llm/adapters-updated', 'llm/models-updated', 'settings/document-updated', 'credentials/record-updated', 'credentials/reference-updated']
    for (const event of events) f.handlers.get(event)!()
    f.ctx.emit('connection/reset' as never)
    await vi.waitFor(() => { expect(f.modelCatalog).toHaveBeenCalledTimes(3 + events.length) })
    off()

    expect(f.ctx.get('autoPermissionSettings')).toBeUndefined()
    const openBundle = vi.fn()
    const navFiber = f.ctx.plugin({ apply: (child: Context) => { child.provide('pluginNavigation', { openBundle, openList: vi.fn() }) } })
    await vi.waitFor(() => { expect(f.ctx.get('autoPermissionSettings')).toBeDefined() })
    f.ctx.autoPermissionSettings.open()
    expect(openBundle).toHaveBeenCalledExactlyOnceWith(PACKAGE)
    // The stub form reports no ready settings, so the review model and the reminder choice are unknown.
    const service = f.ctx.autoPermissionSettings
    expect(service.reviewModel.getSnapshot()).toBeUndefined()
    expect(service.confirmationSetting.getSnapshot()).toBeUndefined()
    const skippedChanges = vi.fn()
    const offSkipped = service.confirmationSetting.subscribe(skippedChanges)
    f.form.publish({ status: 'ready', value: { skipConfirmation: false } as AutoReviewSettings, writable: true })
    expect(service.confirmationSetting.getSnapshot()).toEqual({ skipped: false, writable: true })
    expect(skippedChanges).toHaveBeenCalledOnce()
    offSkipped()
    service.skipConfirmation()
    expect(f.form.set).toHaveBeenLastCalledWith('skipConfirmation', true)
    await navFiber.dispose()
    expect(f.ctx.get('autoPermissionSettings')).toBeUndefined()

    await fiber.dispose()
    for (const name of ['tool.call.annotation', 'sidebar.right.pane.tab', 'conversation.session.header.utilities', 'plugins.bundle.config'] as const) {
      expect(f.ctx.slots.entries(name)).toHaveLength(0)
    }
    expect(f.handlers.size).toBe(0)
  } finally { await f.ctx.fiber.dispose() }
})
