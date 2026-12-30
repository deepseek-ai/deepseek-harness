/** CI retry policy for the Vitest unit and coverage projects. */
import { type RunnerTestCase, TestRunner } from 'vitest'

/** Preserve the first failed attempt until the same case actually passes. */
export default class SpecRunner extends TestRunner {
  override async onBeforeRunTask(test: RunnerTestCase): Promise<void> {
    await super.onBeforeRunTask(test)
    // Vitest inverts test.fails only after its retry loop. Only ordinary tests inherit the CI default.
    if (!test.fails) test.retry ??= 1
  }

  /** Vitest otherwise discards earlier errors and the retry count when finalizing a skip. */
  onAfterRetryTask(test: RunnerTestCase): void {
    const result = test.result
    if (!result?.retryCount || !result.errors?.length) return
    // A cleanup error after skip() sets state back to fail but leaves Vitest's pending flag.
    if (result.state === 'skip' || ('pending' in result && result.pending)) {
      result.state = 'fail'
      if ('pending' in result) delete result.pending
    }
  }
}
