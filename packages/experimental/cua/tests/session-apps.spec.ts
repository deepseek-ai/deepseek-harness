/** Pure live-application transitions deduplicate by `appId`, track active operators, and project status. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it } from 'vitest'
import type { CuaApplicationId } from '../src/access-types.ts'
import {
  EMPTY_SESSION_APPS,
  EMPTY_TRACKED_APPS,
  markOperatorStopped,
  projectSessionApps,
  recordAppAccess,
  sameSessionApps,
  SESSION_APP_ACTIVE_MS,
} from '../src/session-apps.ts'

const APP_A = 'a'.repeat(64) as CuaApplicationId
const APP_B = 'b'.repeat(64) as CuaApplicationId
const APP_C = 'c'.repeat(64) as CuaApplicationId
const MAIN = 'session-main' as SessionId
const SUB = 'session-sub' as SessionId

it('records applications in first-seen order, deduplicates by appId, and tracks active operators', () => {
  const first = recordAppAccess(EMPTY_TRACKED_APPS, { appId: APP_A, appName: 'Notes' }, MAIN, true, 1000)
  expect(first).toEqual([{
    appId: APP_A, appName: 'Notes', lastUsedAt: 1000,
    activeOperators: { [MAIN]: 1000 }, operatorSessions: [MAIN],
  }])

  const second = recordAppAccess(first, { appId: APP_B, appName: 'Safari' }, SUB, false, 2000)
  expect(second[1]).toEqual({
    appId: APP_B, appName: 'Safari', lastUsedAt: 2000,
    activeOperators: {}, operatorSessions: [SUB],
  })

  // A subsequent window operation on the same app from a subagent updates the existing app row in place.
  const touchedBySub = recordAppAccess(second, { appId: APP_A, appName: 'Notes' }, SUB, true, 3000)
  expect(touchedBySub).toHaveLength(2)
  expect(touchedBySub[0]).toEqual({
    appId: APP_A, appName: 'Notes', lastUsedAt: 3000,
    activeOperators: { [MAIN]: 1000, [SUB]: 3000 }, operatorSessions: [MAIN, SUB],
  })

  // Repeating from an already-recorded operator with operatorRunning=false clears only that operator from activeOperators.
  const settledMain = recordAppAccess(touchedBySub, { appId: APP_A, appName: 'Apple Notes' }, MAIN, false, 4000)
  expect(settledMain[0]).toEqual({
    appId: APP_A, appName: 'Apple Notes', lastUsedAt: 4000,
    activeOperators: { [SUB]: 3000 }, operatorSessions: [MAIN, SUB],
  })
})

it('marks stopped operators inactive without modifying unrelated applications', () => {
  const list = recordAppAccess(
    recordAppAccess(EMPTY_TRACKED_APPS, { appId: APP_A, appName: 'Notes' }, MAIN, true, 1000),
    { appId: APP_B, appName: 'Safari' }, SUB, true, 2000,
  )
  expect(markOperatorStopped(list, 'other' as SessionId)).toBe(list)
  const afterMain = markOperatorStopped(list, MAIN)
  expect(afterMain[0]!.activeOperators).toEqual({})
  expect(afterMain[1]).toBe(list[1])
})

it('projects running, done, and inactive statuses and computes the earliest active expiry', () => {
  expect(projectSessionApps(EMPTY_TRACKED_APPS, MAIN, () => true, 1000)).toEqual({
    apps: EMPTY_SESSION_APPS,
    nextExpiryAt: undefined,
  })
  let list = recordAppAccess(EMPTY_TRACKED_APPS, { appId: APP_A, appName: 'Notes' }, MAIN, true, 1000)
  list = recordAppAccess(list, { appId: APP_A, appName: 'Notes' }, SUB, true, 5000)
  list = recordAppAccess(list, { appId: APP_B, appName: 'Safari' }, MAIN, true, 2000)
  list = recordAppAccess(list, { appId: APP_C, appName: 'Finder' }, MAIN, true, 6000)

  // All apps have handles: APP_B expires earliest at 2000 + 60s, while APP_C expires later at 6000 + 60s.
  const active = projectSessionApps(list, MAIN, () => true, 10_000)
  expect(active.apps.map(a => [a.appId, a.status])).toEqual([[APP_A, 'running'], [APP_B, 'running'], [APP_C, 'running']])
  expect(active.nextExpiryAt).toBe(2000 + SESSION_APP_ACTIVE_MS)

  // At 2000 + 60s, APP_B ages out to done while APP_A and APP_C stay running (APP_A expires next at 5000 + 60s).
  const partial = projectSessionApps(list, MAIN, () => true, 2000 + SESSION_APP_ACTIVE_MS)
  expect(partial.apps.map(a => [a.appId, a.status])).toEqual([[APP_A, 'running'], [APP_B, 'done'], [APP_C, 'running']])
  expect(partial.nextExpiryAt).toBe(5000 + SESSION_APP_ACTIVE_MS)

  // Without a handle for APP_A, it becomes inactive even within 60s.
  const missingHandle = projectSessionApps(list, MAIN, (_sessions, appId) => appId !== APP_A, 10_000)
  expect(missingHandle.apps.map(a => [a.appId, a.status])).toEqual([[APP_A, 'inactive'], [APP_B, 'running'], [APP_C, 'running']])
  expect(missingHandle.nextExpiryAt).toBe(2000 + SESSION_APP_ACTIVE_MS)

  // After all active apps age out, nextExpiryAt is undefined.
  const aged = projectSessionApps(list, MAIN, () => true, 6000 + SESSION_APP_ACTIVE_MS)
  expect(aged.apps.map(a => [a.appId, a.status])).toEqual([[APP_A, 'done'], [APP_B, 'done'], [APP_C, 'done']])
  expect(aged.nextExpiryAt).toBeUndefined()
})

it('compares projected application lists by every wire field', () => {
  const base = [{ appId: APP_A, appName: 'Notes', lastUsedAt: 1000, status: 'running' as const }]
  expect(sameSessionApps(base, [{ ...base[0]! }])).toBe(true)
  expect(sameSessionApps(base, [])).toBe(false)
  expect(sameSessionApps(base, [{ ...base[0]!, status: 'done' }])).toBe(false)
  expect(sameSessionApps(base, [{ ...base[0]!, lastUsedAt: 2000 }])).toBe(false)
  expect(sameSessionApps(base, [{ ...base[0]!, appName: 'Other' }])).toBe(false)
  expect(sameSessionApps(base, [{ ...base[0]!, appId: APP_B }])).toBe(false)
})
