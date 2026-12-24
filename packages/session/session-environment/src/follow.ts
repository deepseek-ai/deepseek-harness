/**
 * Which directories of a followed environment are a Session's other directories, decided from the registry's
 * current records. The module holds no state and performs no I/O.
 * @module
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { EnvironmentId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'

/** The registry reads the plugin makes. */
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
