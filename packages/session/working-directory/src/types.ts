/**
 * Import-free type declarations of the working-directory Session projections and of the values the service
 * records, for Client programs that read them.
 * @module @deepseek-ai/dsh-working-directory/types
 */

import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/** The non-local tool environment a Session's following tool calls target, and the directory they run in there. */
export interface WorkingDirectoryEnvironment {
  /** Handle of the execution environment. */
  readonly id: string
  /** Absolute directory in that environment. */
  readonly cwd: string
}

/** The saved environment a Session follows, with the other directories the Session copied from it. */
export interface WorkingDirectoryEnvProfile {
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
     * Tool environment the Session's last `workspace-root/change` selected, or null while its tool calls run in the
     * local environment. Only an open Session carries it; a Session list row does not.
     */
    workingDirectoryEnvironment: SessionProjectionSummaryExcluded<WorkingDirectoryEnvironment> | null
  }
}
