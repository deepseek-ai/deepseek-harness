/**
 * ui-permission browser half on a real cordis Context with fake command/
 * sessions faces: the plugin hangs the /permission popup decoration on the
 * host command; options join the process catalog with the Session's current
 * value; availability requires both sources; a pick submits the /permission line through
 * Session.command and surfaces rejection/unmatched as thrown errors; fiber
 * disposal removes the contribution (HMR safety). The same plugin registers
 * its Settings row and invalidates that row on host settings changes.
 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { remoteDefaultResponses } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/remote-default-responses.ts'
import { RemoteMock } from '@deepseek-ai/dsh-remote-mock'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { CommandDecoration, PopupSelectSpec } from '@deepseek-ai/dsh-client-commands/client'
import { PopupSelectController } from '@deepseek-ai/dsh-client-ui-commands/client'
import type {
  PermissionCatalog, PermissionSelection,
} from '@deepseek-ai/dsh-permission-presets/client'
import {
  PermissionRow, type PermissionRowInjected,
} from '../src/client/PermissionRow.tsx'
import { PermissionSelect } from '../src/client/PermissionSelect.tsx'
import type { PermissionSelectInjected } from '../src/client/PermissionSelect.tsx'
import { apply, inject } from '../src/client/index.ts'
import { accessEn, accessZh } from '../src/client/locales.ts'

const sid = (k: string): SessionId => k as SessionId

const CATALOG: PermissionCatalog = {
  defaultPreset: 'read-only', defaultOptions: [{ value: 'read-only', name: 'read-only' }, { value: 'workspace-write', name: 'workspace-write' }, { value: 'danger-full-access', name: 'danger-full-access' }],
  options: [
    { value: 'read-only', name: 'read-only', description: 'Reads only.' },
    { value: 'workspace-write', name: 'workspace-write' },
    { value: 'danger-full-access', name: 'danger-full-access' },
    {
      value: 'auto',
      name: 'Auto',
      description: 'Run without a sandbox after an experimental model check of each response’s tool calls against your requests.',
    },
  ],
}

async function bench() {
  const ctx = new Context()
  await ctx.use(SlotRegistry)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  const mock = RemoteMock.create().load(remoteDefaultResponses)
  onTestFinished(() => { mock.assertNoUnmatched() })
  let catalog = CATALOG
  let catalogCalls = 0
  let catalogFailure: string | undefined
  const permissionPresets = {
    catalog: () => {
      catalogCalls += 1
      if (catalogFailure !== undefined) {
        return Promise.resolve({
          ok: false as const,
          error: { code: 'gateway/internal', message: catalogFailure },
        })
      }
      return Promise.resolve({ ok: true as const, value: catalog })
    },
  }
  const remote = new TestRemote(ctx, { settings: mock.remote.settings, permissionPresets })
  ctx.provide('connection', {
    generation: {
      getSnapshot: () => ({ id: 1, host: { home: '/host', isLoopback: true } }),
      subscribe: () => () => {},
    },
  } as never)
  ctx.slots.register({
    name: 'root',
    children: {
      'settings.general.group.display.item': { kind: 'list', scope: 'root' },
      'conversation.input.permission': { kind: 'single', scope: 'session' },
    },
  } as never, () => null)
  await ctx.use({ inject: [...settingsInject], apply: settingsApply }).await()
  let decoration: CommandDecoration | undefined
  const dismissed: string[] = []
  // The production dismissal path drives this controller; the plugin's own
  // contract only reaches it through `commandUi.dismiss`.
  const shell = new PopupSelectController<{ sessionId: SessionId }>({
    consume: () => true,
    focusComposer: () => {},
  })
  ctx.provide('commandUi', {
    decorate(c: CommandDecoration) {
      decoration = c
      return () => { decoration = undefined }
    },
    dismiss(name: string) {
      dismissed.push(name)
      if (shell.state.getSnapshot().command === name) shell.dismiss()
    },
  })
  const values = new Map<SessionId, PermissionSelection>()
  const commands: string[] = []
  let commandResult: { ok: boolean; matched?: boolean } = { ok: true, matched: true }
  const session = (id: SessionId) => ({
    projections: {
      faceOf: (key: string) => ({
        getSnapshot: () => (key === 'permissions' ? values.get(id) : undefined),
        subscribe: () => () => {},
      }),
    },
    command: (line: string) => {
      commands.push(line)
      return Promise.resolve(commandResult.ok
        ? { ok: true as const, value: { matched: commandResult.matched ?? true } }
        : { ok: false as const, error: { code: 'gateway/internal', message: 'boom' } })
    },
  })
  ctx.provide('sessions', {
    binding: (id: SessionId) => (values.has(id) ? { sessionId: id, session: session(id) } : undefined),
  })
  const fiber = ctx.use({ inject: [...inject], apply })
  await fiber.await()
  await vi.waitFor(() => { expect(catalogCalls).toBe(1) })
  return {
    ctx, fiber, locale, values, commands, remote, dismissed,
    catalogCalls: () => catalogCalls,
    setCatalog: (value: PermissionCatalog) => {
      catalog = value
      remote.emit('permission-presets/catalog-changed', [])
    },
    setCatalogFailure: (message: string | undefined) => { catalogFailure = message },
    setResult: (r: { ok: boolean; matched?: boolean }) => { commandResult = r },
    decoration: () => decoration,
    shell: () => shell,
    openShell: (): PopupSelectController<{ sessionId: SessionId }> => {
      const ui = decoration!.ui
      if (ui.kind !== 'popupSelect') throw new Error('expected the popupSelect kind')
      shell.open('permission', ui, { sessionId: sid('s1') }, { via: 'enter', token: '/permission' })
      return shell
    },
    popup: (): PopupSelectSpec => {
      const ui = decoration!.ui
      if (ui.kind !== 'popupSelect') throw new Error('expected the popupSelect kind')
      return ui
    },
    permissionRow: () => ctx.slots.entries('settings.general.group.display.item')
      .find(entry => entry.component === PermissionRow),
    permissionSelect: () => ctx.slots.entries('conversation.input.permission')
      .find(entry => entry.component === PermissionSelect),
    /** The values the permission select entry injects for one Session. */
    selectInjected: (sessionId: SessionId): PermissionSelectInjected => {
      const select = ctx.slots.entries('conversation.input.permission').find(entry => entry.component === PermissionSelect)!
      return (select.inject as unknown as (sessionId: SessionId) => PermissionSelectInjected)(sessionId)
    },
  }
}

describe('ui-permission browser plugin', () => {
  it('dismisses stale slash choices on a catalog invalidation and removes that subscription on disposal', async () => {
    const b = await bench()
    const initial = b.dismissed.length
    b.setCatalog({ ...CATALOG, options: CATALOG.options.filter(option => option.value !== 'auto') })
    await vi.waitFor(() => { expect(b.dismissed.slice(initial)).toEqual(['permission']) })
    await b.fiber.dispose()
    b.setCatalog(CATALOG)
    await Promise.resolve()
    expect(b.dismissed.slice(initial)).toEqual(['permission'])
  })

  it('hangs the /permission popup decoration on the host command', async () => {
    const b = await bench()
    const c = b.decoration()!
    expect(c.name).toBe('permission')
    expect(c.ui.kind).toBe('popupSelect')
    const row = b.permissionRow()!
    expect(row.options).toEqual({ id: 'permission', order: 0 })
    const injected = row.inject?.() as PermissionRowInjected | undefined
    expect(injected?.hooks.permission).toBeDefined()
    expect(typeof injected?.load).toBe('function')
    expect(typeof injected?.select).toBe('function')
    await injected!.load()
    await injected!.select('read-only')
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const selectInjected = b.selectInjected(sid('s1'))
    expect(selectInjected?.hooks.permissionCatalog.getSnapshot().value).toEqual(CATALOG)
    expect(selectInjected?.hooks.autoSettingsAvailable.getSnapshot()).toBe(false)
    selectInjected.openAutoSettings()
    selectInjected.skipAutoConfirmation()
    const reviewModel = selectInjected.hooks.reviewModel
    expect(reviewModel.getSnapshot()).toBeUndefined()
    const availability = vi.fn()
    const offAvailability = selectInjected.hooks.autoSettingsAvailable.subscribe(availability)
    const changes = vi.fn()
    const offReviewModel = reviewModel.subscribe(changes)
    const open = vi.fn()
    const model = createSnapshotStore<string | null | undefined>(null)
    const navFiber = b.ctx.plugin({
      apply: (child: Context) => {
        child.provide('autoPermissionSettings', {
          open, reviewModel: model, confirmationSetting: createSnapshotStore(undefined), skipConfirmation: vi.fn(),
        })
      },
    })
    await vi.waitFor(() => { expect(selectInjected.hooks.autoSettingsAvailable.getSnapshot()).toBe(true) })
    expect(reviewModel.getSnapshot()).toBeNull()
    model.set('DeepSeek V4 Flash')
    expect(reviewModel.getSnapshot()).toBe('DeepSeek V4 Flash')
    selectInjected.openAutoSettings()
    expect(open).toHaveBeenCalledOnce()
    await navFiber.dispose()
    expect(selectInjected.hooks.autoSettingsAvailable.getSnapshot()).toBe(false)
    expect(reviewModel.getSnapshot()).toBeUndefined()
    // Presence and model changes both notify; a withdrawn service's model no longer does.
    expect(changes).toHaveBeenCalledTimes(3)
    model.set('Other')
    expect(changes).toHaveBeenCalledTimes(3)
    offReviewModel()
    expect(availability).toHaveBeenCalledTimes(2)
    offAvailability()
    await expect(selectInjected.select('auto')).resolves.toBe(true)
    expect(b.commands).toEqual(['/permission auto'])
    expect(b.catalogCalls()).toBe(1)
  })

  it('availability follows the session projection; options mark the current value active', async () => {
    const b = await bench()
    const c = b.decoration()!
    const proj = { sessionId: sid('s1') }
    expect(c.available(proj)).toBe(false)
    b.values.set(sid('s1'), { currentValue: 'custom' })
    expect(c.available(proj)).toBe(true)
    const options = await b.popup().options(proj, new AbortController().signal)
    expect(options.map(option => option.id)).toEqual(['read-only', 'workspace-write', 'danger-full-access', 'auto'])
    expect(options.every(option => option.active !== true)).toBe(true)
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const again = await b.popup().options(proj, new AbortController().signal)
    expect(again.find(option => option.id === 'workspace-write')?.active).toBe(true)
    expect(again.find(option => option.id === 'read-only')?.detail).toBe('Reads only.')
    expect(again.find(option => option.id === 'auto')?.detail)
      .toBe('Automatically judge whether the agent’s actions are dangerous before they run, without a sandbox.')
    // English built-ins use product labels; other kebab-case names title-case.
    expect(again.map(option => option.label)).toEqual(['Read Only', 'Workspace Write', 'Full access', 'Auto'])
    expect(again.find(option => option.id === 'danger-full-access')?.confirmation).toEqual({
      title: 'Enable Full access?',
      description: accessEn['confirm.description'],
      acknowledgeLabel: 'I understand the risks and want to continue',
      cancelLabel: 'Cancel',
      confirmLabel: 'Enable Full access',
    })
    expect(again.find(option => option.id === 'auto')).toMatchObject({
      badge: 'EXP',
      confirmation: {
        title: 'Enable Auto permission (experimental)?',
        description: accessEn['auto.confirm.description'],
        note: accessEn['auto.confirm.cost'],
        acknowledgeLabel: 'I understand these risks and want to continue',
        cancelLabel: 'Cancel',
        confirmLabel: 'Enable Auto',
      },
    })
    // Without the Auto settings plugin there is no review-model row and no opt-out.
    expect(again.find(option => option.id === 'auto')?.confirmation?.detail).toBeUndefined()
    expect(again.find(option => option.id === 'auto')?.confirmation?.remember).toBeUndefined()
    const open = vi.fn()
    const model = createSnapshotStore<string | null | undefined>(undefined)
    const setting = createSnapshotStore<{ skipped: boolean; writable: boolean } | undefined>({ skipped: false, writable: false })
    const skipConfirmation = vi.fn(() => { setting.set({ skipped: true, writable: true }) })
    const navFiber = b.ctx.plugin({
      apply: (child: Context) => {
        child.provide('autoPermissionSettings', { open, reviewModel: model, confirmationSetting: setting, skipConfirmation })
      },
    })
    await navFiber.await()
    // Unknown settings show no review-model row.
    const unknown = await b.popup().options(proj, new AbortController().signal)
    expect(unknown.find(option => option.id === 'auto')?.confirmation?.detail).toBeUndefined()
    model.set(null)
    const withNav = await b.popup().options(proj, new AbortController().signal)
    const detail = withNav.find(option => option.id === 'auto')?.confirmation?.detail
    expect(detail).toMatchObject({ label: 'Review model:', value: 'Same as conversation', action: { label: 'Open settings' } })
    detail?.action?.onSelect()
    expect(open).toHaveBeenCalledOnce()
    // Read-only settings offer no opt-out.
    expect(withNav.find(option => option.id === 'auto')?.confirmation?.remember).toBeUndefined()
    setting.set({ skipped: false, writable: true })
    model.set('DeepSeek V4 Flash')
    const fixed = await b.popup().options(proj, new AbortController().signal)
    expect(fixed.find(option => option.id === 'auto')?.confirmation?.detail?.value).toBe('DeepSeek V4 Flash')
    // Opting out turns on the Auto settings switch, which removes the Auto gate from both pickers.
    const selectInjected = b.selectInjected(sid('s1'))
    expect(selectInjected.hooks.autoConfirmationSetting.getSnapshot()).toEqual({ skipped: false, writable: true })
    const reminderChanges = vi.fn()
    const offReminder = selectInjected.hooks.autoConfirmationSetting.subscribe(reminderChanges)
    const remember = fixed.find(option => option.id === 'auto')?.confirmation?.remember
    expect(remember?.label).toBe('Don’t remind me next time')
    remember?.onRemember()
    expect(skipConfirmation).toHaveBeenCalledOnce()
    expect(selectInjected.hooks.autoConfirmationSetting.getSnapshot()).toEqual({ skipped: true, writable: true })
    expect(reminderChanges).toHaveBeenCalledOnce()
    offReminder()
    const dismissed = await b.popup().options(proj, new AbortController().signal)
    expect(dismissed.find(option => option.id === 'auto')?.confirmation).toBeUndefined()
    expect(dismissed.find(option => option.id === 'danger-full-access')?.confirmation).toBeDefined()
    selectInjected.skipAutoConfirmation()
    expect(skipConfirmation).toHaveBeenCalledTimes(2)
    await navFiber.dispose()
    b.locale.setLocale('zh')
    const localized = await b.popup().options(proj, new AbortController().signal)
    expect(localized.map(option => option.label)).toEqual(['仅可查看', '工作区内修改', '完全权限', '自动'])
    expect(localized.find(option => option.id === 'danger-full-access')?.confirmation).toEqual({
      title: '确认启用完全权限？',
      description: accessZh['confirm.description'],
      acknowledgeLabel: '我已了解风险，并愿意继续',
      cancelLabel: '取消',
      confirmLabel: '启用完全权限',
    })
    b.setCatalog({ ...CATALOG, options: [
      { value: 'workspace-write', name: 'Project Files' },
      { value: 'danger-full-access', name: 'Operator Mode' },
      { value: 'custom-mode', name: 'custom-mode' },
      { value: '__proto__', name: '__proto__' },
      { value: 'plain', name: 'Ask Every Time' },
    ] })
    let passthrough = await b.popup().options(proj, new AbortController().signal)
    await vi.waitFor(async () => {
      passthrough = await b.popup().options(proj, new AbortController().signal)
      expect(passthrough.map(option => option.label)).toHaveLength(5)
    })
    expect(passthrough.map(option => option.label)).toEqual([
      'Project Files', 'Operator Mode', 'Custom Mode', '__proto__', 'Ask Every Time',
    ])
    // A projection that vanished between availability and open throws.
    await expect(b.popup().options({ sessionId: sid('ghost') }, new AbortController().signal))
      .rejects.toThrow(/not available on this host/)
  })

  it('keeps the picker available after a failed catalog read and recovers on the next open', async () => {
    const b = await bench()
    const c = b.decoration()!
    const proj = { sessionId: sid('s1') }
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    b.setCatalogFailure('catalog read failed')
    b.setCatalog(CATALOG)

    await expect(b.popup().options(proj, new AbortController().signal))
      .rejects.toThrow('catalog read failed')
    // The failed read clears the catalog. The command stays available so the
    // picker keeps its own retry entry, and a later open re-reads the catalog.
    expect(c.available(proj)).toBe(true)

    b.setCatalogFailure(undefined)
    const recovered = await b.popup().options(proj, new AbortController().signal)
    expect(recovered.map(option => option.id))
      .toEqual(['read-only', 'workspace-write', 'danger-full-access', 'auto'])
  })

  it('keeps the open picker and its retry through the real popup shell after a failed read', async () => {
    const b = await bench()
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    b.setCatalogFailure('catalog read failed')
    b.setCatalog(CATALOG)

    const shell = b.openShell()
    await vi.waitFor(() => { expect(shell.state.getSnapshot().status).toBe('failed') })
    const failed = shell.state.getSnapshot()
    expect(failed.open).toBe(true)
    expect(failed.error).toBe('gateway/internal: catalog read failed')

    b.setCatalogFailure(undefined)
    shell.retry()
    await vi.waitFor(() => { expect(shell.state.getSnapshot().status).toBe('ready') })
    expect(shell.state.getSnapshot().options.map(option => option.id))
      .toEqual(['read-only', 'workspace-write', 'danger-full-access', 'auto'])
  })

  it('closes an open picker only when the catalog is invalidated', async () => {
    const b = await bench()
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const shell = b.openShell()
    await vi.waitFor(() => { expect(shell.state.getSnapshot().status).toBe('ready') })

    b.setCatalog({ ...CATALOG, options: CATALOG.options.filter(option => option.value !== 'auto') })
    await vi.waitFor(() => { expect(shell.state.getSnapshot().open).toBe(false) })
  })

  it('localizes the Auto description instead of displaying host English copy', async () => {
    const b = await bench()
    b.ctx.locale.setLocale('zh')
    const proj = { sessionId: sid('s1') }
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const options = await b.popup().options(proj, new AbortController().signal)
    expect(options.find(option => option.id === 'auto')?.detail)
      .toBe('无沙箱运行，操作执行前由模型自动判断是否危险。')
  })

  it('a pick submits the /permission line; rejection and unmatched throw', async () => {
    const b = await bench()
    const proj = { sessionId: sid('s1') }
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    await b.popup().onSelect({ id: 'danger-full-access', label: 'danger-full-access' }, proj)
    expect(b.commands).toEqual(['/permission danger-full-access'])
    b.setResult({ ok: false })
    await expect(b.popup().onSelect({ id: 'read-only', label: 'read-only' }, proj)).rejects.toThrow(/permission switch failed/)
    b.setResult({ ok: true, matched: false })
    await expect(b.popup().onSelect({ id: 'read-only', label: 'read-only' }, proj)).rejects.toThrow(/no \/permission command/)
    // An unmaterialized session throws before any submit.
    await expect(b.popup().onSelect({ id: 'read-only', label: 'read-only' }, { sessionId: sid('ghost') }))
      .rejects.toThrow(/not materialized/)
  })

  it('disposal removes the decoration (HMR safety)', async () => {
    const b = await bench()
    expect(b.decoration()).toBeDefined()
    b.remote.emit('settings/document-updated', ['another', 1])
    b.remote.emit('settings/document-updated', ['permission', 1])
    await b.fiber.dispose()
    expect(b.decoration()).toBeUndefined()
    expect(b.permissionRow()).toBeUndefined()
    expect(b.permissionSelect()).toBeUndefined()
  })
})
