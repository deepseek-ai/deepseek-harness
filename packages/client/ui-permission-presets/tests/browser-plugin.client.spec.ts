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
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { remoteDefaultResponses } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/remote-default-responses.ts'
import { ok, RemoteMock, type RemoteTable } from '@deepseek-ai/dsh-remote-mock'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { CommandDecoration, PopupSelectSpec } from '@deepseek-ai/dsh-client-commands/client'
import { PopupSelectController } from '@deepseek-ai/dsh-client-ui-commands/client'
import type {
  PermissionCatalog, PermissionSelection,
} from '@deepseek-ai/dsh-permission-presets/client'
import {
  PermissionConfirmationHost, type PermissionConfirmationHostInjected,
} from '../src/client/PermissionConfirmationHost.tsx'
import {
  PermissionRow, type PermissionRowInjected,
} from '../src/client/PermissionRow.tsx'
import { PermissionSelect } from '../src/client/PermissionSelect.tsx'
import type { PermissionSelectInjected } from '../src/client/PermissionSelect.tsx'
import { apply, inject } from '../src/client/index.ts'
import { resolveModeConfirmation, resolveModePresentation } from '../src/client/registry.ts'
import { accessEn, accessZh } from '../src/client/locales.ts'

const sid = (k: string): SessionId => k as SessionId

const CATALOG: PermissionCatalog = {
  defaultPreset: 'read-only',
  defaultOptions: [
    { value: 'read-only', name: 'read-only' },
    { value: 'workspace-write', name: 'workspace-write' },
    { value: 'danger-full-access', name: 'danger-full-access' },
    { value: 'auto', name: 'Auto review', requiresConfirmation: true },
  ],
  options: [
    { value: 'read-only', name: 'read-only', description: 'Reads only.' },
    { value: 'workspace-write', name: 'workspace-write' },
    { value: 'danger-full-access', name: 'danger-full-access' },
    {
      value: 'auto',
      name: 'Auto review',
      description: 'Run without a sandbox after an experimental same-model review of every native tool call and PTC inner call.',
      requiresConfirmation: true,
    },
  ],
}
const BUILT_IN_IDS = ['read-only', 'workspace-write', 'danger-full-access']
const DECLINED = { confirmed: false, remember: false }

async function bench(unary: RemoteTable['unary'] = {}) {
  const ctx = new Context()
  await ctx.use(SlotRegistry)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  const mock = RemoteMock.create().load(remoteDefaultResponses).load({ unary })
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
  const generation = createSnapshotStore<{ id: number; host: { home: string; isLoopback: boolean } } | undefined>({
    id: 1,
    host: { home: '/host', isLoopback: true },
  })
  ctx.provide('connection', { generation } as never)
  ctx.slots.register({
    name: 'root',
    children: {
      'shell.overlay': { kind: 'list', scope: 'root' },
      'settings.general.group.display.item': { kind: 'list', scope: 'root' },
      'conversation.input.permission': { kind: 'single', scope: 'session' },
    },
  } as never, () => null)
  await ctx.use({ inject: [...settingsInject], apply: settingsApply }).await()
  let decoration: CommandDecoration | undefined
  const dismissed: string[] = []
  const consumed = vi.fn(() => true)
  // The production dismissal path drives this controller; the plugin's own
  // contract only reaches it through `commandUi.dismiss`.
  const shell = new PopupSelectController<{ sessionId: SessionId }>({
    consume: consumed,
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
    ctx, fiber, locale, mock, values, commands, remote, dismissed, consumed,
    disconnect: () => { generation.set(undefined) },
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
    confirmationHost: () => ctx.slots.entries('shell.overlay')
      .find(entry => entry.component === PermissionConfirmationHost),
    registerAuto: () => {
      const stopDict = locale.register('test.auto' as never, {
        en: {
          label: 'Auto review',
          description: 'Run without a sandbox after an experimental same-model review of every native tool call and PTC inner call.',
          title: 'Enable Auto review (experimental)?',
        },
        zh: {
          label: '自动审查',
          description: '无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。',
          title: '确认启用自动审查（实验）？',
        },
      } as never)
      const tAuto = locale.bind('test.auto' as never) as (key: string) => string
      const stopMode = ctx.permissionModes.register('auto', () => ({
        label: tAuto('label'),
        badge: 'EXP',
        description: tAuto('description'),
        confirmation: {
          title: tAuto('title'),
          description: 'Auto review runs without a sandbox.',
          acknowledgeLabel: 'I understand these risks and want to continue',
          confirmLabel: 'Enable Auto review',
        },
      }))
      return () => { stopMode(); stopDict() }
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
    // Unloading closes open pickers once more; later catalog changes reach no subscription.
    expect(b.dismissed.slice(initial)).toEqual(['permission', 'permission'])
    b.setCatalog(CATALOG)
    await Promise.resolve()
    expect(b.dismissed.slice(initial)).toEqual(['permission', 'permission'])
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
    const select = b.permissionSelect()!
    const injectSelect = select.inject as unknown as (sessionId: SessionId) => PermissionSelectInjected
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const selectInjected = injectSelect(sid('s1'))
    expect(selectInjected?.hooks.permissionCatalog.getSnapshot().value).toEqual(CATALOG)
    selectInjected.ensureSettings()
    await expect(selectInjected.select('auto')).resolves.toBe(true)
    expect(b.commands).toEqual(['/permission auto'])
    expect(b.catalogCalls()).toBe(1)
    const host = b.confirmationHost()!
    expect(host.options).toEqual({ id: 'permission-confirmation' })
    const hostInjected = host.inject?.() as PermissionConfirmationHostInjected | undefined
    expect(hostInjected?.hooks.pendingConfirmation.getSnapshot()).toBeNull()
    const pending = () => hostInjected?.hooks.pendingConfirmation.getSnapshot()
    const askedSession = selectInjected.confirm('danger-full-access')
    expect(pending()?.request).toEqual({ preset: 'danger-full-access', target: 'session', sessionId: sid('s1') })
    // Another Session's picker and the settings row leave this Session's dialog open.
    injectSelect(sid('s2')).cancelConfirmation()
    injected!.cancelConfirmation()
    expect(pending()).not.toBeNull()
    selectInjected.cancelConfirmation()
    await expect(askedSession).resolves.toBe(false)
    expect(pending()).toBeNull()

    const askedDefault = injected!.confirm('danger-full-access')
    expect(pending()?.request).toEqual({ preset: 'danger-full-access', target: 'default' })
    selectInjected.cancelConfirmation()
    expect(pending()).not.toBeNull()
    injected!.cancelConfirmation()
    await expect(askedDefault).resolves.toEqual(DECLINED)
  })

  it('availability follows the session projection; options resolve through permissionModes', async () => {
    const b = await bench()
    const c = b.decoration()!
    const proj = { sessionId: sid('s1') }
    expect(c.available(proj)).toBe(false)
    b.values.set(sid('s1'), { currentValue: 'custom' })
    expect(c.available(proj)).toBe(true)
    // Without the Auto browser plugin there is no warning to show, so the popup leaves Auto out.
    const unregistered = await b.popup().options(proj, new AbortController().signal)
    expect(unregistered.map(option => option.id)).toEqual(BUILT_IN_IDS)

    const unregisterAuto = b.registerAuto()
    const options = await b.popup().options(proj, new AbortController().signal)
    expect(options.map(option => option.id)).toEqual(['read-only', 'workspace-write', 'danger-full-access', 'auto'])
    expect(options.every(option => option.active !== true)).toBe(true)
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const again = await b.popup().options(proj, new AbortController().signal)
    expect(again.find(option => option.id === 'workspace-write')?.active).toBe(true)
    expect(again.find(option => option.id === 'read-only')?.detail).toBe('Reads only.')
    expect(again.find(option => option.id === 'auto')?.detail)
      .toBe('Run without a sandbox after an experimental same-model review of every native tool call and PTC inner call.')
    expect(again.map(option => option.label)).toEqual(['Read Only', 'Workspace Write', 'Full access', 'Auto review'])
    expect(again.find(option => option.id === 'auto')?.badge).toBe('EXP')
    // Confirmation is handled by the shared overlay host rather than ui-commands SelectConfirmation.
    expect(again.every(option => option.confirmation === undefined)).toBe(true)

    const presentation = (value: string, description?: string) => resolveModePresentation(
      b.ctx.permissionModes.store.getSnapshot(),
      { value, name: value, ...(description === undefined ? {} : { description }) },
    )
    const fullAccessConfirmation = () => resolveModeConfirmation(
      b.ctx.permissionModes.store.getSnapshot(),
      { value: 'danger-full-access', name: 'danger-full-access' },
      'session',
    )
    expect(presentation('read-only').label).toBe('Read Only')
    expect(presentation('workspace-write', 'Workspace only.').description).toBe('Workspace only.')
    expect(presentation('danger-full-access', 'Full access.').description).toBe('Full access.')
    expect(fullAccessConfirmation()).toEqual({
      title: 'Enable Full access?',
      description: accessEn['confirm.description'],
      acknowledgeLabel: 'I understand the risks and want to continue',
      cancelLabel: 'Cancel',
      confirmLabel: 'Enable Full access',
    })
    b.locale.setLocale('zh')
    const localized = await b.popup().options(proj, new AbortController().signal)
    expect(localized.map(option => option.label)).toEqual(['仅可查看', '工作区内修改', '完全权限', '自动审查'])
    expect(presentation('read-only').label).toBe('仅可查看')
    expect(presentation('workspace-write').label).toBe('工作区内修改')
    expect(fullAccessConfirmation()).toEqual({
      title: '确认启用完全权限？',
      description: accessZh['confirm.description'],
      acknowledgeLabel: '我已了解风险，并愿意继续',
      cancelLabel: '取消',
      confirmLabel: '启用完全权限',
    })
    unregisterAuto()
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
    expect(recovered.map(option => option.id)).toEqual(BUILT_IN_IDS)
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
    expect(shell.state.getSnapshot().options.map(option => option.id)).toEqual(BUILT_IN_IDS)
  })

  it('closes an open picker only when the catalog is invalidated', async () => {
    const b = await bench()
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const shell = b.openShell()
    await vi.waitFor(() => { expect(shell.state.getSnapshot().status).toBe('ready') })

    b.setCatalog({ ...CATALOG, options: CATALOG.options.filter(option => option.value !== 'auto') })
    await vi.waitFor(() => { expect(shell.state.getSnapshot().open).toBe(false) })
  })

  it('localizes a registered Auto description instead of displaying host English copy', async () => {
    const b = await bench()
    b.registerAuto()
    b.ctx.locale.setLocale('zh')
    const proj = { sessionId: sid('s1') }
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const options = await b.popup().options(proj, new AbortController().signal)
    expect(options.find(option => option.id === 'auto')?.detail)
      .toBe('无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。')
  })

  it('gates /permission through the confirmation host, preserves drafts on cancel/error, and clears on drop or disconnect', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const b = await bench()
      const proj = { sessionId: sid('s1') }
      b.values.set(sid('s1'), { currentValue: 'workspace-write' })
      const host = b.confirmationHost()!.inject?.() as PermissionConfirmationHostInjected | undefined
      if (host === undefined) throw new Error('expected confirmation host face')

      // Open the real popup shell and pick a gated preset (Full access = index 2).
      const shell = b.openShell()
      await vi.waitFor(() => { expect(shell.state.getSnapshot().status).toBe('ready') })

      // Cancel returns to the open picker without consuming the draft or submitting.
      const cancelledPick = shell.select(2)
      expect(host.hooks.pendingConfirmation.getSnapshot()?.request.preset).toBe('danger-full-access')
      expect(b.consumed).not.toHaveBeenCalled()
      host.cancel()
      await cancelledPick
      expect(shell.state.getSnapshot()).toMatchObject({ open: true, confirming: null, error: null })
      expect(b.commands).toEqual([])
      expect(b.consumed).not.toHaveBeenCalled()

      // Confirm then fail submit: keeps picker open with visible error and unconsumed draft.
      b.setResult({ ok: false })
      const failedPick = shell.select(2)
      expect(host.hooks.pendingConfirmation.getSnapshot()?.request.preset).toBe('danger-full-access')
      host.confirm(false)
      await failedPick
      expect(shell.state.getSnapshot()).toMatchObject({ open: true, confirming: null, submitting: false })
      expect(shell.state.getSnapshot().error).toMatch(/permission switch failed/)
      expect(b.consumed).not.toHaveBeenCalled()

      // Confirm and succeed: submits command, consumes draft, and closes shell.
      b.setResult({ ok: true, matched: true })
      const succeededPick = shell.select(2)
      host.confirm(false)
      await succeededPick
      expect(b.commands).toEqual(['/permission danger-full-access', '/permission danger-full-access'])
      expect(b.consumed).toHaveBeenCalledOnce()
      expect(shell.state.getSnapshot().open).toBe(false)

      // Re-selecting the active preset needs no decision; an ungated preset is approved without a dialog.
      b.values.set(sid('s1'), { currentValue: 'danger-full-access' })
      const popupSpec = b.popup()
      const signal = () => new AbortController().signal
      expect(popupSpec.confirm?.({ id: 'danger-full-access', label: 'danger-full-access' }, proj, signal())).toBe(true)
      expect(await popupSpec.confirm?.({ id: 'read-only', label: 'read-only' }, proj, signal())).toBe(true)
      expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()
      // Auto has no registered warning here, so the Host's required acknowledgement cannot be given.
      expect(await popupSpec.confirm?.({ id: 'auto', label: 'auto' }, proj, signal())).toBe(false)
      expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()

      // An already-aborted signal declines and leaves no pending confirmation behind.
      b.values.set(sid('s1'), { currentValue: 'workspace-write' })
      const aborted = new AbortController()
      aborted.abort()
      expect(await popupSpec.confirm?.({ id: 'danger-full-access', label: 'danger-full-access' }, proj, aborted.signal)).toBe(false)
      expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()

      // Catalog invalidation while a slash confirmation is open closes both picker and modal without consuming draft.
      b.registerAuto()
      const shell2 = b.openShell()
      await vi.waitFor(() => { expect(shell2.state.getSnapshot().status).toBe('ready') })
      const invalidatedPick = shell2.select(3) // auto
      expect(host.hooks.pendingConfirmation.getSnapshot()?.request.preset).toBe('auto')
      b.setCatalog({ ...CATALOG, options: CATALOG.options.filter(option => option.value !== 'auto') })
      await invalidatedPick
      expect(shell2.state.getSnapshot().open).toBe(false)
      expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()
      expect(b.consumed).toHaveBeenCalledOnce()

      // Dropping a session or default preset from the catalog declines the matching open confirmation.
      const selectInjected = b.permissionSelect()!.inject?.(sid('s1') as never) as PermissionSelectInjected | undefined
      if (selectInjected === undefined) throw new Error('expected permission select face')
      const offered = (list: 'options' | 'defaultOptions') =>
        selectInjected.hooks.permissionCatalog.getSnapshot().value?.[list].some(option => option.value === 'auto')
      b.setCatalog(CATALOG)
      await vi.waitFor(() => { expect(offered('options')).toBe(true) })
      const droppedSession = selectInjected.confirm('auto')
      expect(host.hooks.pendingConfirmation.getSnapshot()?.request.preset).toBe('auto')
      b.setCatalog({ ...CATALOG, options: CATALOG.options.filter(option => option.value !== 'auto') })
      await expect(droppedSession).resolves.toBe(false)
      expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()
      const rowInjected = b.permissionRow()!.inject?.() as PermissionRowInjected | undefined
      if (rowInjected === undefined) throw new Error('expected permission row face')
      await vi.waitFor(() => { expect(offered('options')).toBe(false) })
      const droppedDefault = rowInjected.confirm('auto')
      expect(host.hooks.pendingConfirmation.getSnapshot()?.request).toEqual({ preset: 'auto', target: 'default' })
      b.setCatalog({ ...CATALOG, defaultOptions: CATALOG.defaultOptions.filter(option => option.value !== 'auto') })
      await expect(droppedDefault).resolves.toEqual(DECLINED)

      await vi.waitFor(() => { expect(offered('defaultOptions')).toBe(false) })
      const disconnected = rowInjected.confirm('danger-full-access')
      expect(host.hooks.pendingConfirmation.getSnapshot()?.request.preset).toBe('danger-full-access')
      b.disconnect()
      await expect(disconnected).resolves.toEqual(DECLINED)
      expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()

      // Direct onSelect error paths.
      b.setResult({ ok: false })
      await expect(b.popup().onSelect({ id: 'read-only', label: 'read-only' }, proj)).rejects.toThrow(/permission switch failed/)
      b.setResult({ ok: true, matched: false })
      await expect(b.popup().onSelect({ id: 'read-only', label: 'read-only' }, proj)).rejects.toThrow(/no \/permission command/)
      await expect(b.popup().onSelect({ id: 'read-only', label: 'read-only' }, { sessionId: sid('ghost') }))
        .rejects.toThrow(/not materialized/)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('saves a session opt-out beside the command when the user asks not to be reminded', async () => {
    const permission = (skipConfirmations: string[], revision: number) => ({
      ns: 'permission',
      schema: { uid: 1, refs: { 1: { type: 'object', dict: {} } } },
      value: { skipConfirmations },
      base: { skipConfirmations: [] },
      autoGenerate: true,
      applies: 'live',
      secrets: [],
      revision,
    })
    const b = await bench({
      'settings/describe': ok({ writable: true, hasDocument: true, namespaces: [permission([], 1)] }),
      'settings/mutate': ok(permission(['danger-full-access'], 2)),
    })
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const host = b.confirmationHost()!.inject?.() as PermissionConfirmationHostInjected | undefined
    if (host === undefined) throw new Error('expected confirmation host face')
    const select = b.permissionSelect()!.inject?.(sid('s1') as never) as PermissionSelectInjected | undefined
    if (select === undefined) throw new Error('expected permission select face')
    select.ensureSettings()
    await vi.waitFor(() => { expect(host.hooks.permissionSkip.getSnapshot().writable).toBe(true) })

    const asked = select.confirm('danger-full-access')
    host.confirm(true)
    await expect(asked).resolves.toBe(true)
    await vi.waitFor(() => { expect(host.hooks.permissionSkip.getSnapshot().skipped.has('danger-full-access')).toBe(true) })
    expect(b.mock.remote.settings.mutate).toHaveBeenCalledExactlyOnceWith(
      'permission',
      [{ op: 'set', path: ['skipConfirmations'], value: ['danger-full-access'] }],
      1,
    )
    // The saved opt-out approves the next switch without a dialog.
    await expect(select.confirm('danger-full-access')).resolves.toBe(true)
    expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()
  })

  it('closes an open picker and declines its pending prompt when the plugin unloads', async () => {
    const b = await bench()
    const proj = { sessionId: sid('s1') }
    b.values.set(sid('s1'), { currentValue: 'workspace-write' })
    const host = b.confirmationHost()!.inject?.() as PermissionConfirmationHostInjected | undefined
    if (host === undefined) throw new Error('expected confirmation host face')
    const staleSpec = b.popup()
    const shell = b.openShell()
    await vi.waitFor(() => { expect(shell.state.getSnapshot().status).toBe('ready') })
    const pick = shell.select(2) // Full access
    expect(host.hooks.pendingConfirmation.getSnapshot()?.request.preset).toBe('danger-full-access')

    await b.fiber.dispose()
    await pick
    expect(shell.state.getSnapshot().open).toBe(false)
    expect(host.hooks.pendingConfirmation.getSnapshot()).toBeNull()
    expect(b.commands).toEqual([])
    expect(b.consumed).not.toHaveBeenCalled()
    // A caller that kept the removed decoration's callbacks gets no approval for Full access.
    expect(await staleSpec.confirm?.({ id: 'danger-full-access', label: 'danger-full-access' }, proj, new AbortController().signal)).toBe(false)
  })

  it('disposal removes the decoration, slots, and permissionModes service (HMR safety)', async () => {
    const b = await bench()
    expect(b.decoration()).toBeDefined()
    expect(b.confirmationHost()).toBeDefined()
    b.remote.emit('settings/document-updated', ['another', 1])
    b.remote.emit('settings/document-updated', ['permission', 1])
    await b.fiber.dispose()
    expect(b.decoration()).toBeUndefined()
    expect(b.permissionRow()).toBeUndefined()
    expect(b.permissionSelect()).toBeUndefined()
    expect(b.confirmationHost()).toBeUndefined()
  })
})
