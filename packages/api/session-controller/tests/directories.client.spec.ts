/** Client directory and execution-host projection readers. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { TestSessions } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  effectiveSessionDirectory,
  selectSessionDirectory,
  sessionDirectory,
  sessionWorkingDirectoryHost,
} from '../src/client/sessions/directories.ts'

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
        expect(selectSessionDirectory(sessions.list.getSnapshot(), id)).toBe('/local/project')
        expect(sessionDirectory(sessions, id)).toBe('/local/project')
        expect(sessionWorkingDirectoryHost(sessions, id)).toBeNull()
        expect(effectiveSessionDirectory(sessions, id)).toBe('/local/project')

        await sessions.setProjection(id, 'workingDirectory', '/local/worktree')
        expect(sessionDirectory(sessions, id)).toBe('/local/worktree')
        expect(effectiveSessionDirectory(sessions, id)).toBe('/local/worktree')

        await sessions.setProjection(id, 'workingDirectoryHost', { id: 'build-box', cwd: '/srv/repo' })
        expect(sessionWorkingDirectoryHost(sessions, id)).toEqual({ id: 'build-box', cwd: '/srv/repo' })
        expect(effectiveSessionDirectory(sessions, id)).toBe('/srv/repo')
        // Local directory readers remain unchanged when a remote host is selected.
        expect(sessionDirectory(sessions, id)).toBe('/local/worktree')
        expect(selectSessionDirectory(sessions.list.getSnapshot(), id)).toBe('/local/project')

        // Returning to local clears the host selection and restores the local effective directory.
        await sessions.setProjection(id, 'workingDirectoryHost', null)
        expect(sessionWorkingDirectoryHost(sessions, id)).toBeNull()
        expect(effectiveSessionDirectory(sessions, id)).toBe('/local/worktree')

        // Summary projection values take precedence over header cwd in selectSessionDirectory.
        await sessions.updateSummary(id, { projectionValues: { workingDirectory: '/local/from-summary' } })
        expect(selectSessionDirectory(sessions.list.getSnapshot(), id)).toBe('/local/from-summary')
        await sessions.updateSummary(id, { projectionValues: { workingDirectory: null } })
        expect(selectSessionDirectory(sessions.list.getSnapshot(), id)).toBe('/local/project')
      } finally {
        owner.release()
      }
      // Without an open binding, workingDirectoryHost is absent and effective directory falls back to the list snapshot.
      expect(sessionWorkingDirectoryHost(sessions, id)).toBeNull()
      expect(effectiveSessionDirectory(sessions, id)).toBe('/local/project')
      expect(selectSessionDirectory(sessions.list.getSnapshot(), sid('unknown'))).toBeUndefined()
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
          expect(effectiveSessionDirectory(sessions, id)).toBe('/local/project')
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
