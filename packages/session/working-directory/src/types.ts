/**
 * Import-free type declarations of the working-directory Session projections and of the values the service
 * records, for Client programs that read them.
 * @module @deepseek-ai/dsh-working-directory/types
 */

import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/** The non-local execution host a Session's following tool calls target, and the directory they run in there. */
export interface WorkingDirectoryHost {
  /** Handle of the execution host. */
  readonly id: string
  /** Absolute directory on that host. */
  readonly cwd: string
}

/** The saved environment a Session follows, with the other directories the Session copied from it. */
export interface WorkingDirectoryEnvironment {
  /** Identity of the saved environment; the registry that stores environments owns its meaning. */
  readonly id: string
  /**
   * Absolute local directories of the environment besides the Session's own, as the environment listed them
   * when the Session last copied them. The list is complete: a directory absent from it left the environment.
   */
  readonly additionalRoots: readonly string[]
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Recorded directory of the Session for observations, or null when none is recorded. */
    workingDirectory: string | null
    /**
     * Execution host the Session's last `workspace-root/change` selected, or null while its tool calls run on the
     * local host. Only an open Session carries it; a Session list row does not.
     */
    workingDirectoryHost: SessionProjectionSummaryExcluded<WorkingDirectoryHost> | null
  }
}
