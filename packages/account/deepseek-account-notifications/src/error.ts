/** The failure type of account notification requests. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Failure codes of {@link AccountNotificationError}. */
export type AccountNotificationErrorCode =
  /** The request got no response, an unsuccessful status, or a body that is no answer of the account APIs. */
  | 'ACCOUNT_NOTIFICATION_REQUEST_FAILED'
  /** The API answered a business failure, or data outside the fields this package reads. */
  | 'ACCOUNT_NOTIFICATION_INVALID_ANSWER'

/** A notification request that did not produce a usable answer; `message` never contains response content. */
export class AccountNotificationError extends HarnessError {
  declare readonly code: AccountNotificationErrorCode

  /**
   * @param message - what failed.
   * @param code - the failure class.
   * @param options - the underlying failure.
   */
  constructor(message: string, code: AccountNotificationErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    // Consumers quote this name in their own diagnostics, so it does not follow a bundler's class renaming.
    this.name = 'AccountNotificationError'
  }
}
