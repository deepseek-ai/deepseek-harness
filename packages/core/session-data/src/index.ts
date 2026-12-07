/**
 * Session data layer: the read-only and writable views of one Session's
 * header, inherited cut, and event log; the array-backed implementations; and
 * the abstract `ctx.sessionData` service that creates and opens data. A
 * persistence plugin provides the service; this package is not a plugin.
 * Loading it also augments the `Session` and `SessionStore` interfaces with
 * `readonlyView` and the Store's data construction methods.
 *
 * @module @deepseek-ai/dsh-session-data
 */

import './augment-session.ts'
import './augment.ts'

export {
  buildForkCreation, SESSION_DATA_CORRUPT, SESSION_DATA_READONLY, SESSION_DATA_SERVICE_UNAVAILABLE, SESSION_STATE_INVALID_PERSISTED_FORM,
  SESSION_STATE_UNREGISTERED, SessionDataService,
} from './data.ts'
export { SESSION_STATE_LOG_GAP, SESSION_STATE_VERSION_CONFLICT } from './state.ts'
export type {
  BuildForkCreationResult, ReadonlySessionData, SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions,
  SessionForkMeta, SessionForkOptions, SessionStateDefinition, SessionStateEntry, SessionStateHandle, SessionStateKeySelection,
  SessionStateMeta, SessionStateRegistration, SessionStateRegistrationResult, SessionStateSnapshot, SessionStoredStateRows,
} from './data.ts'
export { appendInheritedSeedMarker, ArraySessionData, ReadonlyArraySessionData } from './data-array.ts'
