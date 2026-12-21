// @vitest-environment jsdom
/** App-wide notice of worktree actions: a success confirmation or a failure warning that fades by itself. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import toastCss from '@deepseek-ai/dsh-client-ui-primitives/src/client/Toast.module.css'
import { en } from '../src/client/locales.ts'
import { createWorktreeNotices } from '../src/client/notices.ts'
import { WorktreeToast } from '../src/client/WorktreeToast.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(en)

function toast() {
  vi.useFakeTimers()
  const notices = createWorktreeNotices()
  const dismiss = vi.fn(notices.dismiss)
  const view = render(<WorktreeToast useNotice={bindSnapshotSelector(notices.hooks.notice)} dismiss={dismiss} t={t} />)
  return { notices, dismiss, view }
}

describe('WorktreeToast', () => {
  it('renders nothing without a notice', () => {
    const b = toast()
    expect(b.view.container.innerHTML).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('warns about a failure until it fades, then dismisses it', () => {
    const b = toast()
    act(() => { b.notices.fail('toast.worktreeFailed') })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(en['toast.worktreeFailed'])
    expect(alert.querySelector(`.${toastCss.icon}`)).not.toBeNull()
    expect(alert.querySelector(`.${toastCss.success}`)).toBeNull()

    act(() => { vi.advanceTimersByTime(3999) })
    expect(b.dismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(b.dismiss).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('confirms a success without the warning icon', () => {
    const b = toast()
    act(() => { b.notices.succeed('toast.restored') })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(en['toast.restored'])
    expect(alert.querySelector(`.${toastCss.success}`)).not.toBeNull()
    act(() => { vi.advanceTimersByTime(4000) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a repeated notice for its full time again', () => {
    const b = toast()
    act(() => { b.notices.fail('toast.leaveFailed') })
    act(() => { vi.advanceTimersByTime(3000) })
    act(() => { b.notices.fail('toast.leaveFailed') })
    act(() => { vi.advanceTimersByTime(3999) })
    expect(screen.getByRole('alert').textContent).toBe(en['toast.leaveFailed'])
    expect(b.dismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(b.dismiss).toHaveBeenCalledOnce()
  })
})
