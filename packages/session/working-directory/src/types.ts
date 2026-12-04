/**
 * Import-free type declarations of the `workingDirectory` Session projection, for Client programs that read it.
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
