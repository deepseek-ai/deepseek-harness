/**
 * The directory and execution host one Session works in, as the Client knows
 * them: the projected `workingDirectory` and `workingDirectoryHost`. Pure reads
 * with type-only imports, so client plugins inline this module instead of
 * requesting a module-table row this package does not publish.
 * @module @deepseek-ai/dsh-api-session-controller/client/directories
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory/types'
import type { ISessions } from '../contract/sessions.ts'
import type { SessionListState } from './service.ts'

export type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory/types'

/** A projected string value by key, from a values object whose keys the Client compilation does not declare. */
function projectedString(values: object | undefined, key: string): string | undefined {
  if (values === undefined) return undefined
  const value: unknown = Reflect.get(values, key)
  return typeof value === 'string' ? value : undefined
}

/** Whether an opaque projection snapshot names a selected execution host and its directory. */
function isWorkingDirectoryHost(value: unknown): value is WorkingDirectoryHost {
  if (typeof value !== 'object' || value === null) return false
  const id: unknown = Reflect.get(value, 'id')
  const cwd: unknown = Reflect.get(value, 'cwd')
  return typeof id === 'string' && id.length > 0 && typeof cwd === 'string'
}

/**
 * Select a Session's local directory from a list snapshot, for `useSessions` selectors.
 * Callers that follow the selected execution host use {@link effectiveSessionDirectory}
 * instead; the header directory stays the original project.
 * @param state - the sessions list snapshot.
 * @param sessionId - the Session whose directory is selected.
 * @returns the projected `workingDirectory`, else the header directory, else undefined for an unknown row.
 */
export function selectSessionDirectory(state: SessionListState, sessionId: SessionId): string | undefined {
  return projectedString(state.projectionsBySession[sessionId]?.values, 'workingDirectory')
    ?? projectedString(state.byId[sessionId]?.projectionValues, 'workingDirectory')
    ?? state.byId[sessionId]?.cwd
}

/**
 * Read a Session's local directory at gesture time: the connected Session's projection face first, then the list snapshot.
 * @param sessions - the sessions service.
 * @param sessionId - the Session whose local directory is read.
 * @returns the local directory, or undefined when unknown.
 */
export function sessionDirectory(sessions: ISessions, sessionId: SessionId): string | undefined {
  const live: unknown = sessions.binding(sessionId)?.session.projections.faceOf('workingDirectory').getSnapshot()
  return (typeof live === 'string' ? live : undefined) ?? selectSessionDirectory(sessions.list.getSnapshot(), sessionId)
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
 * Read the effective directory a Session's tool calls and `@` file references resolve against:
 * the selected execution host's `cwd` when one is active on an open Session, otherwise the local Session directory.
 * @param sessions - the sessions service.
 * @param sessionId - the Session whose effective directory is read.
 * @returns the effective working directory, or undefined when unknown.
 */
export function effectiveSessionDirectory(sessions: ISessions, sessionId: SessionId): string | undefined {
  const host = sessionWorkingDirectoryHost(sessions, sessionId)
  if (host !== null) return host.cwd
  return sessionDirectory(sessions, sessionId)
}
