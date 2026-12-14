/** Capture failures carry a code the Client localizes; native text stays a diagnostic. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { HelperError } from './protocol.ts'
import type { AppCastFailureCode } from '../types.ts'

/** A capture failure with a stable classification. */
export class AppCastError extends HarnessError {
  /**
   * @param code - Classification the Client shows to the person.
   * @param message - Credential-free diagnostic.
   * @param options - Original failure when one exists.
   */
  constructor(override readonly code: AppCastFailureCode | 'window-not-found', message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AppCastError'
  }
}

/**
 * The failure a capture reports for an error of unknown origin; the helper's own codes classify, anything else is generic.
 * @param error Error the capture ended with.
 * @returns The error itself when already classified, otherwise a classified wrapper whose cause is the error.
 */
export function failureOf(error: unknown): AppCastError {
  if (error instanceof AppCastError) return error
  const message = error instanceof Error ? error.message : String(error)
  const code = error instanceof HelperError ? error.details.code : undefined
  switch (code) {
    case 'permission-denied': return new AppCastError('screen-recording-required', message, { cause: error })
    case 'window-not-found': return new AppCastError('window-not-found', message, { cause: error })
    default: return new AppCastError('capture-failed', message, { cause: error })
  }
}
