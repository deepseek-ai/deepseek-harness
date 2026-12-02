// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  PermissionCatalog, PermissionSelection,
} from '@deepseek-ai/dsh-permission-presets/client'
import {
  PermissionSelect, type PermissionSelectProps,
} from '../src/client/PermissionSelect.tsx'
import type { PermissionCatalogState } from '../src/client/catalog.ts'
import { accessZh } from '../src/client/locales.ts'

afterEach(cleanup)

const CATALOG: PermissionCatalog = {
  defaultPreset: 'read-only', defaultOptions: [{ value: 'read-only', name: 'read-only' }, { value: 'workspace-write', name: 'workspace-write' }, { value: 'danger-full-access', name: 'danger-full-access' }],
  options: [
    { value: 'read-only', name: 'read-only' },
    { value: 'workspace-write', name: 'workspace-write' },
    { value: 'danger-full-access', name: 'danger-full-access' },
    {
      value: 'auto',
      name: 'Auto',
      description: 'Host English Auto description',
    },
  ],
}

const t: PermissionSelectProps['t'] = makeTranslate(accessZh)

function setup(options: {
  selection?: PermissionSelection | undefined
  catalog?: PermissionCatalog | null
  locked?: boolean
  navigable?: boolean
  reviewModel?: string | null | undefined
  autoConfirmationSetting?: { skipped: boolean; writable: boolean } | undefined
  openAutoSettings?: () => void
  select?: (preset: string) => Promise<boolean>
} = {}) {
  const selection = createSnapshotStore<{ value: PermissionSelection | undefined }>({
    value: 'selection' in options ? options.selection : { currentValue: 'workspace-write' },
  })
  const catalog = createSnapshotStore<PermissionCatalogState>({
    value: options.catalog === undefined ? CATALOG : options.catalog,
  })
  const autoSettingsAvailable = createSnapshotStore(options.navigable ?? false)
  const reviewModel = createSnapshotStore<string | null | undefined>('reviewModel' in options ? options.reviewModel : null)
  const autoConfirmationSetting = createSnapshotStore<{ skipped: boolean; writable: boolean } | undefined>(
    'autoConfirmationSetting' in options ? options.autoConfirmationSetting : { skipped: false, writable: true },
  )
  const skipAutoConfirmation = vi.fn(() => { autoConfirmationSetting.set({ skipped: true, writable: true }) })
  const useProjection = (_key: string, selector?: (value: unknown) => unknown) =>
    bindSnapshotSelector(selection)(state => (selector ?? (value => value))(state.value))
  const openAutoSettings = vi.fn(options.openAutoSettings ?? (() => {}))
  const select = vi.fn(options.select ?? (() => Promise.resolve(true)))
  const slotProps = {
    locked: options.locked ?? false,
    useProjection,
    usePermissionCatalog: bindSnapshotSelector(catalog),
    select,
    t,
  } as unknown as PermissionSelectProps
  const props: PermissionSelectProps = {
    ...slotProps,
    useAutoSettingsAvailable: bindSnapshotSelector(autoSettingsAvailable),
    useReviewModel: bindSnapshotSelector(reviewModel),
    useAutoConfirmationSetting: bindSnapshotSelector(autoConfirmationSetting),
    skipAutoConfirmation,
    openAutoSettings,
  }
  const view = render(<PermissionSelect {...props} />)
  return {
    autoConfirmationSetting, autoSettingsAvailable, catalog, skipAutoConfirmation, openAutoSettings, props, reviewModel,
    select, selection, view,
  }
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

  it('renders process options and submits an ordinary choice optimistically', async () => {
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
      .toEqual(['仅可查看', '工作区内修改', '完全权限', '自动EXP'])
    fireEvent.click(screen.getByRole('menuitem', { name: '工作区内修改' }))

    expect(select).toHaveBeenCalledExactlyOnceWith('workspace-write')
    expect(trigger().textContent).toBe('工作区内修改')
    expect(trigger().disabled).toBe(true)
    submitted.resolve(true)
    await act(async () => { await submitted.promise })
    expect(trigger().disabled).toBe(false)
  })

  it('preserves host labels and ignores the already-current row', () => {
    const catalog: PermissionCatalog = {
      defaultPreset: 'read-only', defaultOptions: [{ value: 'read-only', name: 'read-only' }, { value: 'workspace-write', name: 'workspace-write' }, { value: 'danger-full-access', name: 'danger-full-access' }],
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

  it('requires and resets explicit acknowledgement for Full access', async () => {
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
    expect(select).not.toHaveBeenCalled()

    open()
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(false)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '启用完全权限' }))
    expect(select).toHaveBeenCalledExactlyOnceWith('danger-full-access')
    await act(async () => {})
  })

  it('marks Auto experimental and uses the current-session risk copy', async () => {
    const { autoSettingsAvailable, openAutoSettings, reviewModel, select, selection } = setup()
    fireEvent.click(trigger())
    const autoOption = screen.getByRole('menuitem', { name: '自动 EXP' })
    const autoGlyph = autoOption.querySelector('svg[aria-hidden="true"]')
    expect(autoGlyph).not.toBeNull()
    expect(autoGlyph!.innerHTML)
      .not.toBe(screen.getByRole('menuitem', { name: '完全权限' }).querySelector('svg')!.innerHTML)
    fireEvent.click(autoOption)

    const dialog = screen.getByRole('dialog', { name: '确认启用自动权限（实验）？' })
    expect(dialog.textContent).toContain('自动模式不启用沙箱')
    expect(dialog.textContent).toContain('但无法拦下所有不安全的操作。')
    expect(dialog.querySelector('strong')).toBeNull()
    expect(dialog.textContent).toContain('40%–80% 的 token 花销')
    // Without settings navigation, the review-model row and its action stay hidden.
    expect(screen.queryByText('审查模型：')).toBeNull()
    expect(screen.queryByRole('button', { name: '前往设置' })).toBeNull()
    act(() => { autoSettingsAvailable.set(true) })
    expect(screen.getByText('审查模型：')).toBeDefined()
    expect(screen.getByText('与对话相同')).toBeDefined()
    act(() => { reviewModel.set('DeepSeek V4 Flash') })
    expect(screen.getByText('DeepSeek V4 Flash')).toBeDefined()
    act(() => { reviewModel.set(undefined) })
    expect(screen.queryByText('审查模型：')).toBeNull()
    act(() => { reviewModel.set(null) })
    fireEvent.click(screen.getByRole('button', { name: '前往设置' }))
    expect(openAutoSettings).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(select).not.toHaveBeenCalled()

    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '自动 EXP' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
    fireEvent.click(screen.getByRole('button', { name: '启用自动模式' }))
    expect(select).toHaveBeenCalledExactlyOnceWith('auto')
    act(() => { selection.set({ value: { currentValue: 'auto' } }) })
    await act(async () => {})

    expect(trigger().getAttribute('aria-label')).toBe('访问模式，当前：自动')
    expect(trigger().textContent).toBe('自动')
    expect(trigger().querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2)
    expect(trigger().getAttribute('title')).toBe('无沙箱运行，操作执行前由模型自动判断是否危险。')
  })

  it('offers a reminder opt-out for Auto that applies only on confirm and then skips the dialog', async () => {
    const { skipAutoConfirmation: dismissAutoConfirmation, select, selection } = setup({ navigable: true })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '完全权限' }))
    // Full access keeps its gate without an opt-out.
    expect(screen.queryByRole('checkbox', { name: '下次不再提醒' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '自动 EXP' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '下次不再提醒' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(dismissAutoConfirmation).not.toHaveBeenCalled()

    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '自动 EXP' }))
    // Cancelling reset the opt-out.
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '下次不再提醒' }).checked).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: '下次不再提醒' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
    fireEvent.click(screen.getByRole('button', { name: '启用自动模式' }))
    expect(dismissAutoConfirmation).toHaveBeenCalledOnce()
    expect(select).toHaveBeenCalledExactlyOnceWith('auto')
    act(() => { selection.set({ value: { currentValue: 'workspace-write' } }) })
    await act(async () => {})

    // Dismissed: a later pick switches without the dialog.
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '自动 EXP' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(select).toHaveBeenCalledTimes(2)
    await act(async () => {})
  })

  it('revokes open UI when locked or either source disappears', () => {
    const locked = setup()
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '完全权限' }))
    locked.view.rerender(<PermissionSelect {...locked.props} locked />)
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

  it('offers no opt-out while the Auto settings are unknown or read-only', () => {
    const { autoConfirmationSetting } = setup({ navigable: true, autoConfirmationSetting: undefined })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitem', { name: '自动 EXP' }))
    expect(screen.queryByRole('checkbox', { name: '下次不再提醒' })).toBeNull()
    act(() => { autoConfirmationSetting.set({ skipped: false, writable: false }) })
    expect(screen.queryByRole('checkbox', { name: '下次不再提醒' })).toBeNull()
    act(() => { autoConfirmationSetting.set({ skipped: false, writable: true }) })
    expect(screen.getByRole('checkbox', { name: '下次不再提醒' })).toBeDefined()
  })

  it('revokes Auto confirmation and its optimistic label when the catalog withdraws it', async () => {
    const submitted = Promise.withResolvers<boolean>()
    const { catalog, select, selection } = setup({ navigable: true, select: () => submitted.promise })
    const withoutAuto = { ...CATALOG, options: CATALOG.options.filter(option => option.value !== 'auto') }
    const chooseAuto = () => {
      fireEvent.click(trigger())
      fireEvent.click(screen.getByRole('menuitem', { name: '自动 EXP' }))
    }
    try {
      chooseAuto()
      fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
      fireEvent.click(screen.getByRole('checkbox', { name: '下次不再提醒' }))
      act(() => { catalog.set({ value: withoutAuto }) })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(select).not.toHaveBeenCalled()
      expect(trigger().disabled).toBe(false)

      act(() => { catalog.set({ value: CATALOG }) })
      expect(screen.queryByRole('dialog')).toBeNull()
      chooseAuto()
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '我已了解这些风险，并愿意继续' }).checked).toBe(false)
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '下次不再提醒' }).checked).toBe(false)
      fireEvent.click(screen.getByRole('checkbox', { name: '我已了解这些风险，并愿意继续' }))
      fireEvent.click(screen.getByRole('button', { name: '启用自动模式' }))
      expect(select).toHaveBeenCalledExactlyOnceWith('auto')
      expect(trigger().textContent).toBe('自动')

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
    expect(trigger().textContent).toBe('工作区内修改')
    await act(async () => {})
    expect(trigger().textContent).toBe('Custom')
    act(() => { selection.set({ value: { currentValue: 'workspace-write' } }) })
    expect(trigger().textContent).toBe('工作区内修改')
  })
})
