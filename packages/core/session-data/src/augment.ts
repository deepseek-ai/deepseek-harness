/**
 * Module augmentation of the SessionStore definition with `prepare`, which
 * constructs over Session data. A program that calls the member must load
 * this package.
 * @module @deepseek-ai/dsh-session-data/augment
 */

import type { SessionData } from './data.ts'
import type { Session, SessionConstructionOptions } from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/dsh-session' {
  interface SessionStore {
    /**
     * Construct a store-owned, unentered Session from data that no other Session
     * was constructed from, with the store's message interpreters. Does not
     * flush; the caller retains ownership and pairs this with data flush,
     * `enter`, and `announce`.
     * @param data - writable data; the caller still owns it when this throws.
     * @param options.mode - `create` for new data, `restore` for opened stored data.
     * @returns the store-owned session, not yet entered and read-only until announced.
     * @throws if a session with the data's id already exists or surface replay fails.
     */
    prepare(data: SessionData, options: SessionConstructionOptions): Session
  }
}

/** The Session interface this package augments. */
export type { Session }
