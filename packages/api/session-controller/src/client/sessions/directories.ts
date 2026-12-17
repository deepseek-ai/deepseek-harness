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
 * Resolve a selected file reference on the Session's execution host.
 * @param session - Session that owns the reference.
 * @returns The remote directory when selected, otherwise the local working directory.
 */
export function executionDirectory(session: ISession): string | undefined {
  const host = session.projections.faceOf('workingDirectoryHost').getSnapshot()
  return isWorkingDirectoryHost(host) ? host.cwd : session.workingDirectory()
}
