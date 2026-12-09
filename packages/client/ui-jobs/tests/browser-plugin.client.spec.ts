/**
 * ui-jobs plugin halves: the browser entry's dictionary and header-slot
 * registrations against the real SlotRegistry (with fiber teardown proving
 * removal — HMR safety), and the inert node entry.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { JobsSnapshot, JobView } from '@deepseek-ai/dsh-api-job-controller/client'
import { Context } from '@deepseek-ai/cordis'
import type { JobId } from '@deepseek-ai/dsh-jobs/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { IconTerminalOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import { apply, inject } from '../src/client/index.ts'
import type { JobsSectionInjected } from '../src/client/JobsSection.tsx'
import type { SessionActivities } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { apply as applyNode } from '../src/index.ts'
import { en, NS, zh } from '../src/client/locales.ts'

/** Slot ledger reader: entry ids currently registered in the Session panel section list. */
function sectionEntryIds(ctx: Context): (string | undefined)[] {
  return ctx.slots
    .entries('conversation.session.panel.section')
    .map(entry => entry.options.id)
}

/** Observation requests handed to the stubbed jobs service. */
const observed: [string | undefined, string][] = []
/** Roster watches handed to the stubbed jobs service. */
const watched: string[] = []
/** Roster watches the stubbed jobs service was asked to release. */
const unwatched: string[] = []

/** Job ids the stubbed bound session was asked to kill, and its scripted result. */
const kills: [string, string][] = []
let killResult: { ok: boolean } = { ok: true }

/** Boot the browser half over a real slot tree that declares the header list. */
async function bench(): Promise<{ ctx: Context; fiber: ReturnType<Context['plugin']>; state: ReturnType<typeof createSnapshotStore<JobsSnapshot>> }> {
  const ctx = new Context()
  const state = createSnapshotStore<JobsSnapshot>({ rows: {}, observed: {} })
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.panel.activity.icon': { kind: 'keyed', scope: 'session', inline: true },
      'conversation.session.panel.section': { kind: 'list', scope: 'session' },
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
  // The locale plugin binds a settings scope, which reads the connection handle
  // and the forwarded-event port.
  ctx.provide('connection', { api: { settings: {} }, isLoopback: false } as never)
  ctx.provide('remote', { $on: () => () => {} } as never)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  // These specs assert the shipped Chinese copy. There is no jsdom `window` in
  // this lane, so browser-language detection never runs and the locale comes
  // from FALLBACK_LOCALE (en): state the asserted locale explicitly.
  ctx.locale.setLocale('zh')
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, fiber, state }
}

/** A live job row. */
function runningJob(over: Partial<JobView> = {}): JobView {
  return {
    id: 'bash-1' as JobView['id'],
    kind: 'bash',
    label: 'pnpm run build',
    status: 'running',
    startedAt: 1,
    output: { total: 0, earliest: 0 },
    ...over,
  }
}

describe('ui-jobs browser half', () => {
  it('declares the services it binds', () => {
    expect(inject).toEqual(['jobs', 'slots', 'locale'])
  })

  it('exposes the jobs source and the roster, observation, and kill controls through the inject face', async () => {
    const { ctx } = await bench()
    const entry = ctx.slots
      .entries('conversation.session.panel.section')
      .find(candidate => candidate.options.id === 'background-jobs')
    const inject = entry?.inject as (() => JobsSectionInjected) | undefined
    if (inject === undefined) throw new Error('background-jobs entry registered no inject face')
    const face = inject()
    expect(face.hooks.jobs).toBeDefined()
    const release = face.watchRows(brandString<SessionId>('session'))
    expect(watched).toEqual(['session'])
    release()
    const stopper = face.observe(brandString<SessionId>('session'), brandString<JobId>('bash-1'))
    expect(observed).toEqual([['session', 'bash-1']])
    stopper()

    // The kill control routes through the job service with the row's session
    // and reports the admission verdict.
    killResult = { ok: true }
    await expect(face.killJob(brandString<SessionId>('sess-live'), 'bash-3')).resolves.toBe(true)
    killResult = { ok: false }
    await expect(face.killJob(brandString<SessionId>('sess-live'), 'bash-4')).resolves.toBe(false)
    expect(kills).toEqual([['sess-live', 'bash-3'], ['sess-live', 'bash-4']])
  })

  it('reports a Session\'s jobs as activities while observed, keeps its roster open meanwhile, and leaves with the fiber (HMR safety)', async () => {
    const { ctx, fiber, state } = await bench()
    const removed = vi.fn()
    const registerSource = vi.fn<SessionActivities['registerSource']>(() => removed)
    // The Session panel provides the service; the section registered without waiting for it.
    expect(sectionEntryIds(ctx)).toContain('background-jobs')
    ctx.provide('sessionActivities', { registerSource } as never)
    await vi.waitFor(() => { expect(registerSource).toHaveBeenCalledOnce() })
    const source = registerSource.mock.calls[0]![0]
    // The source shares the section's id, so its island part takes the section's place,
    // and its glyph registers under the same key in the keyed activity icon slot.
    expect(source.id).toBe('background-jobs')
    expect(source.title()).toBe(zh['list.aria'])
    const iconEntry = ctx.slots.entries('conversation.session.panel.activity.icon').find(entry => entry.options.key === 'background-jobs')
    const renderIcon = iconEntry?.component as (() => object) | undefined
    expect(renderIcon?.()).toMatchObject({ type: IconTerminalOutlineRegular, props: { size: 16 } })
    const job = (id: string, status: JobView['status']): JobView => runningJob({ id: id as JobView['id'], status })
    state.set({ rows: { observed: [job('bash-1', 'running'), job('bash-2', 'stopping'), job('bash-3', 'completed'), job('bash-4', 'killed'), job('bash-5', 'failed')] }, observed: {} })
    const snapshot = source.observe(brandString<SessionId>('observed'))
    expect(watched).not.toContain('observed')
    const onChange = vi.fn()
    const release = snapshot.subscribe(onChange)
    expect(watched).toContain('observed')
    // A job that ended on its own or on request is done; one that broke failed.
    const initial = snapshot.getSnapshot()
    expect(initial).toEqual([
      { id: 'bash-1', status: 'running' },
      { id: 'bash-2', status: 'stopping' },
      { id: 'bash-3', status: 'done' },
      { id: 'bash-4', status: 'done' },
      { id: 'bash-5', status: 'failed' },
    ])
    // Repeated reads without store changes keep the cached snapshot reference.
    expect(snapshot.getSnapshot()).toBe(initial)
    // Each roster change notifies subscribers; a Session without rows reads as empty.
    state.set({ rows: {}, observed: {} })
    expect(onChange).toHaveBeenCalledTimes(1)
    const empty = snapshot.getSnapshot()
    expect(empty).toEqual([])
    expect(snapshot.getSnapshot()).toBe(empty)
    expect(unwatched).not.toContain('observed')
    release()
    expect(unwatched).toContain('observed')
    state.set({ rows: { observed: [job('bash-1', 'running')] }, observed: {} })
    expect(onChange).toHaveBeenCalledTimes(1)
    await fiber.dispose()
    expect(removed).toHaveBeenCalledOnce()
  })

  it('registers the Session panel section, and fiber teardown removes it (HMR safety)', async () => {
    const { ctx, fiber } = await bench()
    expect(sectionEntryIds(ctx)).toContain('background-jobs')
    const entry = ctx.slots.entries('conversation.session.panel.section').find(candidate => candidate.options.id === 'background-jobs')
    expect(entry?.options.order).toBe(300)
    expect(resolveSlotLabel(entry?.options.label)).toBe(zh['list.aria'])
    await fiber.dispose()
    expect(sectionEntryIds(ctx)).not.toContain('background-jobs')
  })

  it('registers both dictionaries under its own namespace and releases them with the fiber', async () => {
    const { ctx, fiber } = await bench()
    const translate = ctx.locale.bind(NS)
    expect(translate('list.aria')).toBe(zh['list.aria'])
    ctx.locale.setLocale('en')
    expect(translate('list.aria')).toBe(en['list.aria'])

    // Withdrawn dictionaries leave the key unresolved rather than translated.
    await fiber.dispose()
    expect(translate('list.aria')).not.toBe(en['list.aria'])
  })

  it('keeps the English dictionary key-identical to the Chinese source of truth', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

describe('ui-jobs node half', () => {
  it('contributes no host behavior', () => {
    // The node half exists only so the plugin appears in the Loader tree.
    expect(applyNode).not.toThrow()
  })
})
