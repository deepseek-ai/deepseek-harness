/** The notice store of worktree actions: one shown notice, replaced by each report and cleared on dismissal. */
import { describe, expect, it } from 'vitest'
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
})
