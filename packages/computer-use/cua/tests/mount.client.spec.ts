/** The optional permission namespace and existing page slots share one disposal lifetime. */
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PluginEntryId } from '@deepseek-ai/dsh-api-remotes/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as resourcesApply, inject as resourcesInject } from '@deepseek-ai/dsh-client-resources/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError, type RemoteResult, type RemoteStreamHandle, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { CuaApplicationState, CuaSessionApp, CuaSystemPermissionState } from '../src/access-types.ts'
import { expect, it, vi } from 'vitest'
import type { PermissionFace } from '../src/client/controller.ts'
import { mountCuaPermissions, inject } from '../src/client/mount.ts'
import { PendingQuestion } from '@deepseek-ai/dsh-client-ui-user-questions/src/client/contract/slots.ts'
import type { ApplicationApprovalProps } from '../src/client/ApplicationApproval.tsx'
import { appIconAddress } from '../src/client/app-icon-resource.ts'
import { sessionAppsAddress } from '../src/client/session-apps-resource.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-cua', descriptors: [] }
const value: CuaApplicationState & { system: CuaSystemPermissionState } = {
  system: { platform: 'darwin' as const, accessibility: false, screenRecording: false, helper: { pid: 9 }, parent: { pid: 8 } },
  allowedApps: [], blockedApps: [], persistentAvailable: true }

function actionsOf(value: Record<string, unknown>): asserts value is Record<string, unknown> & PermissionFace {
  assert(typeof value.refresh === 'function' && typeof value.request === 'function' && typeof value.openSettings === 'function')
  assert(typeof value.revoke === 'function' && typeof value.dismissToast === 'function')
  assert(typeof value.retryApproval === 'function')
  assert(typeof value.hooks === 'object' && value.hooks !== null)
}

type EnabledControl = Record<string, unknown> & { setEnabled: (enabled: boolean) => Promise<boolean> }

function enabledControl(value: Record<string, unknown>): asserts value is EnabledControl {
  assert(typeof value.setEnabled === 'function')
}

async function fixture(fail = false) {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(received: TypertRemoteContribution) {
      expect(received).toBe(contribution)
      const owned = this.ctx.effect(() => unmount)
      return () => owned()
    }
  }
  new Remote()
  const list = vi.fn<Context['remote']['pluginInventory']['list']>()
  await ctx.plugin((scope) => { scope.provide('remote:pluginInventory', { list }) })
  const preference = createSnapshotStore({ value: { enabled: true } })
  const setBlocked = vi.fn(async (_field: string, _value: boolean) => true)
  const getForm = vi.fn(() => ({ ...preference, set: setBlocked }))
  ctx.provide('configForms', { get: getForm } as never)
  ctx.provide('shortcuts', { runtime: 'desktop' } as never)
  const status = vi.fn<() => Promise<RemoteResult<CuaApplicationState>>>().mockResolvedValue({ ok: true, value })
  const systemStatus = vi.fn<() => Promise<RemoteResult<CuaSystemPermissionState>>>().mockResolvedValue({ ok: true, value: value.system })
  const applicationIcons = vi.fn<() => Promise<RemoteResult<Record<string, string>>>>()
    .mockResolvedValue({ ok: true, value: {} })
  const requestPermission = vi.fn<() => Promise<RemoteResult<CuaSystemPermissionState>>>()
    .mockResolvedValue({ ok: true, value: value.system })
  const openSettings = vi.fn<() => Promise<RemoteResult<void>>>().mockResolvedValue({ ok: true, value: undefined })
  const revoke = vi.fn<() => Promise<RemoteResult<void>>>().mockResolvedValue({ ok: true, value: undefined })
  const retryApproval = vi.fn<() => Promise<RemoteResult<void>>>().mockResolvedValue({ ok: true, value: undefined })
  const sessionAppIcon = vi.fn<Context['remote']['cuaAccess']['sessionAppIcon']>()
    .mockResolvedValue({ ok: true, value: null })
  const makeStream = (
    gen: (signal?: AbortSignal) => AsyncIterable<readonly CuaSessionApp[]>,
  ): Context['remote']['cuaAccess']['sessionApps'] => (_sessionId, signal) => ({
    [Symbol.asyncIterator]: () => gen(signal)[Symbol.asyncIterator](),
    send: vi.fn(), end: vi.fn(), dispose: vi.fn(),
  }) satisfies RemoteStreamHandle<readonly CuaSessionApp[], never>
  const sessionApps = vi.fn<Context['remote']['cuaAccess']['sessionApps']>(makeStream(async function* () { yield [] }))
  ctx.provide('remote:cuaAccess', {
    systemInputConfiguration: vi.fn(async () => ({ ok: true as const, value: { blocked: false, writable: true } })),
    setSystemInputBlocked: vi.fn(),
    previewAvailable: vi.fn(async () => ({ ok: true as const, value: true })),
    animationsAvailable: vi.fn(async () => ({ ok: true as const, value: true })),
    applications: status, systemStatus, applicationIcons, sessionAppIcon, sessionApps,
    requestPermission, openSettings, revoke, retryApproval,
  })
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'plugins.item.preview': { kind: 'keyed', scope: 'root' },
    'plugins.item.control': { kind: 'keyed', scope: 'root' },
    'plugins.item': { kind: 'list', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' },
    'conversation.composer': { kind: 'chain', scope: 'session' },
    'conversation.session.panel.activity.icon': { kind: 'keyed', scope: 'session', inline: true },
  } } as never, () => null)
  if (fail) vi.spyOn(ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('slot unavailable') })
  return { ctx, preference, unmount, status, systemStatus, applicationIcons, sessionAppIcon, sessionApps, list,
    requestPermission, openSettings, revoke, retryApproval, setBlocked, getForm,
  }
}

it('reads the Windows provider from the Host inventory when the helper cannot report permissions', async () => {
  const f = await fixture()
  try {
    f.systemStatus.mockRejectedValue(new Error('helper missing'))
    const failed = { ok: false, error: new RemoteError('gateway/internal', 'inventory unavailable', {}) } as const
    f.list.mockResolvedValueOnce(failed).mockResolvedValue({ ok: true, value: { entries: [
      { moduleName: '@deepseek-ai/dsh-cua-windows', enabled: true, fiberPhase: 'failed', entryId: brandString<PluginEntryId>('cua-windows') },
    ] } })
    await f.ctx.plugin({ inject: [...inject], apply: ctx => mountCuaPermissions(ctx, contribution) })
    const actions = f.ctx.slots.entries('plugins.item')[0]!.inject!()
    actionsOf(actions)
    actions.refresh()
    await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().windowsProvider.error).toBe('inventory unavailable') })
    actions.refresh()
    await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().windowsProvider.value).toBe(true) })
  } finally { await f.ctx.fiber.dispose() }
})

it('withdraws the permission Remote and all controls with the optional plugin', async () => {
  const f = await fixture()
  try {
    const sessionId = brandString<PendingQuestion['sessionId']>('cua-approval')
    const pending = new PendingQuestion(sessionId, [{
      id: 'cua-app-access', question: 'Allow?', intent: { kind: 'approval', approve: 'Allow', reject: 'Deny' },
    }])
    const pendingInteractions = createSnapshotStore(new Map([[sessionId, pending]]))
    const uiSession: Pick<Context['uiSession'], 'pendingInteractions'> = { pendingInteractions }
    f.ctx.provide('uiSession', uiSession as Context['uiSession'])
    const fiber = f.ctx.plugin({ inject: [...inject], apply: ctx => mountCuaPermissions(ctx, contribution) })
    await fiber
    const approval = f.ctx.slots.entries('conversation.composer')[0]!
    const select = approval.select as (owner: { pendingInteraction: undefined }) => unknown
    expect(select({ pendingInteraction: undefined })).toBeNull()
    const injectCard = approval.inject as (id: typeof sessionId) => Pick<ApplicationApprovalProps, 'resolveText'> & {
      keyedHooks: { questionCard(key: string): PendingQuestion | undefined }
    }
    const presentation = injectCard(sessionId)
    expect(presentation.keyedHooks.questionCard(pending.key)).toBe(pending)
    expect(presentation.keyedHooks.questionCard('other')).toBeUndefined()
    pendingInteractions.set(new Map())
    expect(presentation.keyedHooks.questionCard(pending.key)).toBeUndefined()
    expect(presentation.resolveText({ en: 'Localized', zh: 'Localized' })).toBe('Localized')
    const firstUse = f.ctx.slots.entries('conversation.composer')[1]!
    const selectFirstUse = firstUse.select as (owner: { pendingInteraction: undefined }) => unknown
    expect(selectFirstUse({ pendingInteraction: undefined })).toBeNull()
    const notice = (firstUse.inject as (id: typeof sessionId) => {
      openDetails: unknown
      keyedHooks: { questionCard(key: string): PendingQuestion | undefined }
    })(sessionId)
    expect(typeof notice.openDetails).toBe('function')
    expect(notice.keyedHooks.questionCard('other')).toBeUndefined()
    const entry = f.ctx.slots.entries('plugins.item')[0]!
    const actions = entry.inject!()
    actionsOf(actions)
    actions.refresh()
    await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().applications.value).toEqual(value) })
    actions.request('accessibility')
    await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().toast?.kind).toBe('requested') })
    actions.openSettings('screenRecording')
    await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().toast?.kind).toBe('opened') })
    expect(f.requestPermission).toHaveBeenCalledWith('accessibility', 'en')
    expect(f.openSettings).toHaveBeenCalledWith('screenRecording', 'en')
    actions.revoke('a'.repeat(64) as import('../src/access-types.ts').CuaApplicationId)
    await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().toast?.kind).toBe('revoked') })
    actions.retryApproval('a'.repeat(64) as import('../src/access-types.ts').CuaApplicationId)
    await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().toast?.kind).toBe('retryAllowed') })
    const failed = { ok: false as const, error: new RemoteError('gateway/internal', 'offline', {}) }
    for (const [target, invoke] of [
      [f.status, actions.refresh], [f.systemStatus, actions.refresh],
      [f.applicationIcons, actions.refresh], [f.requestPermission, () => { actions.request('accessibility') }],
      [f.openSettings, () => { actions.openSettings('accessibility') }],
      [f.revoke, () => { actions.revoke('a'.repeat(64) as import('../src/access-types.ts').CuaApplicationId) }],
      [f.retryApproval, () => { actions.retryApproval('a'.repeat(64) as import('../src/access-types.ts').CuaApplicationId) }],
    ] as const) {
      actions.refresh()
      await vi.waitFor(() => { expect(actions.hooks.cuaPermissions.getSnapshot().busy).toBe(false) })
      target.mockResolvedValueOnce(failed)
      invoke()
      await vi.waitFor(() => {
        const state = actions.hooks.cuaPermissions.getSnapshot()
        const error = target === f.status ? state.applications.error
          : target === f.systemStatus ? state.system.error
            : target === f.applicationIcons ? state.icons.error : state.toast?.kind === 'failed' ? state.toast.message : null
        expect(error).toContain('offline')
      })
    }
    for (const name of ['plugins.item.control', 'shell.overlay'] as const) {
      const other = f.ctx.slots.entries(name)[0]!
      const otherActions = other.inject!()
      actionsOf(otherActions)
      expect(otherActions.hooks.cuaPermissions).toBe(actions.hooks.cuaPermissions)
    }
    const settings = f.ctx.slots.entries('plugins.item')[0]!.inject!()
    expect(settings.desktopApp).toBe(true)
    assert(typeof settings.setSystemInputBlocked === 'function')
    const setBlocked = settings.setSystemInputBlocked as (blocked: boolean) => Promise<boolean>
    expect(f.getForm).toHaveBeenCalledWith('ui-cua')
    await expect(setBlocked(true)).resolves.toBe(true)
    expect(f.setBlocked).toHaveBeenCalledExactlyOnceWith('blockSystemInput', true)
    f.setBlocked.mockResolvedValueOnce(false)
    await expect(setBlocked(false)).resolves.toBe(false)
    assert(typeof settings.setPreviewBlocked === 'function')
    const setPreviewBlocked = settings.setPreviewBlocked as (blocked: boolean) => Promise<boolean>
    await expect(setPreviewBlocked(true)).resolves.toBe(true)
    expect(f.setBlocked).toHaveBeenLastCalledWith('blockPreview', true)
    assert(typeof settings.setAnimationsBlocked === 'function')
    const setAnimationsBlocked = settings.setAnimationsBlocked as (blocked: boolean) => Promise<boolean>
    await expect(setAnimationsBlocked(true)).resolves.toBe(true)
    expect(f.setBlocked).toHaveBeenLastCalledWith('blockAnimations', true)
    await fiber.dispose()
    expect(f.ctx.slots.entries('conversation.composer')).toHaveLength(0)
    expect(f.ctx.slots.entries('plugins.item')).toHaveLength(0)
    expect(f.ctx.slots.entries('shell.overlay')).toHaveLength(0)
    expect(f.unmount).toHaveBeenCalledOnce()
  } finally { await f.ctx.fiber.dispose() }
})

it('withdraws the Remote contribution when UI registration fails', async () => {
  const f = await fixture(true)
  try {
    await expect(mountCuaPermissions(f.ctx, contribution)).rejects.toThrow('slot unavailable')
    expect(f.unmount).toHaveBeenCalledOnce()
  } finally { await f.ctx.fiber.dispose() }
})

it.each(['plugin', 'root'])('keeps the Remote mounted until an accepted revoke completes during %s disposal', async (owner) => {
  const f = await fixture()
  const response = Promise.withResolvers<RemoteResult<void>>(), entered = Promise.withResolvers<undefined>()
  f.revoke.mockImplementationOnce(() => { entered.resolve(undefined); return response.promise })
  f.unmount.mockImplementation(async () => { response.resolve({ ok: false, error: new RemoteError('gateway/internal', 'unmounted', {}) }) })
  let closing: Promise<void> | undefined
  try {
    const fiber = await f.ctx.plugin({ inject: [...inject], apply: ctx => mountCuaPermissions(ctx, contribution) })
    const actions = f.ctx.slots.entries('plugins.item')[0]!.inject!()
    actionsOf(actions)
    actions.revoke('a'.repeat(64) as import('../src/access-types.ts').CuaApplicationId)
    await entered.promise
    let closed = false
    closing = Promise.resolve(owner === 'plugin' ? fiber.dispose() : f.ctx.fiber.dispose()).then(() => { closed = true })
    await setImmediate()
    expect(f.unmount).not.toHaveBeenCalled()
    expect(closed).toBe(false)
    response.resolve({ ok: true, value: undefined })
    await closing
    expect(f.unmount).toHaveBeenCalledOnce()
  } finally {
    response.resolve({ ok: true, value: undefined })
    await closing
    await f.ctx.fiber.dispose()
  }
})

it('refreshes application storage on reconnect', async () => {
  const f = await fixture()
  try {
    await f.ctx.plugin({ inject: [...inject], apply: ctx => mountCuaPermissions(ctx, contribution) })
    f.ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(f.status).toHaveBeenCalledOnce() })
  } finally { await f.ctx.fiber.dispose() }
})


it('labels the built-in item, follows the active locale, opens its page, and skips permission reads on reconnect while off', async () => {
  const f = await fixture()
  try {
    await f.ctx.plugin({ inject: [...inject], apply: ctx => mountCuaPermissions(ctx, contribution) })
    const item = f.ctx.slots.entries('plugins.item')[0]!
    const label = item.options.label
    assert(typeof label === 'function')
    expect(label()).toBe('Computer use')
    const preview = f.ctx.slots.entries('plugins.item.preview')[0]!.inject!()
    assert(typeof preview.chinese === 'function')
    const chinese = preview.chinese as () => boolean
    expect(chinese()).toBe(false)
    const control = f.ctx.slots.entries('plugins.item.control')[0]!.inject!()
    assert(typeof control.openDetails === 'function')
    const openDetails = control.openDetails as () => void
    // Without a plugin navigation service, opening the page does nothing.
    openDetails()
    const openItem = vi.fn()
    f.ctx.provide('pluginNavigation', { openList: vi.fn(), openItem, openBundle: vi.fn() })
    openDetails()
    expect(openItem).toHaveBeenCalledExactlyOnceWith('ui-cua')
    f.preference.set({ value: { enabled: false } })
    f.ctx.emit('connection/reset')
    await setImmediate()
    expect(f.status).not.toHaveBeenCalled()
  } finally { await f.ctx.fiber.dispose() }
})

it('pauses permission queries while the profile switch is being saved', async () => {
  const f = await fixture()
  const pending = Promise.withResolvers<boolean>()
  f.setBlocked.mockReturnValueOnce(pending.promise)
  try {
    await f.ctx.plugin({ inject: [...inject], apply: ctx => mountCuaPermissions(ctx, contribution) })
    const control = f.ctx.slots.entries('plugins.item.control')[0]!.inject!()
    actionsOf(control)
    enabledControl(control)
    const write = control.setEnabled(true)
    expect(control.hooks.cuaPermissions.getSnapshot().changing).toBe(true)
    control.refresh()
    expect(f.status).not.toHaveBeenCalled()
    pending.resolve(true)
    await write
    expect(f.setBlocked).toHaveBeenCalledWith('enabled', true)
    await vi.waitFor(() => { expect(f.status).toHaveBeenCalledOnce() })
  } finally { await f.ctx.fiber.dispose() }
})

it('registers the Computer use activity and serves live application and icon resources across reconnects', async () => {
  const f = await fixture()
  try {
    const id = 'a'.repeat(64) as CuaApplicationState['allowedApps'][number]['id']
    const sample: CuaSessionApp = { appId: id, appName: 'Notes', lastUsedAt: 1000, status: 'running' }
    await f.ctx.plugin({ inject: [...inject], apply: ctx => mountCuaPermissions(ctx, contribution) })
    const registered: import('@deepseek-ai/dsh-client-ui-session-panel/client').SessionPanelActivity[] = []
    f.ctx.provide('sessionPanelActivities', {
      register(activity) {
        registered.push(activity)
        return () => {
          const index = registered.indexOf(activity)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    })
    // The activity and its Session island icon wait for the resource service.
    expect(registered).toEqual([])
    expect(f.ctx.slots.entries('conversation.session.panel.activity.icon')).toEqual([])
    await f.ctx.plugin({ inject: [...resourcesInject], apply: resourcesApply })
    const iconEntry = f.ctx.slots.entries('conversation.session.panel.activity.icon')[0]!
    expect(iconEntry.options.key).toBe('computer-use-apps')
    expect((iconEntry.component as () => unknown)()).toBeTruthy()
    expect(registered).toHaveLength(1)
    const activity = registered[0]!
    expect(activity.id).toBe('computer-use-apps')
    expect(activity.order).toBe(400)
    expect(activity.showOnIsland).toBeUndefined()
    expect(activity.uncounted).toBeUndefined()
    expect(activity.title()).toBe('Computer use')
    f.sessionAppIcon.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
    let appAttempts = 0
    f.sessionApps.mockImplementation((_sessionId, signal) => ({
      async *[Symbol.asyncIterator]() {
        appAttempts += 1
        if (appAttempts === 1) throw new RemoteError('gateway/internal', 'offline', {})
        yield [sample]
        await new Promise<void>((resolve) => { signal?.addEventListener('abort', () => { resolve() }, { once: true }) })
      },
      send: vi.fn(), end: vi.fn(), dispose: vi.fn(),
    }))
    const observed = activity.observe('injected-session' as never)
    const stopObserving = observed.subscribe(() => {})
    const apps = f.ctx.resources.source(sessionAppsAddress('injected-session' as never))
    await vi.waitFor(() => {
      expect(apps.getSnapshot().status).toBe('failed')
    })
    expect(observed.getSnapshot()).toEqual([])
    f.ctx.emit('connection/reset')
    // While the icon request fails, the item renders without `icon` (using the panel's default status icon).
    await vi.waitFor(() => {
      expect(observed.getSnapshot()).toEqual([
        {
          id: String(id),
          status: 'running',
          text: 'Notes',
          time: 'Active',
          details: { statusText: 'Active' },
        },
      ])
    })
    expect(f.sessionAppIcon).toHaveBeenCalledExactlyOnceWith('injected-session', id)
    // After reconnect succeeds, the resolved icon attaches to the item.
    f.sessionAppIcon.mockResolvedValueOnce({ ok: true, value: 'data:image/png;base64,AAAA' })
    f.ctx.emit('connection/reset')
    await vi.waitFor(() => {
      expect(f.ctx.resources.source(appIconAddress('injected-session' as never, id)).getSnapshot())
        .toMatchObject({ status: 'live', value: 'data:image/png;base64,AAAA' })
      expect(observed.getSnapshot()).toEqual([
        {
          id: String(id),
          status: 'running',
          text: 'Notes',
          icon: 'data:image/png;base64,AAAA',
          time: 'Active',
          details: { statusText: 'Active' },
        },
      ])
    })
    stopObserving()
    f.preference.set({ value: { enabled: false } })
    await vi.waitFor(() => { expect(registered).toEqual([]) })
    f.preference.set({ value: { enabled: true } })
    await vi.waitFor(() => { expect(registered).toHaveLength(1) })
  } finally { await f.ctx.fiber.dispose() }
})
