/** Safe translation diagnostics that never include submitted text or response bodies. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { TranslationErrorCode } from './types.ts'

/** Provider failure or configured request/response limit rejection. */
export class TranslationError extends HarnessError {
  declare readonly code: TranslationErrorCode

  /**
   * @param code - failure classification independent of localized UI wording.
   * @param message - diagnostic without source text or provider response content.
   */
  constructor(code: TranslationErrorCode, message: string) {
    super(message, code)
  }
}
