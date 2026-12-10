/**
 * Import-free type declarations of the `workingDirectory` Session projection, for Client programs that read it.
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
