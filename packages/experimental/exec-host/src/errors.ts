/** Failures of execution host runs. @module */

import { HarnessError } from '@deepseek-ai/dsh-llm'
import { EXEC_HOST_DAEMON_UPGRADE_REQUIRED, EXEC_HOST_PROTOCOL_UNSUPPORTED } from './protocol.ts'
import { SANDBOX_DENIED, SANDBOX_UNAVAILABLE } from './sandbox.ts'
import type { ExecHostRemoteFailure } from './types.ts'

export { SANDBOX_DENIED, SANDBOX_UNAVAILABLE }

/**
 * Failure classes of a run:
 * - `EXEC_HOST_UNREACHABLE`: the daemon could not be reached, refused the handshake or did not connect in time; nothing ran remotely.
 * - `EXEC_HOST_OUTCOME_UNKNOWN`: the connection closed after the run was sent; its remote effects are unknown.
 * - `EXEC_HOST_RUN_STOPPED`: a call with `awaitStop` was cancelled, and either it was never sent or the daemon
 *   reported the run ended once every process it started had ended; effects it completed before stopping remain.
 * - `EXEC_HOST_REQUEST_REFUSED`: the run was not sent: too many outstanding runs, or its source, arguments and method
 *   names cannot be structured-cloned or exceed `maxMessageBytes`.
 * - `EXEC_HOST_RUN_FAILED`: the remote function threw, its worker thread failed or exited, or the daemon could not
 *   send its result; `remote` describes which.
 * - `EXEC_HOST_INVALID_RESULT`: the remote function's result failed the run's result validation.
 * - `EXEC_HOST_DISPOSED`: the service was disposed.
 * - `EXEC_HOST_COPY_FAILED`: a file copy was refused, failed, or ended without confirmation; its destination is not usable.
 * - `EXEC_HOST_PROTOCOL_UNSUPPORTED`: the two ends cannot work together — different protocol majors, or a daemon that
 *   lacks a capability this host requires; nothing ran.
 * - `EXEC_HOST_DAEMON_UPGRADE_REQUIRED`: a transport found a daemon file that only a person can reconcile; it reports
 *   this code instead of retrying, and the execution host keeps failing until the operator acts.
 * - `SANDBOX_UNAVAILABLE`: the execution host cannot enforce the run's confined sandbox policy; nothing ran unconfined.
 */
export type ExecHostErrorCode =
  | 'EXEC_HOST_UNREACHABLE'
  | 'EXEC_HOST_OUTCOME_UNKNOWN'
  | 'EXEC_HOST_RUN_STOPPED'
  | 'EXEC_HOST_REQUEST_REFUSED'
  | 'EXEC_HOST_RUN_FAILED'
  | 'EXEC_HOST_INVALID_RESULT'
  | 'EXEC_HOST_DISPOSED'
  | 'EXEC_HOST_COPY_FAILED'
  | typeof EXEC_HOST_PROTOCOL_UNSUPPORTED
  | typeof EXEC_HOST_DAEMON_UPGRADE_REQUIRED
  | typeof SANDBOX_UNAVAILABLE

/** A run failed for the reason its `code` names; transports' own `HarnessError` failures pass through unwrapped. */
export class ExecHostError extends HarnessError {
  declare readonly code: ExecHostErrorCode
  /**
   * For `EXEC_HOST_RUN_FAILED`, the name, message and string code of the error the remote function threw, or of the
   * failure of its worker thread or of the daemon to send its result; for `SANDBOX_UNAVAILABLE` the daemon's refusal of a
   * command it could not confine. Otherwise undefined.
   */
  readonly remote: ExecHostRemoteFailure | undefined

  /**
   * @param message - human-readable failure, including the transport's end reason when known.
   * @param code - the failure class.
   * @param options - the original failure as `cause`, and the remote error of a failed run.
   */
  constructor(message: string, code: ExecHostErrorCode, options?: ErrorOptions & { readonly remote?: ExecHostRemoteFailure }) {
    super(message, code, options)
    this.remote = options?.remote
  }
}
