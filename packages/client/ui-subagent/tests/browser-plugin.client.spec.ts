/** ui-subagent browser half: catalog actions and read-only composer routing. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Context } from '@deepseek-ai/cordis'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  SessionListState, SessionSnapshot, SessionSummary, SessionProjectionSnapshot,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionPanelActivities } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import { SubagentHeaderLineage } from '../src/client/SubagentHeaderLineage.tsx'
import type { SubagentCatalogInjected } from '../src/client/SubagentCatalog.tsx'
import { SubagentRowActions, type SubagentRowActionsInjected } from '../src/client/SubagentRowActions.tsx'
import { en } from '../src/client/locales.ts'
import { IconAgentsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  SubagentReadOnlyComposer, type SubagentReadOnlyMatch,
} from '../src/client/SubagentReadOnlyComposer.tsx'
import { apply, inject } from '../src/client/index.ts'

function summary(partial: Partial<SessionSummary> & { id: SessionId }): SessionSummary {
  return {
    displayTitle: partial.id,
    running: false,
    retainedBy: {},
    updatedAt: 0,
    ...partial,
  } as SessionSummary
}

const sid = (id: string) => id as SessionId

/** Fake root sessions face for catalog actions. */
function sessionsWith(sessions: SessionSummary[]) {
  const byId: Record<string, SessionSummary> = {}
  for (const s of sessions) byId[s.id] = s
  const projections: Record<SessionId, SessionProjectionSnapshot> = {}
  const listeners = new Set<() => void>()
  let snapshot: SessionListState = { ids: sessions.map(s => s.id), byId, phase: 'ready', workingDirectoryBySession: {}, projectionsBySession: projections }
  const actionCalls: { method: string; args: unknown[] }[] = []
  const address: SubagentAddress = {
    parentSessionId: sid('parent'),
    childSessionId: sid('c1'),
    mode: 'continuable',
  }
  return {
    list: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    notifyList: () => {
      snapshot = { ...snapshot, projectionsBySession: { ...projections } }
      for (const listener of [...listeners]) listener()
    },
    actionCalls,
    projections,
    subagentAddress: (childSessionId: SessionId) => childSessionId === address.childSessionId
      ? address
      : undefined,
    refreshProjections: (parentSessionId: SessionId) => {
      actionCalls.push({ method: 'refreshProjections', args: [parentSessionId] })
      return Promise.resolve()
    },
  }
}

async function provideSlotFaces(ctx: Context): Promise<void> {
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.header.lineage': { kind: 'single', scope: 'session' },
      'conversation.session.panel.activity.icon': { kind: 'keyed', scope: 'session', inline: true },
      'conversation.session.panel.activity.item.actions': { kind: 'keyed', scope: 'session', inline: true },
      'conversation.session.panel.section': { kind: 'list', scope: 'session' },
      'conversation.session.panel.section.actions': { kind: 'keyed', scope: 'session' },
      'conversation.composer': { kind: 'chain', scope: 'session' },
    },
  } as never, () => null)
}

/** Boot the plugin over fake sessions and slot faces. */
async function fullBench(sessions: SessionSummary[]) {
  const ctx = new Context()
  const face = sessionsWith(sessions)
  ctx.provide('sessions', face)
  ctx.provide('uiWorkspace', {
    openSession: (address: SubagentAddress) => {
      face.actionCalls.push({ method: 'openSession', args: [address] })
    },
  } as never)
  ctx.provide('sidebarRight', {
    openResource: (address: string, options: unknown) => {
      face.actionCalls.push({ method: 'openResource', args: [address, options] })
    },
  } as never)
  ctx.provide('remote', { $on: () => () => {} } as never)
  const statuses = createSnapshotStore(new Map())
  ctx.provide('uiSession', { sessionStatus: statuses } as never)
  ctx.provide('uiSession.sessionStatus', statuses as never)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  await provideSlotFaces(ctx)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  const plugin = ctx.plugin({ inject: [...inject], apply })
  await plugin.await()
  return { face, ctx, statuses, plugin }
}

const FAMILY: SessionSummary[] = [
  summary({ id: sid('parent'), displayTitle: 'parent', running: true }),
  summary({ id: sid('c1'), parentId: sid('parent'), displayTitle: 'worker-1', running: true }),
  summary({ id: sid('c2'), parentId: sid('parent'), displayTitle: 'worker-2', running: true }),
  // Filtered out: not running / other parent / label miss.
  summary({ id: sid('c3'), parentId: sid('parent'), displayTitle: 'worker-3', running: false }),
  summary({ id: sid('c4'), parentId: sid('other'), displayTitle: 'worker-4', running: true }),
  summary({ id: sid('c5'), parentId: sid('parent'), displayTitle: 'scout', running: true }),
]

describe('apply', () => {
  it('declares the services it binds', () => {
    expect(inject).toEqual(['sessions', 'uiWorkspace', 'slots', 'locale', 'sidebarRight', 'uiSession', 'uiSession.sessionStatus'])
  })

  it('keeps the root catalog extension available when optional Sidebar services arrive', async () => {
    const { ctx } = await fullBench(FAMILY)
    onTestFinished(() => ctx.fiber.dispose())
    const registerResource = vi.fn(() => () => {})
    const registerTab = vi.fn(() => () => {})
    ctx.provide('resources', { register: registerResource } as never)
    ctx.provide('sidebarRightTabs', { register: registerTab } as never)
    await vi.waitFor(() => { expect(registerResource).toHaveBeenCalledOnce() })
    expect(registerTab).toHaveBeenCalledOnce()
    expect(ctx.slots.entries('conversation.session.panel.activity.icon').map(entry => entry.options.key)).toEqual(['subagents'])
  })

  it('adds the open-in-Sidebar control to subagent rows, and withdraws it with the fiber (HMR safety)', async () => {
    const { ctx, face, plugin } = await fullBench(FAMILY)
    onTestFinished(() => ctx.fiber.dispose())
    const entries = () => ctx.slots.entries('conversation.session.panel.activity.item.actions')
    expect(entries().map(entry => [entry.options.key, entry.component])).toEqual([['subagents', SubagentRowActions]])
    const injected = (entries()[0]!.inject as () => SubagentRowActionsInjected)()
    injected.openChildAside({ parentSessionId: sid('parent'), childSessionId: sid('c1'), mode: 'one-shot' })
    expect(face.actionCalls).toEqual([{
      method: 'openResource',
      args: ['dsh-resource://subagentchat/session/c1?parent=parent&mode=one-shot', { kind: 'subagentchat', preferNewPane: true }],
    }])
    await plugin.dispose()
    expect(entries()).toHaveLength(0)
  })

  it('reports a Session\'s direct subagents as flat activities while observed, and leaves with the fiber (HMR safety)', async () => {
    const completed = summary({
      id: sid('c6'), parentId: sid('parent'),
      projectionValues: {
        subagentTiming: { settledMs: 4_000, lastTurnCompleted: true },
        tokenUsage: { uncachedInputTokens: 1_500, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    })
    const { ctx, face, statuses } = await fullBench([...FAMILY, completed])
    const removed = vi.fn()
    const register = vi.fn<SessionPanelActivities['register']>(() => removed)
    ctx.provide('sessionPanelActivities', { register } as never)
    await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
    const activity = register.mock.calls[0]![0]
    expect(activity.id).toBe('subagents')
    expect(activity.order).toBe(200)
    expect(activity.title()).toBe(en['section.title'])
    const iconEntry = ctx.slots.entries('conversation.session.panel.activity.icon').find(entry => entry.options.key === 'subagents')
    const renderIcon = iconEntry?.component as (() => object) | undefined
    expect(renderIcon?.()).toMatchObject({ type: IconAgentsOutlineRegular, props: { size: 16 } })
    const snapshot = activity.observe(sid('parent'))
    expect(snapshot.getSnapshot()).toEqual([])
    face.projections[sid('parent')] = {
      state: 'ready',
      error: null,
      values: {
        subagentCatalog: [
          { id: sid('c1'), mode: 'one-shot', createdAt: 1, label: 'Worker 1' },
          { id: sid('c3'), mode: 'continuable', createdAt: 2, name: 'scout' },
          { id: sid('c6'), mode: 'unknown', createdAt: 3 },
          // External tasks are left out of activities.
          { id: sid('external'), mode: 'external', createdAt: 4 },
        ],
      },
    } as never
    face.notifyList()
    const onChange = vi.fn()
    const release = snapshot.subscribe(onChange)
    const initial = snapshot.getSnapshot()
    expect(initial.map(({ id, status, text }) => ({ id, status, text }))).toEqual([
      { id: 'c1', status: 'running', text: 'Worker 1' },
      { id: 'c3', status: 'inactive', text: 'scout' },
      { id: 'c6', status: 'done', text: 'c6' },
      { id: 'external', status: 'inactive', text: 'external' },
    ])
    expect(initial[3]!.action).toBeUndefined()
    expect(initial[2]!.details?.usage).toEqual({ tokens: 1_500, durationMs: 4_000 })
    // Clicking an activity opens that child session in the workspace.
    if (initial[0]!.action?.kind === 'goto') initial[0]!.action.onClick()
    expect(face.actionCalls).toEqual([
      { method: 'openSession', args: [{ parentSessionId: sid('parent'), childSessionId: sid('c1'), mode: 'one-shot' }] },
    ])
    // Repeated reads without store changes keep the cached snapshot reference.
    expect(snapshot.getSnapshot()).toBe(initial)
    // A live status decides alone, and the Session-list row answers when the status is absent.
    statuses.set(new Map([[sid('c1'), { running: false } as never], [sid('c3'), { running: true } as never]]))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(snapshot.getSnapshot().map(({ id, status }) => ({ id, status }))).toEqual([
      { id: 'c1', status: 'inactive' },
      { id: 'c3', status: 'running' },
      { id: 'c6', status: 'done' },
      { id: 'external', status: 'inactive' },
    ])
    // The snapshot follows Session-list changes too.
    face.projections[sid('parent')] = { state: 'ready', error: null, values: {} } as never
    face.notifyList()
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(snapshot.getSnapshot()).toEqual([])
    release()
    statuses.set(new Map())
    expect(onChange).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
    expect(removed).toHaveBeenCalledOnce()
  })

  it('reads direct child catalogs sequentially after reading the parent', async () => {
    const { ctx, face } = await fullBench([...FAMILY, summary({ id: sid('legacy'), formatStatus: 'migration-required' })])
    onTestFinished(() => ctx.fiber.dispose())
    const entry = ctx.slots.entries('conversation.session.header.lineage')
      .find(entry => entry.component === SubagentHeaderLineage)!
    const actions = (entry.inject as (id: SessionId) => SubagentCatalogInjected)(sid('parent'))
    const projections = face.projections
    const held = Promise.withResolvers<undefined>()
    const refresh = vi.spyOn(face, 'refreshProjections').mockImplementation(async (id) => {
      if (id === sid('parent')) projections[id] = { state: 'ready', error: null, values: { subagentCatalog: [
        { id: sid('external'), mode: 'external', createdAt: 1 },
        ...['c1', 'c2', 'legacy', 'blocked', 'failed'].map(id => ({ id: sid(id), mode: 'one-shot' as const, createdAt: 1 })),
      ] } }
      if (id === sid('c1')) {
        await held.promise
        projections[id] = { state: 'ready', error: null, values: { subagentCatalog: [
          { id: sid('grandchild'), mode: 'one-shot', createdAt: 1 },
        ] } }
      }
    })
    onTestFinished(() => { refresh.mockRestore() })
    projections[sid('blocked')] = { state: 'migration-required', error: null, values: {} }
    projections[sid('failed')] = { state: 'error', error: null, values: {} }
    const reading = actions.prepareCatalog(sid('parent'))
    await vi.waitFor(() => { expect(refresh.mock.calls).toEqual([[sid('parent')], [sid('c1')]]) })
    held.resolve(undefined)
    await reading
    expect(refresh.mock.calls).toEqual([[sid('parent')], [sid('c1')], [sid('c2')]])
    await actions.prepareCatalog(sid('c2'))
    projections[sid('c2')] = { state: 'ready', error: null, values: {} }
    await actions.prepareCatalog(sid('c2'))
    expect(refresh.mock.calls.slice(3)).toEqual([[sid('c2')], [sid('c2')]])
  })

  it('registers catalog actions and selects read-only subagent composers from session facts', async () => {
    const { ctx, face } = await fullBench(FAMILY)
    const catalogEntry = ctx.slots.entries('conversation.session.header.lineage')
      .find(entry => entry.component === SubagentHeaderLineage)!
    const actions = (catalogEntry.inject as unknown as (id: SessionId) => SubagentCatalogInjected)(sid('parent'))
    const address: SubagentAddress = {
      parentSessionId: sid('parent'),
      childSessionId: sid('c1'),
      mode: 'continuable',
    }
    actions.openChild(address)
    actions.openChildAside(address)
    actions.refreshProjection(sid('parent'))
    expect(face.actionCalls).toEqual([
      { method: 'openSession', args: [address] },
      {
        method: 'openResource',
        args: [
          'dsh-resource://subagentchat/session/c1?parent=parent&mode=continuable',
          { kind: 'subagentchat', preferNewPane: true },
        ],
      },
      { method: 'refreshProjections', args: [sid('parent')] },
    ])

    expect(ctx.slots.entries('conversation.session.panel.section')).toHaveLength(0)
    expect(ctx.slots.entries('conversation.session.panel.section.actions')).toHaveLength(0)

    const composerEntry = ctx.slots.entries('conversation.composer')
      .find(entry => entry.component === SubagentReadOnlyComposer)!
    const select = composerEntry.select as (owner: ComposerChainProps) => SubagentReadOnlyMatch | null
    const owner = (
      subagent: SessionSnapshot['subagent'] | undefined,
      running = false,
    ): ComposerChainProps => ({
      sessionId: subagent?.address.childSessionId,
      session: subagent === undefined
        ? undefined
        : ({ subagent, running } as SessionSnapshot),
      pendingInteraction: undefined,
    })
    expect(select(owner(undefined))).toBeNull()
    expect(select(owner(null))).toBeNull()
    expect(select(owner({ address: { ...address, mode: 'one-shot' } })))
      .toEqual({ reason: 'one-shot' })
    // One-shot stays read-only even while running: it has no stop action.
    expect(select(owner({ address: { ...address, mode: 'one-shot' } }, true)))
      .toEqual({ reason: 'one-shot' })
    expect(select(owner({ address: { ...address, mode: 'unknown' } })))
      .toEqual({ reason: 'unknown' })
    expect(select(owner({ address }))).toBeNull()
    expect(select(owner({ address }, true))).toBeNull()
  })
})
