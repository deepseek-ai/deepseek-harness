/** Session working directories for list snapshots and gesture-time reads. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory/types'
import type { ISessions } from '../contract/sessions.ts'
import type { SessionListState } from './service.ts'

/**
 * Index the directories in one list snapshot, including projections without a catalog row.
 * @param byId - Catalog rows and retained subagent summaries.
 * @param projectionsBySession - Shared projection snapshots.
 * @returns Known directories, with shared projections taking precedence over summaries.
 */
export function workingDirectories(
  byId: SessionListState['byId'],
  projectionsBySession: SessionListState['projectionsBySession'],
): SessionListState['workingDirectoryBySession'] {
  const directories: Partial<Record<SessionId, string>> = {}
  for (const row of Object.values(byId)) {
    const directory = row.projectionValues?.workingDirectory ?? row.cwd
    if (directory !== undefined) directories[row.id] = directory
  }
  for (const [id, projection] of Object.entries(projectionsBySession)) {
    const directory = projection.values.workingDirectory
    if (typeof directory === 'string') directories[id as SessionId] = directory
  }
  return directories
}

/** Whether an opaque projection snapshot names a selected execution host and its directory. */
function isWorkingDirectoryHost(value: unknown): value is WorkingDirectoryHost {
  if (typeof value !== 'object' || value === null) return false
  const id: unknown = Reflect.get(value, 'id')
  const cwd: unknown = Reflect.get(value, 'cwd')
  return typeof id === 'string' && id.length > 0 && typeof cwd === 'string'
}

/**
 * Read the non-local execution host projected for an open Session.
 * `workingDirectoryHost` is excluded from Session summaries, so only an open Session binding carries it.
 * @param sessions - the sessions service.
 * @param sessionId - the Session whose execution-host selection is read.
 * @returns `{ id, cwd }` when a remote execution host is selected on an open Session, otherwise `null`.
 */
export function sessionWorkingDirectoryHost(sessions: ISessions, sessionId: SessionId): WorkingDirectoryHost | null {
  const live: unknown = sessions.binding(sessionId)?.session.projections.faceOf('workingDirectoryHost').getSnapshot()
  return isWorkingDirectoryHost(live) ? { id: live.id, cwd: live.cwd } : null
}

/**
 * Read the connected Session before the list catches up.
 * @param sessions - Client Session service.
 * @param sessionId - Session whose paths the caller resolves.
 * @param target - Local by default. Execution paths follow the selected remote host.
 * @returns The working directory, or undefined when unknown.
 */
export function sessionDirectory(
  sessions: ISessions, sessionId: SessionId, target: 'local' | 'execution' = 'local',
): string | undefined {
  if (target === 'execution') {
    const host = sessionWorkingDirectoryHost(sessions, sessionId)
    if (host !== null) return host.cwd
  }
  const live = sessions.binding(sessionId)?.session.projections.faceOf('workingDirectory').getSnapshot()
  return typeof live === 'string' ? live : sessions.list.getSnapshot().workingDirectoryBySession[sessionId]
}
