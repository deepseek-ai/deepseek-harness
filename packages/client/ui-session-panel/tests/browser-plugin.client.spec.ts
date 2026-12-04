/**
 * ui-session-panel plugin halves: the browser entry's dictionaries, fold
 * control Factory, header toggle, panel, Environment section, and project row against the real
 * SlotRegistry, the inject faces those entries receive, the section roster
 * projection, the `sessionActivities` service and the Session island it
 * derives, fiber teardown removing every contribution (HMR safety), and
 * the inert node entry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { StaticUiResponsive, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply, inject } from '../src/client/index.ts'
import type { SessionActivity, SessionActivitySource, SessionActivityStatus } from '../src/client/activities.ts'
import type { ProjectRowInjected, SessionPanelInjected, SessionPanelToggleInjected } from '../src/client/slots.ts'
import { apply as applyNode } from '../src/index.ts'

const SID = 'session-1' as SessionId

/** A source's glyph; the plugin passes it through unread. */
const Glyph = (): null => null

/**
 * An activity source the test drives: `publish` reports one activity per given
 * status for a Session the service observes, and `released` records each
 * Session whose reports ended.
 */
function source(id: string, over: Partial<SessionActivitySource> = {}) {
  const stores = new Map<SessionId, ReturnType<typeof createSnapshotStore<readonly SessionActivity[]>>>()
  const released = vi.fn<(sessionId: SessionId) => void>()
  const storeOf = (sessionId: SessionId) => {
    let store = stores.get(sessionId)
    if (store === undefined) {
      store = createSnapshotStore<readonly SessionActivity[]>([])
      stores.set(sessionId, store)
    }
    return store
  }
  const observe = vi.fn<SessionActivitySource['observe']>((sessionId) => {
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
    source: { id, icon: Glyph, title: () => id, observe, ...over } satisfies SessionActivitySource,
    released,
    publish: (sessionId: SessionId, ...statuses: SessionActivityStatus[]): void => {
      storeOf(sessionId).set(statuses.map((status, index) => ({ id: `${id}-${index}`, status })))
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
    expect(ctx.slots.entries('conversation.chat.aside')).toHaveLength(1)
    const section = ctx.slots.entries('conversation.session.panel.section').find(entry => entry.options.id === 'environment')
    expect(section?.options.order).toBe(0)
    expect(ctx.slots.entries('conversation.session.panel.environment.row').map(entry => entry.options.id)).toEqual(['project'])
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

  it('projects the section roster in the active locale and keeps it stable between changes', async () => {
    const { ctx } = await bench()
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    const roster = panel.hooks.sections
    const first = roster.getSnapshot()
    expect(first).toEqual([{ id: 'environment', label: '环境' }])
    expect(roster.getSnapshot()).toBe(first)
    const listener = vi.fn()
    const off = roster.subscribe(listener)
    ctx.locale.setLocale('en')
    expect(listener).toHaveBeenCalled()
    expect(roster.getSnapshot()).toEqual([{ id: 'environment', label: 'Environment' }])

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const dispose = ctx.slots.register({ name: 'conversation.session.panel.section', id: 'untitled', order: 5 }, () => null)
    expect(roster.getSnapshot()).toEqual([{ id: 'environment', label: 'Environment' }])
    roster.getSnapshot()
    expect(error).toHaveBeenCalledTimes(1)
    ctx.locale.setLocale('zh')
    roster.getSnapshot()
    expect(error).toHaveBeenCalledTimes(1)
    dispose()
    off()
  })

  it('moves a section from the panel and keeps the order for the roster, with Environment first', async () => {
    const { ctx } = await bench()
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    const ids = (): string[] => panel.hooks.sections.getSnapshot().map(section => section.id)
    const disposers = [
      ctx.slots.register({ name: 'conversation.session.panel.section', id: 'subagents', order: 200, label: 'Subagents' }, () => null),
      ctx.slots.register({ name: 'conversation.session.panel.section', id: 'jobs', order: 300, label: 'Jobs' }, () => null),
    ]
    expect(ids()).toEqual(['environment', 'subagents', 'jobs'])
    panel.moveSection('jobs', 'subagents', 'before')
    expect(ids()).toEqual(['environment', 'jobs', 'subagents'])
    panel.moveSection('environment', 'subagents', 'after')
    expect(ids()).toEqual(['environment', 'jobs', 'subagents'])
    for (const dispose of disposers) dispose()
  })


  it('provides the sessionActivities service and withdraws it with the fiber', async () => {
    const { ctx, fiber } = await bench()
    expect(ctx.get('sessionActivities')).toBeDefined()
    await fiber.dispose()
    await vi.waitFor(() => { expect(ctx.get('sessionActivities')).toBeUndefined() })
  })

  it('shows what its sources report as ongoing, in the reader order, while a toggle holds the Session', async () => {
    const { ctx, fiber } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const parts = (sessionId = SID) => toggle.hooks.island.getSnapshot().get(sessionId)
    // The sources register against the section order, and one of them has no section.
    const terminal = source('terminal')
    const jobs = source('jobs')
    const subagents = source('subagents')
    const disposers = [
      ctx.sessionActivities.registerSource(terminal.source),
      ctx.sessionActivities.registerSource(jobs.source),
      ctx.sessionActivities.registerSource(subagents.source),
      ctx.slots.register({ name: 'conversation.session.panel.section', id: 'subagents', order: 200, label: 'S' }, () => null),
      ctx.slots.register({ name: 'conversation.session.panel.section', id: 'jobs', order: 300, label: 'J' }, () => null),
    ]
    await flush()
    // Nothing is observed until a Session's toggle mounts.
    expect(toggle.hooks.island.getSnapshot().size).toBe(0)
    expect(jobs.source.observe).not.toHaveBeenCalled()
    const release = toggle.watchIsland(SID)
    expect(jobs.source.observe).toHaveBeenCalledWith(SID)
    // A source with nothing ongoing keeps its part, which the toggle collapses; a source without a section comes last.
    expect(parts()).toEqual([
      { id: 'subagents', icon: Glyph, title: 'subagents', count: 0 },
      { id: 'jobs', icon: Glyph, title: 'jobs', count: 0 },
      { id: 'terminal', icon: Glyph, title: 'terminal', count: 0 },
    ])
    // Only what runs or winds down counts: not what waits, ended, or is idle.
    jobs.publish(SID, 'running', 'stopping', 'queued', 'done', 'failed', 'inactive')
    subagents.publish(SID, 'running', 'running', 'running')
    expect(parts()?.map(part => part.count)).toEqual([3, 2, 0])
    // A source that publishes the same activities again keeps the published snapshot.
    const published = toggle.hooks.island.getSnapshot()
    const listener = vi.fn()
    const off = toggle.hooks.island.subscribe(listener)
    subagents.publish(SID, 'running', 'running', 'running')
    expect(listener).not.toHaveBeenCalled()
    expect(toggle.hooks.island.getSnapshot()).toBe(published)
    // A status that changes without changing the count republishes nothing either.
    jobs.publish(SID, 'stopping', 'running', 'queued', 'done', 'failed', 'inactive')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(toggle.hooks.island.getSnapshot()).toBe(published)
    // A changed count republishes.
    subagents.publish(SID, 'running', 'done', 'done')
    expect(listener).toHaveBeenCalledTimes(2)
    expect(parts()?.map(part => part.count)).toEqual([1, 2, 0])
    off()
    // The reader's order decides the order of the parts instead of registration order.
    const panel = faceOf(ctx, 'conversation.chat.aside', undefined) as SessionPanelInjected
    panel.moveSection('jobs', 'environment', 'after')
    await flush()
    expect(parts()?.map(part => part.id)).toEqual(['jobs', 'subagents', 'terminal'])
    // A second toggle of the same Session shares the reports, and the last one releases them.
    const second = toggle.watchIsland(SID)
    expect(jobs.source.observe).toHaveBeenCalledTimes(1)
    release()
    expect(jobs.released).not.toHaveBeenCalled()
    expect(parts()?.map(part => part.count)).toEqual([2, 1, 0])
    // Another Session's toggle takes the place of this one: the snapshot follows the Session that is held.
    const other = toggle.watchIsland('session-2' as SessionId)
    jobs.publish('session-2' as SessionId, 'running')
    second()
    second()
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

  it('shows no count for a source that reports no number, and reads each title in the active locale', async () => {
    const { ctx } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const shell = source('shell', { uncounted: true, title: () => ctx.locale.getSnapshot().active === 'en' ? 'Terminal' : '终端' })
    const dispose = ctx.sessionActivities.registerSource(shell.source)
    const release = toggle.watchIsland(SID)
    // Nothing ongoing counts zero, so the toggle shows no part for it.
    expect(toggle.hooks.island.getSnapshot().get(SID)).toEqual([{ id: 'shell', icon: Glyph, title: '终端', count: 0 }])
    shell.publish(SID, 'running')
    expect(toggle.hooks.island.getSnapshot().get(SID)).toEqual([{ id: 'shell', icon: Glyph, title: '终端', count: undefined }])
    ctx.locale.setLocale('en')
    await flush()
    expect(toggle.hooks.island.getSnapshot().get(SID)?.map(part => part.title)).toEqual(['Terminal'])
    dispose()
    release()
  })

  it('starts only the reports of a source that joins, ends only those of one that leaves, and refuses a taken id', async () => {
    const { ctx } = await bench()
    const toggle = faceOf(ctx, 'conversation.session.header.utilities', 'session-panel') as SessionPanelToggleInjected
    const ids = (): string[] | undefined => toggle.hooks.island.getSnapshot().get(SID)?.map(part => part.id)
    const first = source('first')
    const second = source('second')
    const disposeFirst = ctx.sessionActivities.registerSource(first.source)
    const release = toggle.watchIsland(SID)
    expect(first.source.observe).toHaveBeenCalledTimes(1)
    // The newcomer starts its own reports, while the source already observed keeps its own open.
    const disposeSecond = ctx.sessionActivities.registerSource(second.source)
    expect(second.source.observe).toHaveBeenCalledWith(SID)
    expect(first.source.observe).toHaveBeenCalledTimes(1)
    expect(first.released).not.toHaveBeenCalled()
    expect(ids()).toEqual(['first', 'second'])
    // An id names one source at a time.
    expect(() => ctx.sessionActivities.registerSource(source('second').source)).toThrow('sessionActivities: source "second" is already registered')
    // A source that leaves ends its own reports only, and its disposer runs once — even if the same object re-registers.
    disposeFirst()
    expect(first.released).toHaveBeenCalledExactlyOnceWith(SID)
    expect(second.released).not.toHaveBeenCalled()
    expect(ids()).toEqual(['second'])
    // Re-registering the same source object starts a fresh observation that the stale disposer cannot remove.
    const disposeFirstAgain = ctx.sessionActivities.registerSource(first.source)
    expect(first.source.observe).toHaveBeenCalledTimes(2)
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
    const syncSource = (id: string) => ({
      id,
      icon: Glyph,
      title: () => id,
      observe: () => {
        let activities: readonly SessionActivity[] = []
        return {
          getSnapshot: () => activities,
          subscribe: (listener) => {
            activities = [{ id: `${id}-0`, status: 'running' }]
            listener()
            return () => {}
          },
        }
      },
    } satisfies SessionActivitySource)
    const disposeFirst = ctx.sessionActivities.registerSource(syncSource('first'))
    const disposeSecond = ctx.sessionActivities.registerSource(syncSource('second'))
    const snapshots: (readonly string[] | undefined)[] = []
    const off = toggle.hooks.island.subscribe(() => {
      snapshots.push(toggle.hooks.island.getSnapshot().get(SID)?.map(part => `${part.id}:${part.count}`))
    })
    const release = toggle.watchIsland(SID)
    expect(snapshots).toEqual([['first:1', 'second:1']])
    // A third synchronous source joining a held Session also notifies once, after its observation is stored.
    const disposeThird = ctx.sessionActivities.registerSource(syncSource('third'))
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
    const jobs = source('jobs')
    const disposeJobs = ctx.sessionActivities.registerSource(jobs.source)
    const release = toggle.watchIsland(SID)
    await fiber.dispose()
    expect(jobs.released).toHaveBeenCalledExactlyOnceWith(SID)
    // Late cleanups from React unmount or another plugin fiber do not release a second time.
    release()
    disposeJobs()
    expect(jobs.released).toHaveBeenCalledExactlyOnceWith(SID)
    // A hold after disposal starts no new observation and returns a safe no-op release.
    const lateRelease = toggle.watchIsland(SID)
    expect(jobs.source.observe).toHaveBeenCalledTimes(1)
    lateRelease()
  })

  it('gives the project row the Host facts and follows connection resets', async () => {
    const { ctx, host } = await bench()
    const row = faceOf(ctx, 'conversation.session.panel.environment.row', 'project') as ProjectRowInjected
    expect(row.hooks.host.getSnapshot()).toBe(host)
    const listener = vi.fn()
    const off = row.hooks.host.subscribe(listener)
    ctx.emit('connection/reset' as never)
    expect(listener).toHaveBeenCalledTimes(1)
    off()
  })

  it('removes every contribution with the fiber (HMR safety)', async () => {
    const { ctx, fiber } = await bench()
    await fiber.dispose()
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
