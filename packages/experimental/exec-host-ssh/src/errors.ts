/** Structured failures owned by the SSH execution-host provider. */

import { EXEC_HOST_DAEMON_UPGRADE_REQUIRED } from '@deepseek-ai/dsh-exec-host'
import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Stable failure categories for SSH prerequisites, daemon installation and file copies. */
export type SshExecHostErrorCode =
  | 'EXEC_HOST_SSH_NODE_NOT_FOUND'
  | 'EXEC_HOST_SSH_DEPENDENCY_MISSING'
  | 'EXEC_HOST_SSH_NODE_UNSUPPORTED'
  | 'EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED'
  | 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE'
  | 'EXEC_HOST_SSH_BOOTSTRAP_FAILED'
  | 'EXEC_HOST_SSH_COPY_FAILED'
  /** No retry can succeed: a person must upgrade one side's protocol or choose another daemon path. */
  | typeof EXEC_HOST_DAEMON_UPGRADE_REQUIRED

/**
 * A destination or local prerequisite failure with a machine-readable category. `EXEC_HOST_DAEMON_UPGRADE_REQUIRED`
 * names the protocol pair rather than a transport prerequisite, so it carries no transport prefix, and it is the one
 * category no retry can resolve: the provider that reported it stops attempting connections for that execution host.
 */
export class SshExecHostError extends HarnessError {
  /**
   * @param code - stable failure category.
   * @param message - affected host or artifact and the required correction.
   * @param options - original failure, when available.
   */
  constructor(code: SshExecHostErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}
