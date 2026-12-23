/** Typed failures the forge registry and its providers throw. */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Every {@link ForgeError} code. */
export const FORGE_ERROR_CODES = ['FORGE_INVALID_ARGUMENT', 'FORGE_PROVIDER_UNAVAILABLE'] as const

/** One {@link ForgeError} code. */
export type ForgeErrorCode = typeof FORGE_ERROR_CODES[number]

/**
 * Failure of a call on the forge registry or on a provider, which a caller routes on by `code`:
 * - `FORGE_INVALID_ARGUMENT` — the caller passed a value outside a documented constraint, such as a malformed commit
 *   object name, a repository name the host does not permit, or a list limit out of range; correct the argument.
 * - `FORGE_PROVIDER_UNAVAILABLE` — no provider is registered for the forge family the call names; enable the family's
 *   provider plugin, or call again after `forge/providers-changed`.
 *
 * A Config value or a provider registration that the registry refuses, and a host answer a provider cannot use, throw
 * a plain `Error`.
 */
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
