/**
 * Module augmentation of the Session definition with `readonlyView`, which
 * reads this Session's data. A program that calls the member must load this
 * package.
 * @module @deepseek-ai/dsh-session-data/augment-session
 */

import type { ReadonlySessionData } from './data.ts'

declare module '@deepseek-ai/dsh-session' {
  interface Session {
    /**
     * Return the read-only view of this Session's data: the same object on every
     * call, sharing the log and seeing later appends.
     * @returns the data's view.
     */
    readonlyView(): ReadonlySessionData
  }
}
