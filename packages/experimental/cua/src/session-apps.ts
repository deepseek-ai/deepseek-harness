/** Pure transitions and status projection for live Computer Use applications shown in the Session panel. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CuaApplicationId, CuaSessionApp, CuaSessionAppStatus } from './access-types.ts'

/** How long an application stays `running` after its latest qualifying operation while an operating Session is running. */
export const SESSION_APP_ACTIVE_MS = 60_000

/** Application identity and display name from a dispatched CUA window or `launchApp` operation. */
export interface CuaAppAccessTarget {
  /** Application whose consent admitted the operation. */
  readonly appId: CuaApplicationId
  /** Application name from the authorization that admitted the operation. */
  readonly appName: string
}

/** Internal tracking entry for one live application operated on by a Session or its descendant subagents. */
export interface TrackedSessionApp {
  readonly appId: CuaApplicationId
  readonly appName: string
  readonly lastUsedAt: number
  /** Latest qualifying operation timestamp per operator Session whose handle has not closed since that operation. */
  readonly recentOperations: Readonly<Record<string, number>>
  /** Every Session (the owning Session or a descendant subagent) that operated this application. */
  readonly operatorSessions: readonly SessionId[]
}

/** Shared empty tracked list for Sessions without recorded application operations. */
export const EMPTY_TRACKED_APPS: readonly TrackedSessionApp[] = []

/** Shared empty wire list for Sessions without recorded application operations. */
export const EMPTY_SESSION_APPS: readonly CuaSessionApp[] = []

/**
 * Record one admitted window or `launchApp` operation, keeping one row per `appId` in first-seen order.
 * @param current - tracked applications for the owning Session before this event.
 * @param event - admitted application target metadata.
 * @param operatorSessionId - Session (the owning Session or a descendant subagent) that dispatched the operation.
 * @param time - wall-clock Unix epoch milliseconds of this operation.
 * @returns the next tracked application list.
 */
export function recordAppAccess(
  current: readonly TrackedSessionApp[],
  event: CuaAppAccessTarget,
  operatorSessionId: SessionId,
  time: number,
): readonly TrackedSessionApp[] {
  const known = current.findIndex(entry => entry.appId === event.appId)
  const existing = known === -1 ? undefined : current[known]
  const operatorKey = String(operatorSessionId)
  const recentOperations: Readonly<Record<string, number>> = {
    ...existing?.recentOperations,
    [operatorKey]: time,
  }
  let operatorSessions: readonly SessionId[]
  if (existing === undefined) {
    operatorSessions = [operatorSessionId]
  } else if (existing.operatorSessions.includes(operatorSessionId)) {
    operatorSessions = existing.operatorSessions
  } else {
    operatorSessions = [...existing.operatorSessions, operatorSessionId]
  }
  const row: TrackedSessionApp = {
    appId: event.appId,
    appName: event.appName,
    lastUsedAt: time,
    recentOperations,
    operatorSessions,
  }
  if (existing === undefined) return [...current, row]
  return current.map((entry, index) => index === known ? row : entry)
}

/**
 * Remove recent-operation records whose operator handle closed or whose operator Session was disposed.
 * @param current - tracked applications for one owning Session.
 * @param keep - returns true for operator records that remain valid.
 * @returns the updated list, or `current` when every record remains valid.
 */
export function pruneSessionAppOperations(
  current: readonly TrackedSessionApp[],
  keep: (operatorId: SessionId, appId: CuaApplicationId) => boolean,
): readonly TrackedSessionApp[] {
  let changed = false
  const next: TrackedSessionApp[] = []
  for (const entry of current) {
    const kept: Record<string, number> = {}
    let entryChanged = false
    for (const [operatorKey, operatedAt] of Object.entries(entry.recentOperations)) {
      if (keep(operatorKey as SessionId, entry.appId)) kept[operatorKey] = operatedAt
      else entryChanged = true
    }
    if (entryChanged) {
      changed = true
      next.push({ ...entry, recentOperations: kept })
    } else {
      next.push(entry)
    }
  }
  return changed ? next : current
}

/**
 * Project tracked applications into wire rows with computed `running` / `done` / `inactive` status and the earliest
 * timestamp at which a currently `running` application will age out of its 60-second active window.
 * @param current - tracked applications for one owning Session.
 * @param sessionId - owning Session id.
 * @param hasHandle - checks whether any Session in `sessions` currently holds an active handle for `appId`.
 * @param isSessionRunning - checks whether an operating Session currently has an open turn.
 * @param now - current wall-clock Unix epoch milliseconds.
 * @returns wire rows and the next expiry timestamp in epoch ms, or undefined when no application is `running`.
 */
export function projectSessionApps(
  current: readonly TrackedSessionApp[],
  sessionId: SessionId,
  hasHandle: (sessions: ReadonlySet<SessionId>, appId: CuaApplicationId) => boolean,
  isSessionRunning: (sessionId: SessionId) => boolean,
  now: number,
): {
  readonly apps: readonly CuaSessionApp[]
  readonly nextExpiryAt: number | undefined
} {
  if (current.length === 0) return { apps: EMPTY_SESSION_APPS, nextExpiryAt: undefined }
  let nextExpiryAt: number | undefined
  const apps = current.map((entry): CuaSessionApp => {
    const sessions = new Set<SessionId>([sessionId, ...entry.operatorSessions])
    let status: CuaSessionAppStatus = 'inactive'
    if (hasHandle(sessions, entry.appId)) {
      let latestActiveAt: number | undefined
      for (const [operatorKey, operatedAt] of Object.entries(entry.recentOperations)) {
        const operatorId = operatorKey as SessionId
        if (
          now - operatedAt < SESSION_APP_ACTIVE_MS
          && isSessionRunning(operatorId)
          && hasHandle(new Set([operatorId]), entry.appId)
          && (latestActiveAt === undefined || operatedAt > latestActiveAt)
        ) {
          latestActiveAt = operatedAt
        }
      }
      if (latestActiveAt !== undefined) {
        status = 'running'
        const expiry = latestActiveAt + SESSION_APP_ACTIVE_MS
        if (nextExpiryAt === undefined || expiry < nextExpiryAt) nextExpiryAt = expiry
      } else {
        status = 'done'
      }
    }
    return {
      appId: entry.appId,
      appName: entry.appName,
      lastUsedAt: entry.lastUsedAt,
      status,
    }
  })
  return { apps, nextExpiryAt }
}

/**
 * Whether two projected wire application lists contain identical rows in the same order.
 * @param left - previously published application list.
 * @param right - newly projected application list.
 * @returns true when both lists are field-equal.
 */
export function sameSessionApps(
  left: readonly CuaSessionApp[],
  right: readonly CuaSessionApp[],
): boolean {
  if (left.length !== right.length) return false
  return left.every((a, index) => {
    const b = right[index] as CuaSessionApp
    return a.appId === b.appId
      && a.appName === b.appName
      && a.lastUsedAt === b.lastUsedAt
      && a.status === b.status
  })
}
