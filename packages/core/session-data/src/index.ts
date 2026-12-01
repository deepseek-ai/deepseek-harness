/**
 * Session data layer: the read-only and writable views of one Session's
 * header, inherited cut, and event log; the array-backed implementations; and
 * the abstract `ctx.sessionData` service that creates and opens data. A
 * persistence plugin provides the service; this package is not a plugin.
 * Loading it also augments the `Session` and `SessionStore` interfaces with
 * `readonlyView` and `prepareFromData`.
 *
 * @module @deepseek-ai/dsh-session-data
 */

import './augment.ts'

export { SESSION_DATA_CORRUPT, SESSION_DATA_READONLY, SessionDataService } from './data.ts'
export type {
  ReadonlySessionData, SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions, SessionStateDefinition,
} from './data.ts'
export { appendInheritedSeedMarker, ArraySessionData, ReadonlyArraySessionData } from './data-array.ts'
