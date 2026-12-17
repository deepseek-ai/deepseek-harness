// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import {
  PermissionIconAutoReviewMedium, PermissionIconAutoReviewRegular,
  PermissionIconFullAccessMedium, PermissionIconFullAccessRegular,
  PermissionIconReadOnlyMedium, PermissionIconReadOnlyRegular,
  PermissionIconWorkspaceWriteMedium, PermissionIconWorkspaceWriteRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  PermissionCatalog, PermissionSelection,
} from '@deepseek-ai/dsh-permission-presets/client'
import { PermissionSelect, type PermissionSelectProps } from '../src/client/PermissionSelect.tsx'
import {
  PermissionConfirmationHost, type PermissionConfirmationHostProps,
} from '../src/client/PermissionConfirmationHost.tsx'
import type { PermissionCatalogState } from '../src/client/catalog.ts'
import { PermissionConfirmationController, type PendingPermissionConfirmation } from '../src/client/confirmation.ts'
import { accessEn, accessZh } from '../src/client/locales.ts'
import { displayPermissionPreset, FULL_ACCESS_PRESET } from '../src/client/presentation.ts'
import { createPermissionModeRegistry } from '../src/client/registry.ts'

afterEach(cleanup)

const CATALOG: PermissionCatalog = {
  defaultPreset: 'read-only',
  defaultOptions: [
    { value: 'read-only', name: 'read-only' },
    { value: 'workspace-write', name: 'workspace-write' },
    { value: 'danger-full-access', name: 'danger-full-access' },
    { value: 'auto', name: 'Auto review', description: 'Host English Auto description', requiresConfirmation: true },
  ],
  options: [
    { value: 'read-only', name: 'read-only' },
    { value: 'workspace-write', name: 'workspace-write' },
    { value: 'danger-full-access', name: 'danger-full-access' },
    { value: 'auto', name: 'Auto review', description: 'Host English Auto description', requiresConfirmation: true },
  ],
}

const t: PermissionSelectProps['t'] = makeTranslate(accessZh)
const SESSION = 's1' as SessionId

function buildRegistry(withAuto = true) {
  const registry = createPermissionModeRegistry()
  registry.register('read-only', option => ({
    label: displayPermissionPreset('read-only', option.name, key => t(key)),
    icons: { menu: PermissionIconReadOnlyRegular, trigger: PermissionIconReadOnlyMedium },
  }))
  registry.register('workspace-write', option => ({
    label: displayPermissionPreset('workspace-write', option.name, key => t(key)),
    icons: { menu: PermissionIconWorkspaceWriteRegular, trigger: PermissionIconWorkspaceWriteMedium },
  }))
  registry.register(FULL_ACCESS_PRESET, option => ({
    label: displayPermissionPreset(FULL_ACCESS_PRESET, option.name, key => t(key)),
    icons: { menu: PermissionIconFullAccessRegular, trigger: PermissionIconFullAccessMedium },
    confirmation: {
      title: t('confirm.title'),
      description: t('confirm.description'),
      acknowledgeLabel: t('confirm.acknowledge'),
      cancelLabel: t('confirm.cancel'),
      confirmLabel: t('confirm.enable'),
    },
  }))
  if (withAuto) registry.register('auto', () => ({
    label: '自动审查',
    badge: 'EXP',
    description: '无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。',
    icons: { menu: PermissionIconAutoReviewRegular, trigger: PermissionIconAutoReviewMedium },
    confirmation: {
      title: '确认启用自动审查（实验）？',
      description: '自动审查不使用沙箱。可能误放行或误拒绝。',
      acknowledgeLabel: '我已了解这些风险，并愿意继续',
      confirmLabel: '启用自动审查',
    },
  }))
  return registry
}

function setup(options: {
  selection?: PermissionSelection | undefined
  catalog?: PermissionCatalog | null
  locked?: boolean
  select?: (preset: string) => Promise<boolean>
  writable?: boolean
  skipped?: string[]
  withAuto?: boolean
} = {}) {
  const selection = createSnapshotStore<{ value: PermissionSelection | undefined }>({
    value: 'selection' in options ? options.selection : { currentValue: 'workspace-write' },
  })
  const catalog = createSnapshotStore<PermissionCatalogState>({
    value: options.catalog === undefined ? CATALOG : options.catalog,
  })
  const registry = buildRegistry(options.withAuto ?? true)
  const skipped = [...options.skipped ?? []]
  const settingsListeners = new Set<() => void>()
  const describeFace = {
    getSnapshot: () => ({
      view: {
        writable: options.writable ?? true,
        namespaces: [{ ns: 'permission', value: { skipConfirmations: skipped }, revision: 1 }],
      },
      error: null,
    }),
    subscribe: (listener: () => void) => {
      settingsListeners.add(listener)
      return () => { settingsListeners.delete(listener) }
    },
  }
  const connection = { generation: createSnapshotStore({ id: 1, host: { home: '/host' } }) }
  const controller = new PermissionConfirmationController(
    describeFace as never,
    { get: (name: string) => (name === 'connection' ? connection : undefined) } as never,
    registry,
    catalog,
  )
  const useProjection = (_key: string, selector?: (value: unknown) => unknown) =>
    bindSnapshotSelector(selection)(state => (selector ?? (value => value))(state.value))
  const select = vi.fn(options.select ?? (() => Promise.resolve(true)))
  const ensureSettings = vi.fn()
  /** The plugin's wiring of one Session's picker, with the opt-out saved into the stub settings. */
  const propsFor = (sessionId: SessionId, locked: boolean): PermissionSelectProps => ({
    locked,
    sessionId,
    useProjection,
    usePermissionCatalog: bindSnapshotSelector(catalog),
    usePermissionModes: bindSnapshotSelector(registry.store),
    usePendingConfirmation: bindSnapshotSelector(controller.pending),
    ensureSettings,
    confirm: async (preset: string) => {
      const answer = await controller.ask({ preset, target: 'session', sessionId })
      if (answer.remember) {
        skipped.push(preset)
        for (const listener of settingsListeners) listener()
      }
      return answer.confirmed
    },
    cancelConfirmation: () => {
      controller.cancel(request => request.target === 'session' && request.sessionId === sessionId)
    },
    select,
    t,
  } as never as PermissionSelectProps)
  const props = propsFor(SESSION, options.locked ?? false)
  const hostProps = {
    usePendingConfirmation: bindSnapshotSelector(controller.pending),
    usePermissionModes: bindSnapshotSelector(registry.store),
    usePermissionSkip: bindSnapshotSelector(controller.skipState),
    renderSlot: () => null,
    confirm: (remember: boolean) => { controller.confirm(remember) },
    cancel: () => { controller.cancel() },
    t,
  } as never as PermissionConfirmationHostProps
  const view = render(
    <>
      <PermissionSelect {...props} />
      <PermissionConfirmationHost {...hostProps} />
    </>,
  )
  return { catalog, controller, hostProps, props, propsFor, registry, select, selection, view }
}

function trigger(): HTMLButtonElement {
  return screen.getByRole('button', { name: /^访问模式/ }) as HTMLButtonElement
}

describe('PermissionSelect', () => {
  it('renders only when both the Session selection and process catalog exist', () => {
    const missingSelection = setup({ selection: undefined })
    expect(missingSelection.view.container.innerHTML).toBe('')
    cleanup()
    const missingCatalog = setup({ catalog: null })
    expect(missingCatalog.view.container.innerHTML).toBe('')
  })

  it('renders process options from the registry and submits an ordinary choice optimistically', async () => {
    const submitted = Promise.withResolvers<boolean>()
    const { select } = setup({
      selection: { currentValue: 'read-only' },
      select: () => submitted.promise,
    })
    expect(trigger().textContent).toBe('仅可查看')
    expect([...trigger().querySelectorAll('svg')]
      .every(icon => icon.closest('[aria-hidden="true"]') !== null)).toBe(true)

    fireEvent.click(trigger())
    expect(screen.getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['仅可查看', '工作区内修改', '完全权限', '自动审查EXP'])
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))
    await act(async () => {})

    expect(select).toHaveBeenCalledExactlyOnceWith('workspace-write')
    expect(trigger().textContent).toBe('工作区内修改')
    expect(trigger().disabled).toBe(true)
    submitted.resolve(true)
    await act(async () => { await submitted.promise })
    expect(trigger().disabled).toBe(false)
  })

  it('preserves host labels and ignores the already-current row', () => {
    const catalog: PermissionCatalog = {
      defaultPreset: 'read-only',
      defaultOptions: [
        { value: 'read-only', name: 'read-only' },
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
      ],
      options: [
        { value: 'workspace-write', name: 'Project Files' },
        { value: 'danger-full-access', name: 'Operator Mode' },
        { value: 'custom-mode', name: 'custom-mode' },
        { value: '__proto__', name: '__proto__' },
      ],
    }
    const { select } = setup({ catalog })
    expect(trigger().textContent).toBe('Project Files')
    fireEvent.click(trigger())
    expect(screen.getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['Project Files', 'Operator Mode', 'Custom Mode', '__proto__'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Project Files' }))
    expect(select).not.toHaveBeenCalled()
  })

  it('closes an open menu on an outside pointer', () => {
    setup()
    fireEvent.click(trigger())
    expect(screen.getAllByRole('menuitem')).toHaveLength(4)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menuitem')).toBeNull()
  })

  it('requires acknowledgement for Full access and skips subsequent prompts when opted out', async () => {
    const { select } = setup()
    const open = () => {
      fireEvent.click(trigger())
      fireEvent.click(screen.getByRole('menuitem', { name: '完全权限' }))
    }
    open()
    const enable = screen.getByRole<HTMLButtonElement>('button', { name: '启用完全权限' })
    expect(enable.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解风险，并愿意继续' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await act(async () => {})
    expect(select).not.toHaveBeenCalled()

    open()
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '我已了解风险，并愿意继续' }).checked).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解风险，并愿意继续' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '下次不再提醒' }))
    fireEvent.click(screen.getByRole('button', { name: '启用完全权限' }))
    await act(async () => {})
    expect(select).toHaveBeenCalledExactlyOnceWith('danger-full-access')

    // Second pick skips confirmation because Full access opted out.
    open()
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(select).toHaveBeenCalledTimes(2)
  })

  it('marks Auto experimental and uses its registered presentation and confirmation copy', async () => {
    const { select, selection } = setup()
    fireEvent.click(trigger())
    const autoOption = screen.getByRole('menuitem', { name: '自动审查 EXP' })
    const autoGlyph = autoOption.querySelector('svg[aria-hidden="true"]')
    expect(autoGlyph).not.toBeNull()
    expect(autoGlyph!.innerHTML)
      .not.toBe(screen.getByRole('menuitem', { name: '完全权限' }).querySelector('svg')!.innerHTML)
    fireEvent.click(autoOption)

    const dialog = screen.getByRole('dialog', { name: '确认启用自动审查（实验）？' })
    expect(dialog.textContent).toContain('不使用沙箱')
    expect(dialog.textContent).toContain('误放行或误拒绝')
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
    fireEvent.click(screen.getByRole('button', { name: '启用自动审查' }))
    await act(async () => {})
    expect(select).toHaveBeenCalledExactlyOnceWith('auto')
    act(() => { selection.set({ value: { currentValue: 'auto' } }) })
    await act(async () => {})

    expect(trigger().getAttribute('aria-label')).toBe('访问模式，当前：自动审查')
    expect(trigger().textContent).toBe('自动审查')
    expect(trigger().querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2)
    expect(trigger().getAttribute('title')).toBe('无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。')
  })

  it('revokes open UI when locked or either source disappears', () => {
    const locked = setup()
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '完全权限' }))
    locked.view.rerender(
      <>
        <PermissionSelect {...locked.props} locked />
        <PermissionConfirmationHost {...locked.hostProps} />
      </>,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger().disabled).toBe(true)

    cleanup()
    const vanished = setup()
    fireEvent.click(trigger())
    act(() => { vanished.catalog.set({ value: null }) })
    expect(vanished.view.container.innerHTML).toBe('')

    cleanup()
    const missingSelection = setup()
    fireEvent.click(trigger())
    act(() => { missingSelection.selection.set({ value: undefined }) })
    expect(missingSelection.view.container.innerHTML).toBe('')
  })

  it('revokes Auto confirmation and its optimistic label when the catalog withdraws it', async () => {
    const submitted = Promise.withResolvers<boolean>()
    const { catalog, select, selection } = setup({ select: () => submitted.promise })
    const withoutAuto = { ...CATALOG, options: CATALOG.options.filter(option => option.value !== 'auto') }
    const chooseAuto = () => {
      fireEvent.click(trigger())
      fireEvent.click(screen.getByRole('menuitem', { name: '自动审查 EXP' }))
    }
    try {
      chooseAuto()
      fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
      act(() => { catalog.set({ value: withoutAuto }) })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(select).not.toHaveBeenCalled()
      expect(trigger().disabled).toBe(false)

      act(() => { catalog.set({ value: CATALOG }) })
      expect(screen.queryByRole('dialog')).toBeNull()
      chooseAuto()
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '我已了解这些风险，并愿意继续' }).checked).toBe(false)
      fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
      fireEvent.click(screen.getByRole('button', { name: '启用自动审查' }))
      await act(async () => {})
      expect(select).toHaveBeenCalledExactlyOnceWith('auto')
      expect(trigger().textContent).toBe('自动审查')

      act(() => {
        selection.set({ value: { currentValue: 'danger-full-access' } })
        catalog.set({ value: withoutAuto })
      })
      expect(trigger().textContent).toBe('完全权限')
      expect(trigger().disabled).toBe(true)
    } finally {
      submitted.resolve(false)
      await act(async () => { await submitted.promise })
    }
    expect(trigger().disabled).toBe(false)
  })

  it('falls back to an unknown current value and clears a rejected optimistic choice', async () => {
    const select = vi.fn(() => Promise.reject(new Error('rejected')))
    const { selection } = setup({ selection: { currentValue: 'custom' }, select })
    expect(trigger().textContent).toBe('Custom')
    expect(trigger().querySelectorAll('svg')).toHaveLength(1)

    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))
    await act(async () => {})
    expect(trigger().textContent).toBe('Custom')
    act(() => { selection.set({ value: { currentValue: 'workspace-write' } }) })
    expect(trigger().textContent).toBe('工作区内修改')
  })

  it('disables Auto while its warning is not registered and offers it once registered', async () => {
    const { registry, select } = setup({ withAuto: false })
    fireEvent.click(trigger())
    const auto = screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Auto review' })
    expect(auto.disabled).toBe(true)
    fireEvent.click(auto)
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(select).not.toHaveBeenCalled()

    act(() => {
      registry.register('auto', () => ({
        label: '自动审查',
        confirmation: { title: '确认启用自动审查（实验）？', description: '不使用沙箱。', confirmLabel: '启用自动审查' },
      }))
    })
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: '自动审查' }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('menuitem', { name: '自动审查' }))
    expect(screen.getByRole('dialog', { name: '确认启用自动审查（实验）？' })).toBeDefined()
  })

  it('keeps another Session’s confirmation open while its own composer is locked', async () => {
    const { controller, hostProps, propsFor, view } = setup()
    const other = 's2' as SessionId
    view.rerender(
      <>
        <PermissionSelect {...propsFor(SESSION, true)} />
        <PermissionConfirmationHost {...hostProps} />
      </>,
    )
    let asked!: ReturnType<typeof controller.ask>
    act(() => { asked = controller.ask({ preset: 'danger-full-access', target: 'session', sessionId: other }) })
    expect(screen.getByRole('dialog', { name: '确认启用完全权限？' })).toBeDefined()
    // The locked picker is not busy with a dialog it does not own, and its own switch is cancelled by its lock.
    act(() => { controller.cancel(request => request.target === 'session' && request.sessionId === SESSION) })
    expect(screen.getByRole('dialog', { name: '确认启用完全权限？' })).toBeDefined()
    act(() => { controller.confirm(false) })
    expect(await asked).toEqual({ confirmed: true, remember: false })

    act(() => { void controller.ask({ preset: 'danger-full-access', target: 'session', sessionId: SESSION }) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('re-renders dropdown menu labels on a live locale switch without changing the catalog or modes map', () => {
    let activeLocale: 'en' | 'zh' = 'en'
    const tEn: PermissionSelectProps['t'] = makeTranslate(accessEn)
    const tZh: PermissionSelectProps['t'] = makeTranslate(accessZh)
    const tLive: PermissionSelectProps['t'] = (key, params) =>
      (activeLocale === 'en' ? tEn(key, params) : tZh(key, params))
    const registry = createPermissionModeRegistry()
    registry.register('read-only', option => ({
      label: displayPermissionPreset('read-only', option.name, tLive),
    }))
    registry.register('workspace-write', option => ({
      label: displayPermissionPreset('workspace-write', option.name, tLive),
    }))
    registry.register(FULL_ACCESS_PRESET, option => ({
      label: displayPermissionPreset(FULL_ACCESS_PRESET, option.name, tLive),
    }))
    const catalog = createSnapshotStore<PermissionCatalogState>({ value: CATALOG })
    const selection = createSnapshotStore<{ value: PermissionSelection | undefined }>({
      value: { currentValue: 'workspace-write' },
    })
    const pending = createSnapshotStore<PendingPermissionConfirmation | null>(null)
    const baseProps = {
      locked: false,
      ensureSettings: () => {},
      sessionId: SESSION,
      confirm: () => Promise.resolve(true),
      cancelConfirmation: () => {},
      select: () => Promise.resolve(true),
      usePermissionCatalog: bindSnapshotSelector(catalog),
      usePermissionModes: bindSnapshotSelector(registry.store),
      usePendingConfirmation: bindSnapshotSelector(pending),
      useProjection: (() => selection.getSnapshot().value) as PermissionSelectProps['useProjection'],
    } as never as Omit<PermissionSelectProps, 't'>
    const view = render(<PermissionSelect {...baseProps} t={tEn} />)
    const enTrigger = screen.getByRole('button', { name: 'Access mode, current: Workspace Write' })
    expect(enTrigger.textContent).toBe('Workspace Write')
    fireEvent.click(enTrigger)
    expect(screen.getByRole('menuitem', { name: 'Read Only' })).toBeDefined()
    expect(screen.getByRole('menuitem', { name: 'Full access' })).toBeDefined()

    // Switch active locale and pass a fresh `t` prop while keeping catalog and modes map identical.
    activeLocale = 'zh'
    view.rerender(<PermissionSelect {...baseProps} t={tZh} />)
    expect(trigger().textContent).toBe('工作区内修改')
    expect(screen.getByRole('menuitem', { name: '仅可查看' })).toBeDefined()
    expect(screen.getByRole('menuitem', { name: '完全权限' })).toBeDefined()
  })
})
