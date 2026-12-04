/** Structured failures owned by the SSH execution-environment provider. */

import { ENVIRONMENT_DAEMON_UPGRADE_REQUIRED } from '@deepseek-ai/dsh-environment'
import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Stable failure categories for SSH prerequisites and daemon installation. */
export type SshEnvironmentErrorCode =
  | 'ENVIRONMENT_SSH_NODE_NOT_FOUND'
  | 'ENVIRONMENT_SSH_DEPENDENCY_MISSING'
  | 'ENVIRONMENT_SSH_NODE_UNSUPPORTED'
  | 'ENVIRONMENT_SSH_DAEMON_INCOMPATIBLE'
  | 'ENVIRONMENT_SSH_BOOTSTRAP_FAILED'
  /** No retry can succeed: a person must upgrade one side's protocol or choose another daemon path. */
  | typeof ENVIRONMENT_DAEMON_UPGRADE_REQUIRED

/**
 * A destination or local prerequisite failure with a machine-readable category. `ENVIRONMENT_DAEMON_UPGRADE_REQUIRED`
 * names the protocol pair rather than a transport prerequisite, so it carries no transport prefix, and it is the one
 * category no retry can resolve: the provider that reported it stops attempting connections for that environment.
 */
export class SshEnvironmentError extends HarnessError {
  /**
   * @param code - stable failure category.
   * @param message - affected host or artifact and the required correction.
   * @param options - original failure, when available.
   */
  constructor(code: SshEnvironmentErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}
