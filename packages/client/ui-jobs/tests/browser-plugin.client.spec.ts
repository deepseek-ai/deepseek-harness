/**
 * ui-jobs plugin halves: the browser entry's dictionaries, background-jobs
 * activity source, and keyed icon/status/content slot registrations against
 * the real SlotRegistry (with fiber teardown proving removal — HMR safety),
 * and the inert node entry.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { JobsSnapshot, JobView } from '@deepseek-ai/dsh-api-job-controller/client'
import { Context } from '@deepseek-ai/cordis'
import type { JobId } from '@deepseek-ai/dsh-jobs/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { IconTerminalOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import { apply, inject } from '../src/client/index.ts'
import type { JobHoverCommandInjected, JobOutputPanelInjected } from '../src/client/JobActivityViews.tsx'
import type { SessionPanelActivities } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { apply as applyNode } from '../src/index.ts'
import { en, NS, zh } from '../src/client/locales.ts'

/** Observation requests handed to the stubbed jobs service. */
const observed: [string | undefined, string][] = []
/** Roster watches handed to the stubbed jobs service. */
const watched: string[] = []
/** Roster watches the stubbed jobs service was asked to release. */
const unwatched: string[] = []
/** Job ids the stubbed bound session was asked to kill, and its scripted result. */
const kills: [string, string][] = []
let killResult: { ok: boolean } = { ok: true }

/** Boot the browser half over a real slot tree that declares the keyed activity slots. */
async function bench(options: { withAccess?: boolean; provideSession?: boolean } = {}) {
  const ctx = new Context()
  const state = createSnapshotStore<JobsSnapshot>({ rows: {}, observed: {} })
  let grantKill: (() => () => void) | undefined
  let revokeKill: (() => void) | undefined
  if (options.provideSession !== false) {
    ctx.provide('uiSession', {
      whenAccess: (_sessionId: SessionId, _action: string, callback: () => () => void) => {
        grantKill = callback
        if (options.withAccess === true) revokeKill = callback()
        return () => { revokeKill?.() }
      },
    } as never)
  }
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.panel.activity.icon': { kind: 'keyed', scope: 'session', inline: true },
      'conversation.session.panel.activity.item.details': { kind: 'keyed', scope: 'session' },
      'conversation.session.panel.activity.item.content': { kind: 'keyed', scope: 'session' },
    },
  } as never, () => null)
  ctx.provide('jobs', {
    state,
    watchRows: (sessionId: string) => {
      watched.push(sessionId)
      return () => { unwatched.push(sessionId) }
    },
    observe: (sessionId: string | undefined, id: string) => {
      observed.push([sessionId, id])
      return () => {}
    },
    kill: async (sessionId: string, jobId: string) => {
      kills.push([sessionId, jobId])
      return killResult
    },
  } as never)
  ctx.provide('connection', { api: { settings: {} }, isLoopback: false } as never)
  ctx.provide('remote', { $on: () => () => {} } as never)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  ctx.locale.setLocale('zh')
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return {
    ctx,
    fiber,
    state,
    revokeKill: () => { revokeKill?.() },
    regrantKill: () => { revokeKill = grantKill?.() },
  }
}

function runningJob(over: Partial<JobView> = {}): JobView {
  return {
    id: 'bash-1' as JobView['id'],
    kind: 'bash',
    label: 'pnpm run build',
    status: 'running',
    startedAt: 100,
    output: { total: 0, earliest: 0 },
    ...over,
  }
}

describe('ui-jobs browser half', () => {
  it('declares the services it binds', () => {
    expect(inject).toEqual(['jobs', 'slots', 'locale'])
  })

  it('registers the keyed output content slot with its inject face, and removes it on disposal', async () => {
    const { ctx, fiber, state } = await bench()
    const detailsEntry = ctx.slots.entries('conversation.session.panel.activity.item.details')
      .find(entry => entry.options.key === 'background-jobs')
    const detailsFace = (detailsEntry?.inject as (() => JobHoverCommandInjected) | undefined)?.()
    expect(detailsFace?.hooks.jobs).toBeDefined()
    const contentEntry = ctx.slots.entries('conversation.session.panel.activity.item.content')
      .find(entry => entry.options.key === 'background-jobs')
    const contentFace = (contentEntry?.inject as (() => JobOutputPanelInjected) | undefined)?.()
    expect(contentFace?.hooks.jobs).toBeDefined()
    const stopper = contentFace!.observe(brandString<SessionId>('session'), brandString<JobId>('bash-1'))
    expect(observed).toEqual([['session', 'bash-1']])
    stopper()

    // Without job/kill access, running jobs fail closed and omit onStop.
    const register = vi.fn<SessionPanelActivities['register']>(() => () => {})
    ctx.provide('sessionPanelActivities', { register } as never)
    await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
    state.set({ rows: { open: [runningJob()] }, observed: {} })
    const snap = register.mock.calls[0]![0].observe(brandString<SessionId>('open'))
    const off = snap.subscribe(() => {})
    expect(snap.getSnapshot()[0]?.onStop).toBeUndefined()
    off()

    await fiber.dispose()
    expect(ctx.slots.entries('conversation.session.panel.activity.item.details')).toHaveLength(0)
    expect(ctx.slots.entries('conversation.session.panel.activity.item.content')).toHaveLength(0)
  })

  it('reports a Session\'s jobs as rich activity items while observed, keeps its roster open meanwhile, and respects job/kill access', async () => {
    const { ctx, fiber, state, revokeKill, regrantKill } = await bench({ withAccess: true })
    const removed = vi.fn()
    const register = vi.fn<SessionPanelActivities['register']>(() => removed)
    ctx.provide('sessionPanelActivities', { register } as never)
    await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
    const activity = register.mock.calls[0]![0]
    expect(activity.id).toBe('background-jobs')
    expect(activity.order).toBe(300)
    expect(activity.title()).toBe(zh['list.aria'])
    const iconEntry = ctx.slots.entries('conversation.session.panel.activity.icon').find(entry => entry.options.key === 'background-jobs')
    const renderIcon = iconEntry?.component as (() => object) | undefined
    expect(renderIcon?.()).toMatchObject({ type: IconTerminalOutlineRegular, props: { size: 16 } })

    const job = (id: string, status: JobView['status'], extra: Partial<JobView> = {}): JobView =>
      runningJob({ id: id as JobView['id'], status, ...extra })
    state.set({
      rows: {
        observed: [
          job('bash-1', 'running'),
          job('bash-2', 'stopping'),
          job('bash-3', 'completed', { finishedAt: 5_100, output: { total: 10, earliest: 0 } }),
          job('bash-4', 'killed', { finishedAt: 2_100 }),
          job('bash-5', 'failed', { finishedAt: 3_100, detail: 'boom' }),
        ],
      },
      observed: {},
    })
    const snapshot = activity.observe(brandString<SessionId>('observed'))
    expect(watched).not.toContain('observed')
    const onChange = vi.fn()
    const release = snapshot.subscribe(onChange)
    expect(watched).toContain('observed')

    const initial = snapshot.getSnapshot()
    expect(initial.map(({ id, status, text, action, time }) => ({ id, status, text, action, time }))).toEqual([
      { id: 'bash-1', status: 'running', text: 'pnpm run build', action: { kind: 'expand' }, time: 100 },
      { id: 'bash-2', status: 'running', text: 'pnpm run build', action: { kind: 'expand' }, time: 100 },
      { id: 'bash-3', status: 'done', text: 'pnpm run build', action: { kind: 'expand' }, time: 5_100 },
      { id: 'bash-4', status: 'canceled', text: 'pnpm run build', action: undefined, time: 2_100 },
      { id: 'bash-5', status: 'failed', text: 'pnpm run build', action: undefined, time: 3_100 },
    ])
    // Stop callback routes through jobs.kill and reports admission verdict.
    killResult = { ok: true }
    await expect(initial[0]!.onStop?.()).resolves.toBe(true)
    killResult = { ok: false }
    await expect(initial[0]!.onStop?.()).resolves.toBe(false)
    expect(kills).toEqual([['observed', 'bash-1'], ['observed', 'bash-1']])
    expect(initial[1]!.onStop).toBeUndefined()
    expect(snapshot.getSnapshot()).toBe(initial)

    // Revoking and re-granting job/kill access notifies and toggles onStop.
    revokeKill()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(snapshot.getSnapshot()[0]!.onStop).toBeUndefined()
    regrantKill()
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(snapshot.getSnapshot()[0]!.onStop).toBeDefined()

    // Roster change notifies subscribers; an empty Session reads as empty.
    state.set({ rows: {}, observed: {} })
    expect(onChange).toHaveBeenCalledTimes(3)
    const empty = snapshot.getSnapshot()
    expect(empty).toEqual([])
    expect(snapshot.getSnapshot()).toBe(empty)
    release()
    expect(unwatched).toContain('observed')
    state.set({ rows: { observed: [job('bash-1', 'running')] }, observed: {} })
    expect(onChange).toHaveBeenCalledTimes(3)
    await fiber.dispose()
    expect(removed).toHaveBeenCalledOnce()
  })

  it('registers both dictionaries under its own namespace and releases them with the fiber', async () => {
    const { ctx, fiber } = await bench()
    const translate = ctx.locale.bind(NS)
    expect(translate('list.aria')).toBe(zh['list.aria'])
    ctx.locale.setLocale('en')
    expect(translate('list.aria')).toBe(en['list.aria'])
    await fiber.dispose()
    expect(translate('list.aria')).not.toBe(en['list.aria'])
  })

  it('keeps the English dictionary key-identical to the Chinese source of truth', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

describe('ui-jobs node half', () => {
  it('contributes no host behavior', () => {
    expect(applyNode).not.toThrow()
  })
})
