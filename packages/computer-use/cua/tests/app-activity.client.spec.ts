/** Computer Use Session panel activity projection, status labels, and optional custom app icons. */
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it, vi } from 'vitest'
import type { CuaApplicationId, CuaSessionApp } from '../src/access-types.ts'
import { appIconAddress } from '../src/client/app-icon-resource.ts'
import { observeSessionAppsActivity, sessionAppActivities } from '../src/client/app-activity.ts'
import { sessionAppsAddress } from '../src/client/session-apps-resource.ts'

const APP_A = 'a'.repeat(64) as CuaApplicationId
const APP_B = 'b'.repeat(64) as CuaApplicationId
const APP_C = 'c'.repeat(64) as CuaApplicationId
const SESSION = 'session-apps' as SessionId
const EN = { active: 'Active', idle: 'Idle', finished: 'Finished' }
const ZH = { active: '操作中', idle: '空闲', finished: '已结束' }

it('sorts newest-first, maps status text and trailing values, and includes icon only when resolved', () => {
  const input: readonly CuaSessionApp[] = [
    { appId: APP_A, appName: '  Notes  ', lastUsedAt: 1000, status: 'done' },
    { appId: APP_B, appName: 'Safari', lastUsedAt: 3000, status: 'running' },
    { appId: APP_C, appName: 'Finder', lastUsedAt: 2000, status: 'inactive' },
  ]
  const items = sessionAppActivities(input, EN, id => id === APP_B ? 'data:image/png;base64,BBBB' : undefined)
  expect(input.map(app => app.appId)).toEqual([APP_A, APP_B, APP_C])
  expect(items).toEqual([
    {
      id: String(APP_B),
      status: 'running',
      text: 'Safari',
      icon: 'data:image/png;base64,BBBB',
      time: 'Active',
      details: { statusText: 'Active' },
    },
    {
      id: String(APP_C),
      status: 'inactive',
      text: 'Finder',
      time: 'Finished',
      details: { statusText: 'Finished' },
    },
    {
      id: String(APP_A),
      status: 'done',
      text: 'Notes',
      time: 1000,
      details: { statusText: 'Idle' },
    },
  ])
})

it('observes session apps, per-app icon resources, and locale changes with memoized snapshots and clean teardown', () => {
  const snap = <T>(status: ResourceSnapshot<T>['status'], value?: T): ResourceSnapshot<T> => ({
    status, value, failure: undefined,
  })
  const appsStore = createSnapshotStore<ResourceSnapshot<readonly CuaSessionApp[]>>(snap('loading'))
  const iconStores = new Map<string, ReturnType<typeof createSnapshotStore<ResourceSnapshot<string | null>>>>()
  const iconUnsubscribes = new Map<string, ReturnType<typeof vi.fn>>()
  const locale = createSnapshotStore({ revision: 0 })
  let labels = EN

  const sourceOf = (address: string): ObservableSnapshot<ResourceSnapshot<unknown>> => {
    if (address === sessionAppsAddress(SESSION)) return appsStore
    let store = iconStores.get(address)
    if (store === undefined) {
      store = createSnapshotStore<ResourceSnapshot<string | null>>(snap('loading'))
      iconStores.set(address, store)
    }
    const offSpy = vi.fn()
    iconUnsubscribes.set(address, offSpy)
    return {
      getSnapshot: () => store.getSnapshot(),
      subscribe: (listener: () => void) => {
        const off = store.subscribe(listener)
        return () => { off(); offSpy() }
      },
    }
  }

  const observed = observeSessionAppsActivity({ source: sourceOf }, locale, SESSION, () => labels)
  expect(observed.getSnapshot()).toEqual([])
  const listener = vi.fn()
  const stop = observed.subscribe(listener)
  const initialEmpty = observed.getSnapshot()
  expect(initialEmpty).toEqual([])
  expect(observed.getSnapshot()).toBe(initialEmpty)

  // Publish two apps: neither icon is resolved yet, so both items omit `icon` (falling back to default status glyphs).
  appsStore.set(snap('live', [
    { appId: APP_A, appName: 'Notes', lastUsedAt: 1000, status: 'done' },
    { appId: APP_B, appName: 'Safari', lastUsedAt: 2000, status: 'running' },
  ]))
  const beforeIcons = observed.getSnapshot()
  expect(beforeIcons).toEqual([
    { id: String(APP_B), status: 'running', text: 'Safari', time: 'Active', details: { statusText: 'Active' } },
    { id: String(APP_A), status: 'done', text: 'Notes', time: 1000, details: { statusText: 'Idle' } },
  ])
  expect(observed.getSnapshot()).toBe(beforeIcons)

  // Resolve APP_B's icon; APP_A reports unavailable (null) and keeps omitting `icon`.
  iconStores.get(appIconAddress(SESSION, APP_B))!.set(snap('live', 'data:image/png;base64,BBBB'))
  iconStores.get(appIconAddress(SESSION, APP_A))!.set(snap('live', null))
  expect(observed.getSnapshot()).toEqual([
    {
      id: String(APP_B), status: 'running', text: 'Safari', icon: 'data:image/png;base64,BBBB',
      time: 'Active', details: { statusText: 'Active' },
    },
    { id: String(APP_A), status: 'done', text: 'Notes', time: 1000, details: { statusText: 'Idle' } },
  ])

  // Locale change refreshes localized labels while keeping resolved icons intact.
  labels = ZH
  locale.set({ revision: 1 })
  expect(observed.getSnapshot()).toEqual([
    {
      id: String(APP_B), status: 'running', text: 'Safari', icon: 'data:image/png;base64,BBBB',
      time: '操作中', details: { statusText: '操作中' },
    },
    { id: String(APP_A), status: 'done', text: 'Notes', time: 1000, details: { statusText: '空闲' } },
  ])

  // Removing APP_A releases its icon subscription while keeping APP_B's subscription alive.
  appsStore.set(snap('live', [
    { appId: APP_B, appName: 'Safari', lastUsedAt: 2000, status: 'running' },
  ]))
  expect(iconUnsubscribes.get(appIconAddress(SESSION, APP_A))).toHaveBeenCalledTimes(1)
  expect(iconUnsubscribes.get(appIconAddress(SESSION, APP_B))).not.toHaveBeenCalled()

  // Clearing apps returns the shared empty list and unsubscribing releases remaining icon subscriptions.
  appsStore.set(snap('live', []))
  expect(observed.getSnapshot()).toEqual([])
  expect(iconUnsubscribes.get(appIconAddress(SESSION, APP_B))).toHaveBeenCalledTimes(1)
  stop()
  expect(listener).toHaveBeenCalled()
})
