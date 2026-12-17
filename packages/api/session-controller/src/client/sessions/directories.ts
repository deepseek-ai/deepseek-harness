/** Local path and execution host reads for one retained Session. */
import { resolveWorkingDirectory } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory/types'
import type { ISession, SessionFace } from '../contract/session.ts'

/**
 * Read a local working directory without subscribing to the Session list.
 * @param session - Open Session with its own projection store and header.
 * @returns The projected directory or the original project directory.
 */
export function sessionDirectory(session: SessionFace): string | undefined {
  return resolveWorkingDirectory(session.projections.faceOf('workingDirectory').getSnapshot(), session.getSnapshot().cwd)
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
 * @param session - Session whose execution-host selection is read.
 * @returns `{ id, cwd }` when a remote execution host is selected on an open Session, otherwise `null`.
 */
export function sessionWorkingDirectoryHost(session: ISession): WorkingDirectoryHost | null {
  const live: unknown = session.projections.faceOf('workingDirectoryHost').getSnapshot()
  return isWorkingDirectoryHost(live) ? { id: live.id, cwd: live.cwd } : null
}
