/** Typed failures the forge registry and its providers throw. */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every machine-routable failure the forge registry and its providers throw. `FORGE_INVALID_ARGUMENT`: a caller passed
 * a value outside a documented constraint, such as a malformed commit object name or a list limit out of range; correct
 * the argument. `FORGE_PROVIDER_UNAVAILABLE`: no provider is registered for the forge family the call names; enable
 * the family's provider plugin, or call again after `forge/providers-changed`.
 */
export const FORGE_ERROR_CODES = ['FORGE_INVALID_ARGUMENT', 'FORGE_PROVIDER_UNAVAILABLE'] as const

/** One forge failure code. */
export type ForgeErrorCode = typeof FORGE_ERROR_CODES[number]

/** Typed forge failure; `code` is one of {@link FORGE_ERROR_CODES}. */
export class ForgeError extends HarnessError {
  override readonly code: ForgeErrorCode

  /**
   * @param message - readable failure text.
   * @param code - failure class a consumer routes on.
   * @param options - the cause, when a lower-level error led to this failure.
   */
  constructor(message: string, code: ForgeErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ForgeError'
    this.code = code
  }
}
