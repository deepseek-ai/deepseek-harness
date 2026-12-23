/**
 * ui-session-panel plugin halves: the browser entry's dictionaries, fold
 * control Factory, header toggle, panel, Environment section, Workspace row, and
 * the environment row that follows the Workspace UI, against the real
 * SlotRegistry, the inject faces those entries receive, the
 * unified section roster projection, the `sessionPanelActivities` service and both
 * the panel activity lists and Session island it derives, fiber teardown
 * removing every contribution (HMR safety), and the inert node entry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { StaticUiResponsive, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply, inject } from '../src/client/index.ts'
import {
  SessionPanelActivityHub,
  type SessionPanelActivity, type SessionPanelActivityItem, type SessionPanelActivityItemStatus,
} from '../src/client/activities.ts'
import { islandSource } from '../src/client/island.ts'
import type {
  ProjectEnvironmentRowInjected, ProjectRowInjected, SessionPanelInjected, SessionPanelToggleInjected,
} from '../src/client/slots.ts'
import { apply as applyNode } from '../src/index.ts'

const SID = 'session-1' as SessionId

/**
 * An activity source the test drives: `publish` reports one activity per given
 * status for a Session the service observes, `publishRows` publishes arbitrary
 * rich rows, and `released` records each Session whose reports ended.
 */
function activityFixture(id: string, over: Partial<SessionPanelActivity> = {}) {
  const stores = new Map<SessionId, ReturnType<typeof createSnapshotStore<readonly SessionPanelActivityItem[]>>>()
  const released = vi.fn<(sessionId: SessionId) => void>()
  const storeOf = (sessionId: SessionId) => {
    let store = stores.get(sessionId)
    if (store === undefined) {
      store = createSnapshotStore<readonly SessionPanelActivityItem[]>([])
      stores.set(sessionId, store)
    }
    return store
  }
  const observe = vi.fn<SessionPanelActivity['observe']>((sessionId) => {
    const store = storeOf(sessionId)
    return {
      getSnapshot: () => store.getSnapshot(),
      subscribe: (listener) => {
        const off = store.subscribe(listener)
        return () => {
          off()
          released(sessionId)
        }
      },
    }
  })
  return {
    activity: { id, title: () => id, observe, ...over } satisfies SessionPanelActivity,
    released,
    publish: (sessionId: SessionId, ...statuses: SessionPanelActivityItemStatus[]): void => {
      storeOf(sessionId).set(statuses.map((status, index) => ({ id: `${id}-${index}`, status, text: `${id} ${index}` })))
    },
    publishItems: (sessionId: SessionId, items: readonly SessionPanelActivityItem[]): void => {
      storeOf(sessionId).set(items)
    },
  }
}

/** Let the registry's batched ledger notifications reach the plugin's subscriptions. */
const flush = (): Promise<void> => new Promise((resolve) => { queueMicrotask(() => { queueMicrotask(resolve) }) })

afterEach(() => {
  vi.restoreAllMocks()
})

/** Boot the browser half over a real slot tree that declares the header utilities and the Chat aside. */
async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
      'conversation.chat.aside': { kind: 'single', scope: 'session' },
    },
  } as never, () => null)
  const host = { home: '/Users/me', isLoopback: true }
  ctx.provide('connection', { api: { settings: {} }, isLoopback: false } as never)
  ctx.provide('remote', { $on: () => () => {}, $host: host } as never)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  await ctx.plugin(StaticUiResponsive).await()
  ctx.locale.setLocale('zh')
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, fiber, host }
}

const ENVIRONMENT_ROWS = 'conversation.session.panel.environment.row'

/** Ids of the registered Environment rows, in the order the section renders them. */
function environmentRows(ctx: Context): (string | undefined)[] {
  return [...ctx.slots.entries(ENVIRONMENT_ROWS)]
    .sort((left, right) => (left.options.order ?? 0) - (right.options.order ?? 0))
    .map(entry => entry.options.id)
}

/**
 * Provide the Workspace UI service the environment row needs.
 * @param ctx - context that receives the service.
 * @returns the recorded dialog requests and the service's disposer.
 */
function provideWorkspaceUi(ctx: Context) {
  const editProject = vi.fn<(workspaceId: WorkspaceId) => void>()
  const withdrawWorkspaceUi = ctx.provide('uiWorkspace', { editProject } as never)
  return { editProject, withdrawWorkspaceUi }
}

/** Inject face of one registration, called for the test Session. */
function faceOf(ctx: Context, slot: string, id: string | undefined): unknown {
  const entry = ctx.slots.entries(slot as never).find(candidate => candidate.options.id === id)
  const face = entry?.inject as ((sessionId: SessionId) => unknown) | undefined
  if (face === undefined) throw new Error(`${slot} entry ${id ?? '(single)'} registered no inject face`)
  return face(SID)
}

describe('ui-session-panel browser half', () => {
  it('declares the services it binds', () => {
    expect(inject).toEqual(['slots', 'locale', 'remote', 'uiResponsive'])
  })

  it('registers the fold control and row details Factories, the toggle first among the header utilities, the panel in the Chat aside, the Environment section, and the project row', async () => {
    const { ctx } = await bench()
    expect(ctx.slots.snapshot('factory:conversation.session.panel.fold')).toHaveLength(1)
    expect(ctx.slots.snapshot('factory:conversation.session.panel.details')).toHaveLength(1)
    const toggle = ctx.slots.entries('conversation.session.header.utilities').find(entry => entry.options.id === 'session-panel')
    expect(toggle?.options.order).toBe(-10)
    const iconRegistered = vi.fn(() => () => {})
    ctx.slots.inject('conversation.session.panel.activity.icon', iconRegistered)
    expect(iconRegistered).toHaveBeenCalledOnce()
    expect(ctx.slots.entries('conversation.chat.aside')).toHaveLength(1)
    const section = ctx.slots.entries('conversation.session.panel.section').find(entry => entry.options.id === 'environment')
    expect(section?.options.order).toBe(0)
    expect(environmentRows(ctx)).toEqual(['project'])
    // The package puts nothing beside a section title.
    expect(ctx.slots.entries('conversation.session.panel.section.actions')).toHaveLength(0)
  })

  it('hands the toggle the room to dock the panel tracks, and both the shared visibility', async () => {
    const { ctx, fiber } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    expect(toggle.hooks.visibility).toBe(panel.hooks.visibility)
    const attach = panel.createProbeRef(SID, 'main')
    // The node suite has no DOM or ResizeObserver; the probe enters without room and stays unobserved.
    attach({} as HTMLElement)
    expect(panel.hooks.probes.getSnapshot().get('main')).toBe(false)
    expect(toggle.hooks.dockable.getSnapshot().get(SID)).toBe(false)
    toggle.toggle(SID)
    expect(panel.hooks.visibility.getSnapshot()).toEqual({ pinned: true, overlay: SID })
    panel.closeOverlay(SID)
    expect(panel.hooks.visibility.getSnapshot().overlay).toBeNull()
    toggle.toggle(SID)
    // Disposing the plugin withdraws the probe and stops the open overlay from following the room to dock.
    await fiber.dispose()
    expect(toggle.hooks.dockable.getSnapshot().has(SID)).toBe(false)
    attach(null)
    expect(panel.hooks.visibility.getSnapshot().overlay).toBe(SID)
  })

  it('projects the unified section roster (slots + activity sources) in the active locale and keeps it stable between changes', async () => {
    const { ctx } = await bench()
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    const roster = panel.hooks.sections
    const first = roster.getSnapshot()
    expect(first).toEqual([{ id: 'environment', label: '环境', kind: 'slot' }])
    expect(roster.getSnapshot()).toBe(first)
    const listener = vi.fn()
    const off = roster.subscribe(listener)
    ctx.locale.setLocale('en')
    expect(listener).toHaveBeenCalled()
    expect(roster.getSnapshot()).toEqual([{ id: 'environment', label: 'Environment', kind: 'slot' }])

    const jobs = activityFixture('jobs', { order: 300, title: () => ctx.locale.getSnapshot().active === 'en' ? 'Jobs' : '后台任务' })
    const disposeJobs = ctx.sessionPanelActivities.register(jobs.activity)
    expect(roster.getSnapshot()).toEqual([
      { id: 'environment', label: 'Environment', kind: 'slot' },
      { id: 'jobs', label: 'Jobs', kind: 'activity' },
    ])

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const dispose = ctx.slots.register({ name: 'conversation.session.panel.section', id: 'untitled', order: 5 }, () => null)
    expect(roster.getSnapshot()).toEqual([
      { id: 'environment', label: 'Environment', kind: 'slot' },
      { id: 'jobs', label: 'Jobs', kind: 'activity' },
    ])
    roster.getSnapshot()
    expect(error).toHaveBeenCalledTimes(1)
    ctx.locale.setLocale('zh')
    expect(roster.getSnapshot()).toEqual([
      { id: 'environment', label: '环境', kind: 'slot' },
      { id: 'jobs', label: '后台任务', kind: 'activity' },
    ])
    expect(error).toHaveBeenCalledTimes(1)
    dispose()
    disposeJobs()
    off()
  })

  it('moves custom and activity sections together, keeping Environment first', async () => {
    const { ctx } = await bench()
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    const ids = (): string[] => panel.hooks.sections.getSnapshot().map(section => section.id)
    const disposers = [
      ctx.slots.register({ name: 'conversation.session.panel.section', id: 'change-requests', order: 100, label: 'CRs' }, () => null),
      ctx.sessionPanelActivities.register(activityFixture('subagents', { order: 200 }).activity),
      ctx.sessionPanelActivities.register(activityFixture('jobs', { order: 300 }).activity),
    ]
    expect(ids()).toEqual(['environment', 'change-requests', 'subagents', 'jobs'])
    panel.moveSection('jobs', 'change-requests', 'before')
    expect(ids()).toEqual(['environment', 'jobs', 'change-requests', 'subagents'])
    panel.moveSection('environment', 'subagents', 'after')
    expect(ids()).toEqual(['environment', 'jobs', 'change-requests', 'subagents'])
    for (const dispose of disposers) dispose()
  })

  it('provides the sessionPanelActivities service and withdraws it with the fiber', async () => {
    const { ctx, fiber } = await bench()
    expect(ctx.get('sessionPanelActivities')).toBeDefined()
    await fiber.dispose()
    await vi.waitFor(() => { expect(ctx.get('sessionPanelActivities')).toBeUndefined() })
  })

  it('shares observations between toggle and panel, filters showOnIsland: false from the island, and compares activity details by value', async () => {
    const { ctx, fiber } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    const parts = (sessionId = SID) => toggle.hooks.island.getSnapshot().get(sessionId)
    const terminal = activityFixture('terminal', { order: 400 })
    const jobs = activityFixture('jobs', { order: 300 })
    const subagents = activityFixture('subagents', { order: 200 })
    const tasks = activityFixture('shared-tasks', { order: 250, showOnIsland: false })
    const disposers = [
      ctx.sessionPanelActivities.register(terminal.activity),
      ctx.sessionPanelActivities.register(jobs.activity),
      ctx.sessionPanelActivities.register(subagents.activity),
      ctx.sessionPanelActivities.register(tasks.activity),
    ]
    await flush()
    // Nothing is observed until a Session's toggle or panel mounts.
    expect(toggle.hooks.island.getSnapshot().size).toBe(0)
    expect(panel.hooks.activityItems.getSnapshot().size).toBe(0)
    expect(jobs.activity.observe).not.toHaveBeenCalled()
    const releaseToggle = toggle.watchIsland(SID)
    const releasePanel = panel.watchActivityItems(SID)
    expect(jobs.activity.observe).toHaveBeenCalledTimes(1)
    expect(jobs.activity.observe).toHaveBeenCalledWith(SID)
    // Island parts follow section order and omit showOnIsland: false activities.
    expect(parts()).toEqual([
      { id: 'subagents', title: 'subagents', count: 0 },
      { id: 'jobs', title: 'jobs', count: 0 },
      { id: 'terminal', title: 'terminal', count: 0 },
    ])
    // Only running and attention count on the island; waiting and settled do not; panel activity items receive every activity.
    jobs.publish(SID, 'running', 'attention', 'waiting', 'done', 'failed', 'canceled', 'inactive')
    subagents.publish(SID, 'running', 'running', 'running')
    tasks.publish(SID, 'running', 'waiting')
    expect(parts()?.map(part => part.count)).toEqual([3, 2, 0])
    expect(panel.hooks.activityItems.getSnapshot().get(SID)?.get('shared-tasks')).toHaveLength(2)
    // Fallback state-change timestamps are stamped when omitted and preserved while status stays unchanged.
    const stamped = panel.hooks.activityItems.getSnapshot().get(SID)?.get('jobs')?.[0]?.time
    expect(typeof stamped).toBe('number')

    // Value-equal rich items (action, details, description, usage) do not notify listeners.
    const itemListener = vi.fn()
    const offItems = panel.hooks.activityItems.subscribe(itemListener)
    const gotoA = (): void => {}
    const gotoB = (): void => {}
    const item = (over: Partial<SessionPanelActivityItem> = {}): SessionPanelActivityItem => ({
      id: 'rich',
      status: 'running',
      text: 'build',
      time: 100,
      action: { kind: 'goto', onClick: gotoA },
      details: {
        title: 'Build',
        statusText: 'Running',
        description: ['bash'],
        usage: { tokens: 1_000, durationMs: 500 },
      },
      ...over,
    })
    const firstItem = item()
    terminal.publishItems(SID, [firstItem])
    expect(itemListener).toHaveBeenCalledTimes(1)
    const snap = panel.hooks.activityItems.getSnapshot()
    expect(panel.hooks.activityItems.getSnapshot()).toBe(snap)
    // Same object reference and identical nested values both keep the cached snapshot without notifying.
    terminal.publishItems(SID, [firstItem])
    terminal.publishItems(SID, [item()])
    expect(itemListener).toHaveBeenCalledTimes(1)
    // Changing nested action, description, statusText, or usage notifies.
    terminal.publishItems(SID, [item({ action: { kind: 'goto', onClick: gotoB } })])
    expect(itemListener).toHaveBeenCalledTimes(2)
    terminal.publishItems(SID, [item({ action: { kind: 'expand' } })])
    expect(itemListener).toHaveBeenCalledTimes(3)
    terminal.publishItems(SID, [item({ action: { kind: 'expand' } })])
    expect(itemListener).toHaveBeenCalledTimes(3)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Build', description: ['sh'] } })])
    expect(itemListener).toHaveBeenCalledTimes(4)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Build', description: ['zsh'] } })])
    expect(itemListener).toHaveBeenCalledTimes(5)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Build', description: ['zsh'] } })])
    expect(itemListener).toHaveBeenCalledTimes(5)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Build', description: ['sh', 'extra'] } })])
    expect(itemListener).toHaveBeenCalledTimes(6)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Build', description: undefined } })])
    expect(itemListener).toHaveBeenCalledTimes(7)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Other' } })])
    expect(itemListener).toHaveBeenCalledTimes(8)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Other', statusText: 'Done' } })])
    expect(itemListener).toHaveBeenCalledTimes(9)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Other', statusText: 'Done', usage: { durationMs: 1_000 } } })])
    expect(itemListener).toHaveBeenCalledTimes(10)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Other', statusText: 'Done', usage: { durationMs: 2_000 } } })])
    expect(itemListener).toHaveBeenCalledTimes(11)
    terminal.publishItems(SID, [item({ action: undefined, details: { title: 'Other', statusText: 'Done', usage: undefined } })])
    expect(itemListener).toHaveBeenCalledTimes(12)
    terminal.publishItems(SID, [item({ action: undefined, details: undefined })])
    expect(itemListener).toHaveBeenCalledTimes(13)
    // Value-equal contextMenu targets deduplicate; changing kind, value, or presence notifies.
    const targetA = { kind: 'session' as const, value: { sessionId: SID, displayTitle: 'One' } }
    terminal.publishItems(SID, [item({ contextMenu: targetA })])
    expect(itemListener).toHaveBeenCalledTimes(14)
    terminal.publishItems(SID, [item({ contextMenu: { kind: 'session', value: { sessionId: SID, displayTitle: 'One' } } })])
    expect(itemListener).toHaveBeenCalledTimes(14)
    terminal.publishItems(SID, [item({ contextMenu: { kind: 'session', value: { sessionId: SID, displayTitle: 'Two' } } })])
    expect(itemListener).toHaveBeenCalledTimes(15)
    terminal.publishItems(SID, [item({ contextMenu: { kind: 'url', value: { sessionId: SID, url: 'https://example.test' } } })])
    expect(itemListener).toHaveBeenCalledTimes(16)
    terminal.publishItems(SID, [item({ contextMenu: undefined })])
    expect(itemListener).toHaveBeenCalledTimes(17)
    terminal.publishItems(SID, [item({ contextMenu: undefined, weight: 0.5 })])
    expect(itemListener).toHaveBeenCalledTimes(18)
    // Mixing explicit and omitted timestamps reuses the fallback stamp until status changes.
    terminal.publishItems(SID, [
      { id: 'explicit', status: 'running', text: 'e', time: 50 },
      { id: 'fallback', status: 'running', text: 'f' },
    ])
    const fallbackAt = panel.hooks.activityItems.getSnapshot().get(SID)?.get('terminal')?.[1]?.time
    expect(typeof fallbackAt).toBe('number')
    terminal.publishItems(SID, [
      { id: 'explicit', status: 'running', text: 'e', time: 50 },
      { id: 'fallback', status: 'running', text: 'f' },
    ])
    expect(panel.hooks.activityItems.getSnapshot().get(SID)?.get('terminal')?.[1]?.time).toBe(fallbackAt)
    // Registering and removing an activity notifies subscribed item listeners.
    const extraDispose = ctx.sessionPanelActivities.register(activityFixture('extra').activity)
    expect(itemListener).toHaveBeenCalledTimes(20)
    extraDispose()
    expect(itemListener).toHaveBeenCalledTimes(21)
    terminal.publishItems(SID, [])
    offItems()

    // Island stability when counts stay equal despite status swap: no listener fires and the snapshot stays identical.
    const published = toggle.hooks.island.getSnapshot()
    const islandListener = vi.fn()
    const offIsland = toggle.hooks.island.subscribe(islandListener)
    jobs.publish(SID, 'attention', 'running', 'waiting', 'done', 'failed', 'canceled', 'inactive')
    expect(islandListener).not.toHaveBeenCalled()
    expect(toggle.hooks.island.getSnapshot()).toBe(published)
    subagents.publish(SID, 'running', 'done', 'done')
    expect(islandListener).toHaveBeenCalledTimes(1)
    expect(parts()?.map(part => part.count)).toEqual([1, 2, 0])

    // Reader reorder updates island order and notifies subscribed island listeners.
    panel.moveSection('jobs', 'environment', 'after')
    await flush()
    expect(islandListener).toHaveBeenCalledTimes(2)
    expect(parts()?.map(part => part.id)).toEqual(['jobs', 'subagents', 'terminal'])
    offIsland()

    // Releasing one holder keeps observations open until the last holder releases.
    releaseToggle()
    expect(jobs.released).not.toHaveBeenCalled()
    const other = toggle.watchIsland('session-2' as SessionId)
    const sidMapBefore = panel.hooks.activityItems.getSnapshot().get(SID)
    expect(sidMapBefore).toBeDefined()
    // Updating an unrelated Session keeps this Session's inner map reference stable.
    jobs.publish('session-2' as SessionId, 'running')
    expect(panel.hooks.activityItems.getSnapshot().get(SID)).toBe(sidMapBefore)
    releasePanel()
    releasePanel()
    expect(jobs.released).toHaveBeenCalledExactlyOnceWith(SID)
    expect([...toggle.hooks.island.getSnapshot().keys()]).toEqual(['session-2'])
    expect(parts('session-2' as SessionId)?.map(part => part.count)).toEqual([1, 0, 0])
    other()
    expect(toggle.hooks.island.getSnapshot().size).toBe(0)
    // Unloading the plugin ends the reports of a hold that is still open.
    toggle.watchIsland(SID)
    await fiber.dispose()
    expect(jobs.released).toHaveBeenLastCalledWith(SID)
    expect(terminal.released).toHaveBeenLastCalledWith(SID)
    for (const dispose of disposers) dispose()
  })

  it('derives standalone island snapshots with or without a section roster and shares one upstream subscription across listeners', () => {
    const hub = new SessionPanelActivityHub()
    const solo = activityFixture('solo')
    const off = hub.register(solo.activity)
    const release = hub.hold(SID)
    const cachedActivities = hub.registeredActivities.getSnapshot()
    expect(hub.registeredActivities.getSnapshot()).toBe(cachedActivities)
    const cachedItems = hub.items.getSnapshot()
    expect(hub.items.getSnapshot()).toBe(cachedItems)
    const standaloneIsland = islandSource(hub)
    expect(standaloneIsland.getSnapshot().get(SID)).toEqual([{ id: 'solo', title: 'solo', count: 0 }])
    const listenerA = vi.fn()
    const listenerB = vi.fn()
    const offA = standaloneIsland.subscribe(listenerA)
    const offB = standaloneIsland.subscribe(listenerB)
    solo.publish(SID, 'running')
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(1)
    // Detaching one listener keeps the second active; repeated unsubscribe is a no-op.
    offA()
    offA()
    solo.publish(SID, 'running', 'running')
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(2)
    offB()

    const customSections = {
      getSnapshot: () => [{ id: 'named', label: 'Named', kind: 'activity' as const }],
      subscribe: () => () => {},
    }
    const boundHub = new SessionPanelActivityHub()
    boundHub.register(activityFixture('unlisted').activity)
    boundHub.register(activityFixture('named').activity)
    boundHub.hold(SID)
    const boundIsland = islandSource(boundHub, customSections)
    expect(boundIsland.getSnapshot().get(SID)?.map(part => part.id)).toEqual(['named', 'unlisted'])
    off()
    release()
    hub.dispose()
    boundHub.dispose()
  })

  it('stamps omitted time with the clock, advances it only on status change, and preserves explicit null and string labels without stamping', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    const hub = new SessionPanelActivityHub()
    const src = activityFixture('tasks')
    const off = hub.register(src.activity)
    const release = hub.hold(SID)

    src.publishItems(SID, [
      { id: 'explicit', status: 'running', text: 'e', time: 50_000 },
      { id: 'omitted', status: 'running', text: 'o' },
      { id: 'void', status: 'running', text: 'v', time: null },
      { id: 'custom', status: 'waiting', text: 'c', time: 'in 5m' },
    ])
    const first = hub.items.getSnapshot().get(SID)?.get('tasks')
    expect(first?.map(item => [item.id, item.time])).toEqual([
      ['explicit', 50_000],
      ['omitted', 100_000],
      ['void', null],
      ['custom', 'in 5m'],
    ])

    // Advancing the clock without a status change keeps the original fallback stamp and leaves null and strings unstamped.
    vi.setSystemTime(150_000)
    src.publishItems(SID, [
      { id: 'explicit', status: 'running', text: 'e', time: 50_000 },
      { id: 'omitted', status: 'running', text: 'o' },
      { id: 'void', status: 'running', text: 'v', time: null },
      { id: 'custom', status: 'waiting', text: 'c', time: 'in 5m' },
    ])
    const second = hub.items.getSnapshot().get(SID)?.get('tasks')
    expect(second?.map(item => [item.id, item.time])).toEqual([
      ['explicit', 50_000],
      ['omitted', 100_000],
      ['void', null],
      ['custom', 'in 5m'],
    ])

    // Changing status advances the fallback stamp to the new clock, while null and string labels stay verbatim.
    src.publishItems(SID, [
      { id: 'explicit', status: 'done', text: 'e', time: 140_000 },
      { id: 'omitted', status: 'done', text: 'o' },
      { id: 'void', status: 'done', text: 'v', time: null },
      { id: 'custom', status: 'running', text: 'c', time: '2/5' },
    ])
    const third = hub.items.getSnapshot().get(SID)?.get('tasks')
    expect(third?.map(item => [item.id, item.time])).toEqual([
      ['explicit', 140_000],
      ['omitted', 150_000],
      ['void', null],
      ['custom', '2/5'],
    ])

    // When every item carries an explicit timestamp, string, or null (fast path), the array is returned unchanged without copying.
    const allExplicit: readonly SessionPanelActivityItem[] = [
      { id: 'explicit', status: 'done', text: 'e', time: 140_000 },
      { id: 'void', status: 'done', text: 'v', time: null },
      { id: 'custom', status: 'running', text: 'c', time: '2/5' },
    ]
    src.publishItems(SID, allExplicit)
    expect(hub.items.getSnapshot().get(SID)?.get('tasks')).toBe(allExplicit)

    off()
    release()
    hub.dispose()
    vi.useRealTimers()
  })

  it('shows no count for an activity that reports no number, and reads each title in the active locale', async () => {
    const { ctx } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const shell = activityFixture('shell', { uncounted: true, title: () => ctx.locale.getSnapshot().active === 'en' ? 'Terminal' : '终端' })
    const dispose = ctx.sessionPanelActivities.register(shell.activity)
    const release = toggle.watchIsland(SID)
    expect(toggle.hooks.island.getSnapshot().get(SID)).toEqual([{ id: 'shell', title: '终端', count: 0 }])
    shell.publish(SID, 'running')
    expect(toggle.hooks.island.getSnapshot().get(SID)).toEqual([{ id: 'shell', title: '终端', count: undefined }])
    ctx.locale.setLocale('en')
    await flush()
    expect(toggle.hooks.island.getSnapshot().get(SID)?.map(part => part.title)).toEqual(['Terminal'])
    dispose()
    release()
  })

  it('starts only the reports of an activity that joins, ends only those of one that leaves, and refuses a taken id', async () => {
    const { ctx } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const ids = (): string[] | undefined => toggle.hooks.island.getSnapshot().get(SID)?.map(part => part.id)
    const first = activityFixture('first')
    const second = activityFixture('second')
    const disposeFirst = ctx.sessionPanelActivities.register(first.activity)
    const release = toggle.watchIsland(SID)
    expect(first.activity.observe).toHaveBeenCalledTimes(1)
    const disposeSecond = ctx.sessionPanelActivities.register(second.activity)
    expect(second.activity.observe).toHaveBeenCalledWith(SID)
    expect(first.activity.observe).toHaveBeenCalledTimes(1)
    expect(first.released).not.toHaveBeenCalled()
    expect(ids()).toEqual(['first', 'second'])
    expect(() => ctx.sessionPanelActivities.register(activityFixture('second').activity)).toThrow('sessionPanelActivities: activity "second" is already registered')
    disposeFirst()
    expect(first.released).toHaveBeenCalledExactlyOnceWith(SID)
    expect(second.released).not.toHaveBeenCalled()
    expect(ids()).toEqual(['second'])
    const disposeFirstAgain = ctx.sessionPanelActivities.register(first.activity)
    expect(first.activity.observe).toHaveBeenCalledTimes(2)
    expect(ids()).toEqual(['second', 'first'])
    disposeFirst()
    expect(ids()).toEqual(['second', 'first'])
    expect(first.released).toHaveBeenCalledTimes(1)
    disposeFirstAgain()
    expect(first.released).toHaveBeenCalledTimes(2)
    disposeSecond()
    expect(ids()).toEqual([])
    release()
  })

  it('notifies subscribers once with the complete snapshot even when subscribe fires synchronously', async () => {
    const { ctx } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const syncActivity = (id: string) => ({
      id,
      title: () => id,
      observe: () => {
        let items: readonly SessionPanelActivityItem[] = []
        return {
          getSnapshot: () => items,
          subscribe: (listener) => {
            items = [{ id: `${id}-0`, status: 'running', text: `${id} 0` }]
            listener()
            return () => {}
          },
        }
      },
    } satisfies SessionPanelActivity)
    const disposeFirst = ctx.sessionPanelActivities.register(syncActivity('first'))
    const disposeSecond = ctx.sessionPanelActivities.register(syncActivity('second'))
    const snapshots: (readonly string[] | undefined)[] = []
    const off = toggle.hooks.island.subscribe(() => {
      snapshots.push(toggle.hooks.island.getSnapshot().get(SID)?.map(part => `${part.id}:${part.count}`))
    })
    const release = toggle.watchIsland(SID)
    expect(snapshots).toEqual([['first:1', 'second:1']])
    const disposeThird = ctx.sessionPanelActivities.register(syncActivity('third'))
    expect(snapshots).toEqual([['first:1', 'second:1'], ['first:1', 'second:1', 'third:1']])
    off()
    release()
    disposeThird()
    disposeSecond()
    disposeFirst()
  })

  it('releases open observations once on disposal and ignores late releases, disposals, or post-disposal holds', async () => {
    const { ctx, fiber } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const jobs = activityFixture('jobs')
    const disposeJobs = ctx.sessionPanelActivities.register(jobs.activity)
    const release = toggle.watchIsland(SID)
    await fiber.dispose()
    expect(jobs.released).toHaveBeenCalledExactlyOnceWith(SID)
    release()
    disposeJobs()
    expect(jobs.released).toHaveBeenCalledExactlyOnceWith(SID)
    const lateRelease = toggle.watchIsland(SID)
    expect(jobs.activity.observe).toHaveBeenCalledTimes(1)
    lateRelease()
  })

  it('gives the project row the Host facts and follows connection resets', async () => {
    const { ctx, host } = await bench()
    const row = faceOf(ctx, ENVIRONMENT_ROWS, 'project') as ProjectRowInjected
    expect(row.hooks.host.getSnapshot()).toBe(host)
    const listener = vi.fn()
    const off = row.hooks.host.subscribe(listener)
    ctx.emit('connection/reset' as never)
    expect(listener).toHaveBeenCalledTimes(1)
    off()
  })

  it('updates observed items when an item icon changes', async () => {
    const { ctx } = await bench()
    const apps = activityFixture('apps')
    ctx.sessionPanelActivities.register(apps.activity)
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    const release = panel.watchActivityItems(SID)
    const listener = vi.fn()
    const off = panel.hooks.activityItems.subscribe(listener)
    apps.publishItems(SID, [{ id: 'app-1', status: 'running', text: 'Notes' }])
    expect(listener).toHaveBeenCalledTimes(1)
    apps.publishItems(SID, [{ id: 'app-1', status: 'running', text: 'Notes', icon: 'data:image/png;base64,AAAA' }])
    expect(listener).toHaveBeenCalledTimes(2)
    expect(panel.hooks.activityItems.getSnapshot().get(SID)?.get('apps')?.[0]?.icon).toBe('data:image/png;base64,AAAA')
    apps.publishItems(SID, [{ id: 'app-1', status: 'running', text: 'Notes', icon: 'data:image/png;base64,AAAA' }])
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    release()
  })

  it('adds the environment row above the main folder row once the Workspace UI is available', async () => {
    const { ctx } = await bench()
    expect(environmentRows(ctx)).toEqual(['project'])
    provideWorkspaceUi(ctx)
    await vi.waitFor(() => { expect(environmentRows(ctx)).toEqual(['environment', 'project']) })
    const row = ctx.slots.entries(ENVIRONMENT_ROWS).find(entry => entry.options.id === 'environment')
    expect(row?.options.order).toBe(-10)
    // The row is the way into the Edit workspace dialog: no section title holds an action.
    expect(ctx.slots.entries('conversation.session.panel.section.actions')).toHaveLength(0)
  })

  it('gives the environment row the Workspace UI\'s Edit workspace dialog', async () => {
    const { ctx } = await bench()
    const services = provideWorkspaceUi(ctx)
    await vi.waitFor(() => { expect(environmentRows(ctx)).toContain('environment') })
    const row = faceOf(ctx, ENVIRONMENT_ROWS, 'environment') as ProjectEnvironmentRowInjected
    row.editProject('w1' as WorkspaceId)
    expect(services.editProject).toHaveBeenCalledExactlyOnceWith('w1')
  })

  it('withdraws the environment row with the Workspace UI and registers it again when the service returns', async () => {
    const { ctx } = await bench()
    const services = provideWorkspaceUi(ctx)
    await vi.waitFor(() => { expect(environmentRows(ctx)).toEqual(['environment', 'project']) })
    services.withdrawWorkspaceUi()
    await vi.waitFor(() => { expect(environmentRows(ctx)).toEqual(['project']) })
    const returned = provideWorkspaceUi(ctx)
    await vi.waitFor(() => { expect(environmentRows(ctx)).toEqual(['environment', 'project']) })
    // The row registered again opens the dialog of the Workspace UI that is loaded now.
    const row = faceOf(ctx, ENVIRONMENT_ROWS, 'environment') as ProjectEnvironmentRowInjected
    row.editProject('w2' as WorkspaceId)
    expect(returned.editProject).toHaveBeenCalledExactlyOnceWith('w2')
    expect(services.editProject).not.toHaveBeenCalled()
  })

  it('removes every contribution with the fiber (HMR safety)', async () => {
    const { ctx, fiber } = await bench()
    provideWorkspaceUi(ctx)
    await vi.waitFor(() => { expect(environmentRows(ctx)).toEqual(['environment', 'project']) })
    await fiber.dispose()
    expect(ctx.slots.entries(ENVIRONMENT_ROWS)).toHaveLength(0)
    expect(ctx.slots.snapshot('factory:conversation.session.panel.fold')).toHaveLength(0)
    expect(ctx.slots.snapshot('factory:conversation.session.panel.details')).toHaveLength(0)
    expect(ctx.slots.entries('conversation.session.header.utilities')).toHaveLength(0)
    expect(ctx.slots.entries('conversation.chat.aside')).toHaveLength(0)
    expect(ctx.slots.entries('conversation.session.panel.section')).toHaveLength(0)
  })
})

describe('ui-session-panel node half', () => {
  it('contributes no host behavior', () => {
    expect(applyNode).not.toThrow()
  })
})
