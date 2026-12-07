// @vitest-environment jsdom
/** New file preview registration lifetimes through the production document, settings, and Slot registries. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ShortcutFixedCommand } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SyncedConfigRef } from '@deepseek-ai/dsh-client-config/types'
import { apply as applyCode } from '../src/client/code/index.ts'
import { CodeBody } from '../src/client/code/CodeBody.tsx'
import { apply } from '../src/client/source/index.ts'
import { SourceBody } from '../src/client/source/SourceBody.tsx'
import type { SourceInjected } from '../src/client/source/SourceBody.tsx'
import { SettingsRow } from '../src/client/source/SettingsRow.tsx'
import type { NewFilePreviewSettings, SettingsRowInjected } from '../src/client/source/SettingsRow.tsx'
import { DocumentPreviewRegistry } from '../src/client/document/registry.ts'
import { documentTabInfoFactory } from '../src/client/document/contract.ts'

const CODE_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
const SLOT = 'sidebar.right.tab.document'
const ROW = 'settings.general.group.display.item'
const code = { inject: ['slots', 'locale', 'documentPreviews'], apply: applyCode }
let runtime: SlotTestRuntime | undefined

afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
})

/** The synced field and a Settings form whose accepted writes the Host syncs back into that field. */
function settingsForm(initial: boolean | undefined) {
  const synced = createSnapshotStore<boolean | undefined>(initial, { flush: 'sync' })
  const newFilePreview: SyncedConfigRef<boolean | undefined> = {
    get: () => synced.getSnapshot(), getSnapshot: () => synced.getSnapshot(), subscribe: listener => synced.subscribe(listener),
  }
  const store = createSnapshotStore<ConfigFormSnapshot<NewFilePreviewSettings>>({
    status: 'loading', value: undefined, base: {}, user: {}, revision: 0, writable: true,
  }, { flush: 'sync' })
  const set = vi.fn(async (_field: string, value: boolean) => {
    store.set({ ...store.getSnapshot(), status: 'ready', value: { newFilePreview: value } })
    synced.set(value)
    return true
  })
  const form = { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener), set }
  const service = {
    get: vi.fn(() => form),
    whileServed: vi.fn((namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void) =>
      register(new Set(namespaces))),
  }
  return { form, service, newFilePreview, sync: (value: boolean | undefined) => { synced.set(value) } }
}

async function boot(initial?: boolean) {
  const rt = await SlotTestRuntime.create()
  runtime = rt
  const locale = new LocaleRuntime(rt.ctx)
  rt.ctx.provide('locale', locale)
  rt.slots.installLocale(locale)
  const previews = new DocumentPreviewRegistry()
  rt.ctx.provide('documentPreviews', previews)
  const settings = settingsForm(initial)
  rt.ctx.provide('configForms', settings.service)
  const declare = () => rt.declare({
    [SLOT]: { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: documentTabInfoFactory } } },
    [ROW]: { kind: 'list', scope: 'root' },
  })
  const plugin = {
    inject: ['slots', 'locale', 'documentPreviews', 'configForms'],
    apply: (ctx: Parameters<typeof apply>[0]) => { apply(ctx, settings.newFilePreview) },
  }
  const enable = (enabled: boolean) => { act(() => { settings.sync(enabled) }) }
  /** The component rendered for the Code renderer's key after shadowing. */
  const codeBody = () => rt.slots.entriesOfSlot(SLOT).find(entry => entry.options.key === CODE_ID)?.component
  return { rt, locale, previews, settings, declare, enable, plugin, codeBody }
}

function bodyFace(rt: SlotTestRuntime): SourceInjected {
  const entry = rt.slots.entries(SLOT).find(item => item.component === SourceBody)
  if (entry?.inject === undefined) throw new Error('new file preview body registered no inject face')
  return entry.inject() as SourceInjected & Record<string, unknown>
}

function stubShortcuts(rt: SlotTestRuntime, modifier: 'meta' | 'control') {
  const disposeFixed = vi.fn()
  const registerFixed = vi.fn((_command: ShortcutFixedCommand) => disposeFixed)
  const describeBinding = vi.fn((_binding: unknown) => ({
    binding: { code: 'KeyF', modifiers: [modifier] }, keys: modifier === 'meta' ? ['⌘', 'F'] : ['Ctrl', 'F'], issue: null, conflicts: [],
  }))
  rt.ctx.provide('shortcuts', { registerFixed, describeBinding } as never)
  return { registerFixed, describeBinding, disposeFixed }
}

describe('new file preview registration', () => {
  it('registers its settings row and keeps the Code body until the setting is on', async () => {
    const h = await boot()
    const shortcuts = stubShortcuts(h.rt, 'meta')
    await h.declare()
    await h.rt.mount(code)
    await h.rt.mount(h.plugin)
    expect(h.settings.service.get).toHaveBeenCalledWith('ui-sidebar-documentpreview')
    expect(h.settings.service.whileServed).toHaveBeenCalledWith(['ui-sidebar-documentpreview'], expect.any(Function))
    expect(h.rt.slots.entries(ROW)).toMatchObject([{ options: { id: 'new-file-preview', order: 35 }, locale: 'sidebarSourcePreview', component: SettingsRow }])
    expect(h.codeBody()).toBe(CodeBody)
    expect(shortcuts.registerFixed).not.toHaveBeenCalled()

    const row = h.rt.slots.entries(ROW)[0]!.inject!() as SettingsRowInjected & Record<string, unknown>
    expect(row.hooks.newFilePreview).toBe(h.settings.form)
    await act(async () => { expect(await row.setEnabled(true)).toBe(true) })
    expect(h.settings.form.set).toHaveBeenCalledWith('newFilePreview', true)
    expect(h.codeBody()).toBe(SourceBody)
  })

  it('replaces only the Code body while on, keeps its metadata, and restores it when turned off', async () => {
    const h = await boot(false)
    const shortcuts = stubShortcuts(h.rt, 'meta')
    await h.declare()
    await h.rt.mount(code)
    await h.rt.mount(h.plugin)
    const metadata = h.previews.getSnapshot()
    h.enable(true)
    expect(h.codeBody()).toBe(SourceBody)
    expect(h.rt.slots.entries(SLOT).find(entry => entry.component === SourceBody)).toMatchObject({
      options: { key: CODE_ID, priority: -1 }, locale: 'sidebarSourcePreview',
    })
    expect(h.previews.getSnapshot()).toBe(metadata)
    expect(h.previews.candidates('main.ts').map(item => item.id)).toEqual([CODE_ID])

    expect(shortcuts.describeBinding).toHaveBeenCalledWith({ code: 'KeyF', modifiers: ['primary'] })
    const command = shortcuts.registerFixed.mock.calls[0]![0]
    expect(command).toMatchObject({
      id: 'documentPreview.source.find', keys: ['⌘', 'F'], bindings: [{ code: 'KeyF', modifiers: ['primary'] }], group: 'application',
    })
    await act(async () => { h.locale.setLocale('en') })
    expect(command.label()).toBe('Find in file')
    const injected = bodyFace(h.rt)
    expect(injected.hooks.findShortcut.getSnapshot()).toEqual({ keys: ['⌘', 'F'], modifier: 'meta' })

    h.enable(false)
    expect(h.codeBody()).toBe(CodeBody)
    expect(shortcuts.disposeFixed).toHaveBeenCalledOnce()
    expect(injected.hooks.findShortcut.getSnapshot()).toBeUndefined()
    h.enable(false)
    expect(shortcuts.registerFixed).toHaveBeenCalledOnce()
  })

  it('publishes a Control find shortcut on platforms without Command', async () => {
    const h = await boot(true)
    stubShortcuts(h.rt, 'control')
    await h.declare()
    await h.rt.mount(h.plugin)
    expect(bodyFace(h.rt).hooks.findShortcut.getSnapshot()).toEqual({ keys: ['Ctrl', 'F'], modifier: 'control' })
  })

  it('keeps one find shortcut through a quick off and on, and registers it once the keyboard registry arrives', async () => {
    const h = await boot(true)
    await h.declare()
    await h.rt.mount(code)
    await h.rt.mount(h.plugin)
    expect(bodyFace(h.rt).hooks.findShortcut.getSnapshot()).toBeUndefined()
    const shortcuts = stubShortcuts(h.rt, 'meta')
    await act(async () => {})
    expect(shortcuts.registerFixed).toHaveBeenCalledOnce()
    await act(async () => {
      h.settings.sync(false)
      h.settings.sync(true)
    })
    expect(shortcuts.registerFixed).toHaveBeenCalledTimes(2)
    expect(shortcuts.disposeFixed).toHaveBeenCalledOnce()
    expect(bodyFace(h.rt).hooks.findShortcut.getSnapshot()).toEqual({ keys: ['⌘', 'F'], modifier: 'meta' })
  })

  it('removes locale, row, body, and shortcut on disposal and returns the Code body', async () => {
    const h = await boot(true)
    const shortcuts = stubShortcuts(h.rt, 'meta')
    await h.declare()
    await h.rt.mount(code)
    const feature = await h.rt.mount(h.plugin)
    await act(async () => { h.locale.setLocale('zh') })
    expect(h.locale.bind('sidebarSourcePreview')('settings.title')).toBe('启用新版文件预览')
    expect(h.codeBody()).toBe(SourceBody)
    await feature.dispose()
    expect(h.codeBody()).toBe(CodeBody)
    expect(h.rt.slots.entries(ROW)).toEqual([])
    expect(shortcuts.disposeFixed).toHaveBeenCalledOnce()
    expect(h.locale.bind('sidebarSourcePreview')('settings.title')).toBe('settings.title')
  })

  it('remounts the replacement body after the document owner redeclares its slot', async () => {
    const h = await boot(true)
    await h.declare()
    await h.rt.mount(code)
    await h.rt.mount(h.plugin)
    await act(async () => { h.rt.root.release() })
    expect(h.rt.slots.entries(SLOT)).toEqual([])
    await h.declare()
    expect(h.codeBody()).toBe(SourceBody)
  })
})
