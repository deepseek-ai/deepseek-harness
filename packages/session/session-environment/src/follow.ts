/**
 * What a Session's log should record about the saved environment it follows, decided from the registry's
 * current records. The module holds no state and performs no I/O.
 * @module
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session } from '@deepseek-ai/dsh-session'
import type { WorkingDirectoryEnvironment } from '@deepseek-ai/dsh-working-directory'
import type { Environment, EnvironmentId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'

/** The registry reads the decision needs. */
export type EnvironmentSource = Pick<WorkspaceRegistry, 'environments' | 'resolveBySession'>

/** Whether two directory lists hold the same directories, in any order. */
function sameDirectories(left: readonly string[], right: readonly string[]): boolean {
  const known = new Set(left)
  return known.size === new Set(right).size && right.every(directory => known.has(directory))
}

/** The directories of an environment besides a Session's main folder, in the environment's order. */
function otherDirectories(profile: Environment, main: string | undefined): string[] {
  return profile.resources.map(resource => resource.path).filter(path => path !== main)
}

/**
 * Decide the record of a Session that already follows an environment. A deleted environment leaves the
 * record as it is, and so does a resource list that differs from the recorded one in order only.
 * @param registry - the saved environments.
 * @param recorded - what the Session's log records.
 * @param main - physical main folder of the Session, or undefined when its header records no directory.
 * @returns `recorded` itself when nothing changes, otherwise the record to write.
 */
function refreshed(
  registry: EnvironmentSource, recorded: WorkingDirectoryEnvironment, main: string | undefined,
): WorkingDirectoryEnvironment {
  const profile = registry.environments.get(brandString<EnvironmentId>(recorded.id))
  if (profile === undefined) return recorded
  const additionalRoots = otherDirectories(profile, main)
  return sameDirectories(recorded.additionalRoots, additionalRoots) ? recorded : { id: recorded.id, additionalRoots }
}

/**
 * Decide the first record of a Session whose log names no environment: the default environment of the
 * workspace that accounts the Session, when the Session started in that environment's main directory.
 * @param registry - the workspaces and saved environments.
 * @param session - the Session.
 * @param main - physical main folder of the Session, or undefined when its header records no directory.
 * @returns the record to write, or undefined when the Session follows no environment.
 */
function adopted(registry: EnvironmentSource, session: Session, main: string | undefined): WorkingDirectoryEnvironment | undefined {
  const workspace = registry.resolveBySession(session.id)
  if (workspace === undefined) return undefined
  const { defaultEnvironmentId } = workspace
  if (registry.environments.mainDirectory(defaultEnvironmentId) !== main) return undefined
  return { id: defaultEnvironmentId, additionalRoots: otherDirectories(registry.environments.require(defaultEnvironmentId), main) }
}

/**
 * Decide what a Session's log should record about the saved environment it follows.
 * @param registry - the workspaces and saved environments.
 * @param session - the Session.
 * @param recorded - what the Session's log records now, or undefined when it names no environment.
 * @param main - physical main folder of the Session, or undefined when its header records no directory.
 * @returns `recorded` itself when the log is current, otherwise the record to write.
 */
export function followedEnvironment(
  registry: EnvironmentSource, session: Session, recorded: WorkingDirectoryEnvironment | undefined, main: string | undefined,
): WorkingDirectoryEnvironment | undefined {
  return recorded === undefined ? adopted(registry, session, main) : refreshed(registry, recorded, main)
}
