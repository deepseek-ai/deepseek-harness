/** Client directory and execution-host projection readers. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { TestSessions } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { sessionWorkingDirectoryHost } from '../src/client/sessions/directories.ts'

const sid = (value: string): SessionId => value as SessionId

describe('client session directory helpers', () => {
  it('reads workingDirectoryHost from an open binding and resolves the effective directory without changing local readers', async () => {
    const ctx = new Context()
    const sessions = new TestSessions(async (action) => { await action() }, ctx)
    const id = sid('remote-1')
    try {
      await sessions.add({ id, summary: { cwd: '/local/project' } })
      const owner = sessions.retainFor(ctx, id)
      try {
        expect(sessions.list.getSnapshot().workingDirectoryBySession[id]).toBe('/local/project')
        expect(sessions.workingDirectoryOf(id)).toBe('/local/project')
        expect(sessionWorkingDirectoryHost(sessions, id)).toBeNull()
        expect(sessions.workingDirectoryOf(id, 'execution')).toBe('/local/project')

        await sessions.setProjection(id, 'workingDirectory', '/local/worktree')
        expect(sessions.workingDirectoryOf(id)).toBe('/local/worktree')
        expect(sessions.workingDirectoryOf(id, 'execution')).toBe('/local/worktree')

        await sessions.setProjection(id, 'workingDirectoryHost', { id: 'build-box', cwd: '/srv/repo' })
        expect(sessionWorkingDirectoryHost(sessions, id)).toEqual({ id: 'build-box', cwd: '/srv/repo' })
        expect(sessions.workingDirectoryOf(id, 'execution')).toBe('/srv/repo')
        // Local directory readers remain unchanged when a remote host is selected.
        expect(sessions.workingDirectoryOf(id)).toBe('/local/worktree')
        expect(sessions.list.getSnapshot().workingDirectoryBySession[id]).toBe('/local/project')

        // Returning to local clears the host selection and restores the local effective directory.
        await sessions.setProjection(id, 'workingDirectoryHost', null)
        expect(sessionWorkingDirectoryHost(sessions, id)).toBeNull()
        expect(sessions.workingDirectoryOf(id, 'execution')).toBe('/local/worktree')

        // Summary projection values take precedence over header cwd in the list snapshot.
        await sessions.updateSummary(id, { projectionValues: { workingDirectory: '/local/from-summary' } })
        expect(sessions.list.getSnapshot().workingDirectoryBySession[id]).toBe('/local/from-summary')
        await sessions.updateSummary(id, { projectionValues: { workingDirectory: null } })
        expect(sessions.list.getSnapshot().workingDirectoryBySession[id]).toBe('/local/project')
      } finally {
        owner.release()
      }
      // Without an open binding, workingDirectoryHost is absent and effective directory falls back to the list snapshot.
      expect(sessionWorkingDirectoryHost(sessions, id)).toBeNull()
      expect(sessions.workingDirectoryOf(id, 'execution')).toBe('/local/project')
      expect(sessions.list.getSnapshot().workingDirectoryBySession[sid('unknown')]).toBeUndefined()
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
      try {
        for (const invalid of [undefined, null, 'build', { id: '', cwd: '/srv' }, { id: 'build', cwd: 123 }]) {
          await sessions.setProjection(id, 'workingDirectoryHost', invalid)
          expect(sessionWorkingDirectoryHost(sessions, id)).toBeNull()
          expect(sessions.workingDirectoryOf(id, 'execution')).toBe('/local/project')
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
