/**
 * Which saved environment a Session starts to follow, and which directories of a followed environment are the
 * Session's other directories, decided from the registry's current records. The module holds no state and
 * performs no I/O.
 * @module
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session } from '@deepseek-ai/dsh-session'
import type { WorkingDirectoryEnvironment } from '@deepseek-ai/dsh-working-directory'
import type { EnvironmentId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'

/** The registry reads the decisions need. */
export type EnvironmentSource = Pick<WorkspaceRegistry, 'environments' | 'resolveBySession'>

/**
 * List the directories of the environment a Session follows besides the directory the Session started in.
 * @param registry - the saved environments, or undefined where no workspace registry is mounted.
 * @param id - the environment the Session's log names.
 * @param cwd - the directory the Session's header records, or undefined when it records none.
 * @returns the directories in the environment's order; empty without a registry and for an environment the
 *   registry no longer stores.
 */
export function otherDirectories(registry: EnvironmentSource | undefined, id: string, cwd: string | undefined): string[] {
  const environment = registry?.environments.get(brandString<EnvironmentId>(id))
  if (environment === undefined) return []
  return environment.resources.map(resource => resource.path).filter(path => path !== cwd)
}

/**
 * Decide which environment a Session whose log names none starts to follow: the default environment of the
 * workspace that accounts the Session, when the Session started in that environment's main directory.
 * @param registry - the workspaces and saved environments.
 * @param session - the Session.
 * @param main - physical main folder of the Session, or undefined when its header records no directory.
 * @returns the record to write, or undefined when the Session follows no environment.
 */
export function adoptedEnvironment(
  registry: EnvironmentSource, session: Session, main: string | undefined,
): WorkingDirectoryEnvironment | undefined {
  const workspace = registry.resolveBySession(session.id)
  if (workspace === undefined) return undefined
  const { defaultEnvironmentId } = workspace
  return registry.environments.mainDirectory(defaultEnvironmentId) === main ? { id: defaultEnvironmentId } : undefined
}
