/** The notice store of worktree actions: one shown notice, replaced by each report and cleared on dismissal. */
import { describe, expect, it, vi } from 'vitest'
import { createWorktreeNotices } from '../src/client/notices.ts'

describe('createWorktreeNotices', () => {
  it('shows nothing until an action reports', () => {
    expect(createWorktreeNotices().hooks.notice.getSnapshot()).toBeNull()
  })

  it('replaces the shown notice with each report, numbering the reports so a repeated notice shows again', () => {
    const notices = createWorktreeNotices()
    const { notice } = notices.hooks
    notices.fail('toast.worktreeFailed')
    expect(notice.getSnapshot()).toEqual({ key: 'toast.worktreeFailed', params: {}, tone: 'failure', seq: 1 })
    notices.fail('toast.worktreeFailed', { branch: 'main' })
    expect(notice.getSnapshot()).toEqual({ key: 'toast.worktreeFailed', params: { branch: 'main' }, tone: 'failure', seq: 2 })
    notices.succeed('toast.restored')
    expect(notice.getSnapshot()).toEqual({ key: 'toast.restored', params: {}, tone: 'success', seq: 3 })
  })

  it('clears the shown notice on dismissal and keeps numbering the next report', () => {
    const notices = createWorktreeNotices()
    notices.succeed('toast.restored')
    notices.dismiss()
    expect(notices.hooks.notice.getSnapshot()).toBeNull()
    notices.fail('toast.leaveFailed')
    expect(notices.hooks.notice.getSnapshot()).toMatchObject({ key: 'toast.leaveFailed', seq: 2 })
  })

  it('tells every reader about each change until the reader leaves', () => {
    const notices = createWorktreeNotices()
    const first = vi.fn()
    const second = vi.fn()
    const leave = notices.hooks.notice.subscribe(first)
    notices.hooks.notice.subscribe(second)
    notices.fail('toast.worktreeFailed')
    leave()
    notices.dismiss()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('lets a reader leave while a change is being announced', () => {
    const notices = createWorktreeNotices()
    const later = vi.fn()
    const leave = notices.hooks.notice.subscribe(() => { leave() })
    notices.hooks.notice.subscribe(later)
    notices.succeed('toast.restored')
    expect(later).toHaveBeenCalledOnce()
  })
})
