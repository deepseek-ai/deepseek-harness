/** Client directory and execution-host projection readers. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { TestSessions } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { listedWorkingDirectory } from '@deepseek-ai/dsh-util-workspace-path'

const sid = (value: string): SessionId => value as SessionId

describe('client session directory helpers', () => {
  it('reads workingDirectoryHost from an open binding and resolves the effective directory without changing local readers', async () => {
    const ctx = new Context()
    const sessions = new TestSessions(async (action) => { await action() }, ctx)
    const id = sid('remote-1')
    try {
      await sessions.add({ id, summary: { cwd: '/local/project' } })
      const owner = sessions.retainFor(ctx, id)
      const { session } = owner.binding
      try {
        expect(listedWorkingDirectory(sessions.list.getSnapshot(), id)).toBe('/local/project')
        expect(session.workingDirectory()).toBe('/local/project')
        expect(session.workingDirectoryHost()).toBeNull()
        expect(session.executionWorkingDirectory()).toBe('/local/project')

        await sessions.setProjection(id, 'workingDirectory', '/local/worktree')
        expect(session.workingDirectory()).toBe('/local/worktree')
        expect(session.executionWorkingDirectory()).toBe('/local/worktree')

        await sessions.setProjection(id, 'workingDirectoryHost', { id: 'build-box', cwd: '/srv/repo' })
        expect(session.workingDirectoryHost()).toEqual({ id: 'build-box', cwd: '/srv/repo' })
        expect(session.executionWorkingDirectory()).toBe('/srv/repo')
        // Local directory readers remain unchanged when a remote host is selected.
        expect(session.workingDirectory()).toBe('/local/worktree')
        expect(listedWorkingDirectory(sessions.list.getSnapshot(), id)).toBe('/local/worktree')

        // Returning to local clears the host selection and restores the local effective directory.
        await sessions.setProjection(id, 'workingDirectoryHost', null)
        expect(session.workingDirectoryHost()).toBeNull()
        expect(session.executionWorkingDirectory()).toBe('/local/worktree')

        // Summary projection values take precedence over header cwd in listedWorkingDirectory.
        await sessions.updateSummary(id, { projectionValues: { workingDirectory: '/local/from-summary' } })
        expect(listedWorkingDirectory(sessions.list.getSnapshot(), id)).toBe('/local/from-summary')
        expect(session.workingDirectory()).toBe('/local/from-summary')
        await sessions.setProjection(id, 'workingDirectory', null)
        expect(session.workingDirectory()).toBe('/local/project')
        expect(listedWorkingDirectory(sessions.list.getSnapshot(), id)).toBe('/local/project')
      } finally {
        owner.release()
      }
      expect(sessions.binding(id)).toBeUndefined()
      expect(listedWorkingDirectory(sessions.list.getSnapshot(), id)).toBe('/local/project')
      await sessions.remove(id)
      expect(listedWorkingDirectory(sessions.list.getSnapshot(), id)).toBeUndefined()
      expect(listedWorkingDirectory(sessions.list.getSnapshot(), sid('unknown'))).toBeUndefined()
    } finally {
      await sessions.disposeScopes()
      await ctx.fiber.dispose()
    }
  })

  it('ignores malformed workingDirectoryHost snapshots', async () => {
    const ctx = new Context()
    const sessions = new TestSessions(async (action) => { await action() }, ctx)
    const id = sid('malformed')
    try {
      await sessions.add({ id, summary: { cwd: '/local/project' } })
      const owner = sessions.retainFor(ctx, id)
      const { session } = owner.binding
      try {
        for (const invalid of [undefined, null, 'build', { id: '', cwd: '/srv' }, { id: 'build', cwd: 123 }]) {
          await sessions.setProjection(id, 'workingDirectoryHost', invalid)
          expect(session.workingDirectoryHost()).toBeNull()
          expect(session.executionWorkingDirectory()).toBe('/local/project')
        }
      } finally {
        owner.release()
      }
    } finally {
      await sessions.disposeScopes()
      await ctx.fiber.dispose()
    }
  })
})
