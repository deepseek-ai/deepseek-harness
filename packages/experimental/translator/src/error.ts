/** Safe translation diagnostics that never include submitted text or response bodies. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { TranslationErrorCode } from './types.ts'

/** Configuration, storage, model or translation request failure. */
export class TranslationError extends HarnessError {
  declare readonly code: TranslationErrorCode

  /**
   * @param code - failure classification independent of localized UI wording.
   * @param message - diagnostic without source text or provider response content.
   * @param options - optional cause for Host diagnostics.
   */
  constructor(code: TranslationErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'TranslationError'
  }
}
