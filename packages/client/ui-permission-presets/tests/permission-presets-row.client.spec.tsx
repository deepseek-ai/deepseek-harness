// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import { SettingsDescribeMirror } from '@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts'
import {
  PermissionConfirmationHost, type PermissionConfirmationHostProps,
} from '../src/client/PermissionConfirmationHost.tsx'
import { PermissionRow, type PermissionRowProps } from '../src/client/PermissionRow.tsx'
import type { PendingPermissionConfirmation, PermissionSkipState } from '../src/client/confirmation.ts'
import { accessZh, zh } from '../src/client/locales.ts'
import { displayPermissionPreset, FULL_ACCESS_PRESET } from '../src/client/presentation.ts'
import { createPermissionModeRegistry, resolveModeConfirmation } from '../src/client/registry.ts'
import { PermissionPresetSettingsController } from '../src/client/settings-store.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

const defaultCatalog = {
  options: [],
  defaultPreset: 'read-only',
  defaultOptions: ['read-only', 'workspace-write', 'danger-full-access', 'auto'].map(value => ({ value, name: value })),
}
const directory = {
  store: createSnapshotStore({ value: defaultCatalog }),
  load: () => Promise.resolve(defaultCatalog),
}

/** Controller over a real mirror derived from the same scripted context. */
function derivedController(remote: { settings: object }) {
  const ctx = { remote } as never
  return new PermissionPresetSettingsController(new SettingsDescribeMirror(ctx), ctx, directory)
}

afterEach(cleanup)

const SCHEMA = {
  uid: 5,
  refs: {
    1: { type: 'const', value: 'read-only' },
    2: { type: 'const', value: 'workspace-write' },
    3: { type: 'const', value: 'danger-full-access' },
    4: { type: 'union', list: [1, 2, 3] },
    5: { type: 'object', dict: { defaultPreset: 4 } },
  },
}

function view(defaultPreset: string, revision = 0): SettingsNamespaceView {
  return {
    ns: 'permission',
    schema: SCHEMA,
    value: { defaultPreset },
    base: { defaultPreset: 'read-only' },
    autoGenerate: true, applies: 'live',
    secrets: [],
    revision,
  }
}

/** The settings namespace answers over the Remote carrier, which has no envelope. */
function ok<T>(value: T) {
  return { ok: true as const, value }
}

const dictionary: Record<string, string> = zh
const t: PermissionRowProps['t'] = key => dictionary[key] ?? key
const tAccess: PermissionConfirmationHostProps['t'] = makeTranslate(accessZh)
type AttentionSnapshot = Parameters<Parameters<PermissionRowProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: PermissionRowProps['useSessionStatus'] = selector => selector(noAttention)
const runtime = {
  useSessions: (() => { throw new Error('unused') }) as never,
  useSessionStatus,
  usePanelInfo, useSessionRetainInfo: () => undefined, useResource,
  useWorkspaces: (() => { throw new Error('unused') }) as never,
  ...allowAllAccess,
  useContextMenu: contextMenuHook(),
  ...responsiveHooks(), ...themeHooks(),
}

function buildRegistry() {
  const registry = createPermissionModeRegistry()
  registry.register('read-only', option => ({
    label: displayPermissionPreset('read-only', option?.name ?? 'read-only', key => t(key)),
  }))
  registry.register('workspace-write', option => ({
    label: displayPermissionPreset('workspace-write', option?.name ?? 'workspace-write', key => t(key)),
  }))
  registry.register(FULL_ACCESS_PRESET, option => ({
    label: displayPermissionPreset(FULL_ACCESS_PRESET, option?.name ?? FULL_ACCESS_PRESET, key => t(key)),
    defaultConfirmation: {
      title: t('confirm.title'),
      description: t('confirm.description'),
      acknowledgeLabel: t('confirm.acknowledge'),
      cancelLabel: t('confirm.cancel'),
      confirmLabel: t('confirm.enable'),
    },
  }))
  registry.register('auto', () => ({
    label: '自动审查',
    badge: 'EXP',
    confirmation: {
      title: '确认启用自动审查（实验）？',
      description: '自动审查不使用沙箱。',
      acknowledgeLabel: '我已了解这些风险，并愿意继续',
      confirmLabel: '启用自动审查',
    },
  }))
  return registry
}

function mount(controller: PermissionPresetSettingsController, withRegistry = true) {
  const registry = withRegistry ? buildRegistry() : createPermissionModeRegistry()
  const pending = createSnapshotStore<PendingPermissionConfirmation | null>(null)
  const skipState = createSnapshotStore<PermissionSkipState>({ skipped: new Set(), writable: true })
  const requestConfirmation = (preset: string, onConfirm: () => void) => {
    const conf = resolveModeConfirmation(registry.store.getSnapshot(), preset, 'default')
    if (conf === undefined) {
      onConfirm()
      return false
    }
    pending.set({ preset, target: 'default', onConfirm })
    return true
  }
  const clearConfirmation = () => {
    if (pending.getSnapshot()?.target === 'default') pending.set(null)
  }
  const confirm = () => {
    const current = pending.getSnapshot()
    if (current === null) return
    pending.set(null)
    current.onConfirm()
  }
  const cancel = () => { pending.set(null) }
  const hostProps = {
    usePendingConfirmation: bindSnapshotSelector(pending),
    usePermissionModes: bindSnapshotSelector(registry.store),
    usePermissionSkip: bindSnapshotSelector(skipState),
    renderSlot: () => null,
    confirm,
    cancel,
    t: tAccess,
  } as never as PermissionConfirmationHostProps
  return render(
    <>
      <PermissionRow
        {...runtime}
        load={() => controller.load()}
        select={preset => controller.select(preset)}
        requestConfirmation={requestConfirmation}
        clearConfirmation={clearConfirmation}
        usePermission={bindSnapshotSelector(controller.store)}
        usePermissionModes={bindSnapshotSelector(registry.store)}
        usePendingConfirmation={bindSnapshotSelector(pending)}
        t={t}
      />
      <PermissionConfirmationHost {...hostProps} />
    </>,
  )
}

describe('PermissionRow', () => {
  it('loads the descriptor, renders dynamic registry modes including Auto, and selects a new default', async () => {
    const mutate = vi.fn(() => Promise.resolve(ok(view('workspace-write', 1))))
    const controller = derivedController({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate,
      },
    })
    mount(controller)
    const button = await screen.findByRole('button', { name: '仅可查看' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['仅可查看', '工作区内修改', '完全权限', '自动审查EXP'])
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(button.getAttribute('aria-expanded')).toBe('false') })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '仅可查看' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))
    await screen.findByRole('button', { name: '工作区内修改' })
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('requires explicit acknowledgement before saving Full access or Auto as default', async () => {
    const mutate = vi.fn((_ns: string, ops: { value: string }[]) =>
      Promise.resolve(ok(view(ops[0]!.value, 1))))
    const controller = derivedController({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate,
      },
    })
    mount(controller)
    fireEvent.click(await screen.findByRole('button', { name: '仅可查看' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '完全权限' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '确认启用完全权限？' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '仅可查看' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '完全权限' }))
    const dialog = screen.getByRole('dialog', { name: '确认启用完全权限？' })
    const enable = screen.getByRole('button', { name: '启用完全权限' })
    expect((enable as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解风险，并愿意继续' }))
    fireEvent.click(enable)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(dialog.isConnected).toBe(false)

    // Auto mode is dynamically selectable as default and shares the same confirmation host.
    fireEvent.click(await screen.findByRole('button', { name: '完全权限' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '自动审查 EXP' }))
    expect(screen.getByRole('dialog', { name: '确认启用自动审查（实验）？' })).toBeDefined()
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
    fireEvent.click(screen.getByRole('button', { name: '启用自动审查' }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    await screen.findByRole('button', { name: '自动审查' })
  })

  it('falls back to built-in labels when no mode is registered', async () => {
    const controller = derivedController({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] })),
        mutate: vi.fn(),
      },
    })
    mount(controller, false)
    expect(await screen.findByRole('button', { name: '仅可查看' })).toBeDefined()
  })

  it('hides an unavailable namespace and disables a read-only provider', async () => {
    const absent = derivedController({
      settings: {
        describe: () => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: [] })),
        mutate: vi.fn(),
      },
    })
    const rendered = mount(absent)
    await waitFor(() => { expect(rendered.container.textContent).toBe('') })
    rendered.unmount()

    const readonly = derivedController({
      settings: {
        describe: () => Promise.resolve(ok({ writable: false, hasDocument: false, namespaces: [view('read-only')] })),
        mutate: vi.fn(),
      },
    })
    mount(readonly)
    expect((await screen.findByRole('button', { name: '仅可查看' })).hasAttribute('disabled')).toBe(true)
  })

  it('shows loading and a contained write error', async () => {
    const describe = Promise.withResolvers<ReturnType<typeof ok<{
      writable: boolean
      namespaces: SettingsNamespaceView[]
    }>>>()
    const controller = derivedController({
      settings: {
        describe: () => describe.promise,
        mutate: () => Promise.resolve({
          ok: false as const,
          error: new RemoteError('settings/conflict', 'changed elsewhere', {
            ns: 'permission', expected: 1, actual: 2,
          }),
        }),
      },
    })
    mount(controller)
    expect((await screen.findByRole('button', { name: '加载中' })).hasAttribute('disabled')).toBe(true)
    describe.resolve(ok({ writable: true, hasDocument: false, namespaces: [view('read-only')] }))
    const button = await screen.findByRole('button', { name: '仅可查看' })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))
    expect((await screen.findByRole('alert')).textContent).toBe('changed elsewhere')
  })
})
