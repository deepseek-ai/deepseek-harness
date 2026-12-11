// @vitest-environment jsdom
/** Session panel activity projection and per-row application icon for Computer Use applications. */
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CuaApplicationId, CuaSessionApp } from '../src/access-types.ts'
import { appIconAddress } from '../src/client/app-icon-resource.ts'
import { sessionAppsAddress } from '../src/client/session-apps-resource.ts'
import {
  AppItemIcon,
  observeSessionAppsActivity,
  sessionAppActivities,
  type AppItemIconProps,
} from '../src/client/AppActivity.tsx'

const SESSION = 'session-1' as SessionId
const NOTES_APP = 'a'.repeat(64) as CuaApplicationId
const SAFARI_APP = 'b'.repeat(64) as CuaApplicationId
const CODE_APP = 'c'.repeat(64) as CuaApplicationId
const FINDER_APP = 'd'.repeat(64) as CuaApplicationId
const TERMINAL_APP = 'e'.repeat(64) as CuaApplicationId

const NOTES: CuaSessionApp = { appId: NOTES_APP, appName: '  Notes  ', lastUsedAt: 1000, status: 'running' }
const SAFARI: CuaSessionApp = { appId: SAFARI_APP, appName: 'Safari', lastUsedAt: 2000, status: 'done' }
const CODE: CuaSessionApp = { appId: CODE_APP, appName: 'Visual Studio Code', lastUsedAt: 3000, status: 'inactive' }

type IconSnapshot = ResourceSnapshot<string | null>

afterEach(() => { cleanup() })

it('projects running, done, and inactive applications newest-first with Active/Finished labels and timestamps for done rows', () => {
  const newerRunning: CuaSessionApp = { appId: FINDER_APP, appName: 'Finder', lastUsedAt: 5000, status: 'running' }
  const olderInactive: CuaSessionApp = { appId: TERMINAL_APP, appName: 'Terminal', lastUsedAt: 500, status: 'inactive' }
  const input = [olderInactive, NOTES, SAFARI, CODE, newerRunning]
  expect(sessionAppActivities(input, { active: 'Active', finished: 'Finished' })).toEqual([
    { id: String(FINDER_APP), status: 'running', text: 'Finder', time: 'Active' },
    { id: String(CODE_APP), status: 'inactive', text: 'Visual Studio Code', time: 'Finished' },
    { id: String(SAFARI_APP), status: 'done', text: 'Safari', time: 2000 },
    { id: String(NOTES_APP), status: 'running', text: 'Notes', time: 'Active' },
    { id: String(TERMINAL_APP), status: 'inactive', text: 'Terminal', time: 'Finished' },
  ])
  // Input array is not mutated by sorting.
  expect(input[0]).toBe(olderInactive)
})

it('observes the cua-session-apps resource and locale changes with stable memoized snapshots', () => {
  const store = createSnapshotStore<ResourceSnapshot<unknown>>({ status: 'loading', value: undefined, failure: undefined })
  const locale = createSnapshotStore({ revision: 0 })
  let labels = { active: 'Active', finished: 'Finished' }
  const source = vi.fn(() => store)
  const observed = observeSessionAppsActivity({ source }, locale, SESSION, () => labels)
  expect(source).toHaveBeenCalledExactlyOnceWith(sessionAppsAddress(SESSION))

  const empty = observed.getSnapshot()
  expect(empty).toEqual([])
  expect(observed.getSnapshot()).toBe(empty)

  const listener = vi.fn()
  const unsubscribe = observed.subscribe(listener)

  const apps = [NOTES, CODE]
  store.set({ status: 'live', value: apps, failure: undefined })
  expect(listener).toHaveBeenCalledTimes(1)
  const items = observed.getSnapshot()
  expect(items).toHaveLength(2)
  expect(items[0]).toEqual({ id: String(CODE_APP), status: 'inactive', text: 'Visual Studio Code', time: 'Finished' })
  expect(items[1]).toEqual({ id: String(NOTES_APP), status: 'running', text: 'Notes', time: 'Active' })
  // Unchanged app array and locale revision preserve snapshot identity.
  expect(observed.getSnapshot()).toBe(items)

  // Switching locale refreshes running and inactive trailing labels without needing a new frame.
  labels = { active: '操作中', finished: '已结束' }
  locale.set({ revision: 1 })
  expect(listener).toHaveBeenCalledTimes(2)
  expect(observed.getSnapshot()[0]).toMatchObject({ status: 'inactive', time: '已结束' })
  expect(observed.getSnapshot()[1]).toMatchObject({ status: 'running', time: '操作中' })

  // Empty array returns the shared empty list again.
  store.set({ status: 'live', value: [], failure: undefined })
  expect(observed.getSnapshot()).toBe(empty)

  unsubscribe()
  store.set({ status: 'live', value: [CODE], failure: undefined })
  locale.set({ revision: 2 })
  expect(listener).toHaveBeenCalledTimes(3)
})

function iconProps(itemId: string, snapshot: IconSnapshot): {
  props: AppItemIconProps
  useResource: ReturnType<typeof vi.fn<(address: string) => IconSnapshot>>
} {
  const useResource = vi.fn<(address: string) => IconSnapshot>(() => snapshot)
  return {
    props: {
      sessionId: SESSION,
      itemId,
      useResource: (address => useResource(address) as never) satisfies AppItemIconProps['useResource'],
    },
    useResource,
  }
}

it('renders resolved, retained, unavailable, and placeholder states for AppItemIcon', () => {
  const failure = new RemoteError('gateway/internal', 'offline', {})

  const resolved = iconProps(String(NOTES_APP), {
    status: 'live', value: 'data:image/png;base64,AAAA', failure: undefined,
  })
  const view = render(<AppItemIcon {...resolved.props} />)
  expect(resolved.useResource).toHaveBeenCalledExactlyOnceWith(appIconAddress(SESSION, NOTES_APP))
  const img = view.container.querySelector('[data-cua-app-icon="resolved"]')
  expect(img?.tagName).toBe('IMG')
  expect(img?.getAttribute('src')).toBe('data:image/png;base64,AAAA')

  // A previously loaded icon stays visible even if a later refresh fails.
  const retained = iconProps(String(NOTES_APP), {
    status: 'failed', value: 'data:image/png;base64,AAAA', failure,
  })
  view.rerender(<AppItemIcon {...retained.props} />)
  expect(view.container.querySelector('[data-cua-app-icon="resolved"]')).not.toBeNull()

  // Explicit null means the Host has no icon for that application -> warning icon.
  const unavailable = iconProps(String(SAFARI_APP), {
    status: 'live', value: null, failure: undefined,
  })
  view.rerender(<AppItemIcon {...unavailable.props} />)
  expect(unavailable.useResource).toHaveBeenCalledExactlyOnceWith(appIconAddress(SESSION, SAFARI_APP))
  expect(view.container.querySelector('[data-cua-app-icon="unavailable"]')).not.toBeNull()

  // Loading or failed with no prior value -> placeholder glyph.
  const failed = iconProps(String(SAFARI_APP), {
    status: 'failed', value: undefined, failure,
  })
  view.rerender(<AppItemIcon {...failed.props} />)
  expect(view.container.querySelector('[data-cua-app-icon="placeholder"]')).not.toBeNull()

  // Empty item id queries an empty resource address and falls back to the placeholder glyph.
  const empty = iconProps('', { status: 'none', value: undefined, failure: undefined })
  view.rerender(<AppItemIcon {...empty.props} />)
  expect(empty.useResource).toHaveBeenCalledExactlyOnceWith('')
  expect(view.container.querySelector('[data-cua-app-icon="placeholder"]')).not.toBeNull()
})
