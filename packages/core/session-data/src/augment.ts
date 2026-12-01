/**
 * Module augmentation of the Session definition interfaces with the members
 * that read and wrap Session data: `Session.readonlyView` and
 * `SessionStore.prepareFromData`. The augmentations apply to `dsh-session`
 * interfaces; a program that calls these members must load this package.
 * @module @deepseek-ai/dsh-session-data/augment
 */

import type { ReadonlySessionData, SessionData } from './data.ts'

declare module '@deepseek-ai/dsh-session' {
  interface Session {
    /**
     * Return the read-only view of this Session's data: the same object on every
     * call, sharing the log and seeing later appends.
     * @returns the data's view.
     */
    readonlyView(): ReadonlySessionData
  }

  interface SessionStore {
    /**
     * Construct a store-owned, unentered Session from data that no other Session
     * was constructed from, with the store's message interpreters. Pairs with
     * `enter` + `announce` like `prepare`.
     * @param data - writable data; the caller still owns it when this throws.
     * @param options.mode - `create` for new data, `restore` for opened stored data.
     * @param options.seeded - whether the creator supplied a seed, including an empty one; omitted means restored or non-empty data.
     * @returns the store-owned session, not yet entered and read-only until announced.
     * @throws if a session with the data's id already exists or surface replay fails.
     */
    prepareFromData(data: SessionData, options: { readonly mode: 'create' | 'restore'; readonly seeded?: boolean }): import('@deepseek-ai/dsh-session').Session
  }
}
