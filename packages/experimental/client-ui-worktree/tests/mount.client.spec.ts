// @vitest-environment jsdom
/**
 * Worktree surface registration: the Remote mount, slot entries, per-Session state streams, actions and their
 * notices, the worktree row settings, archive cleanup notices, and unload.
 */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { WorktreeCleanup } from '@deepseek-ai/dsh-experimental-worktree/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type RemoteResult, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { de, en, NS } from '../src/client/locales.ts'
import { inject, mountWorktreeUi } from '../src/client/mount.ts'
import type { WorktreeNotices } from '../src/client/notices.ts'
import { SessionHoverWorktree, SessionRowWorktree } from '../src/client/SessionListWorktree.tsx'
import { WorktreeProgress, type WorktreeProgressInjected } from '../src/client/WorktreeProgress.tsx'
import { WorktreeSettings } from '../src/client/WorktreeSettings.tsx'
import type { WorktreeSettingsInjected, WorktreeSettings as WorktreeSettingsFields } from '../src/client/worktree-settings-form.ts'
import { WorktreeToast } from '../src/client/WorktreeToast.tsx'
import { WorktreeToggle, type WorktreeToggleInjected } from '../src/client/WorktreeToggle.tsx'
import type { WorktreeUiBases, WorktreeUiState } from '../src/types.ts'
import { feed, ready, requested, settle } from './fixtures.client.ts'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-worktree', descriptors: [] }
const S1 = brandString<SessionId>('s1')
const S2 = brandString<SessionId>('s2')
const BASES: WorktreeUiBases = { current: { ref: 'refs/heads/main', name: 'main' }, defaults: [], local: [], remotes: [] }
const OK: RemoteResult<void> = { ok: true, value: undefined }

/** What the cleanup Remote resolves to. */
type Cleanup = RemoteResult<WorktreeCleanup | null>

const REFUSED = {
  started: { ok: false, error: new RemoteError('worktreeUi/session-started', 'started', {}) },
  busy: { ok: false, error: new RemoteError('worktreeUi/session-busy', 'busy', {}) },
  restore: { ok: false, error: new RemoteError('worktreeUi/restore-failed', 'fatal: \'/work/repo-dsh\' already exists', {}) },
  failed: { ok: false, error: new RemoteError('gateway/bad-request', 'failed', {}) },
  exists: { ok: false, error: new RemoteError('worktreeUi/branch-exists', 'taken', {}) },
  invalidName: { ok: false, error: new RemoteError('worktreeUi/invalid-name', 'invalid', {}) },
} satisfies Record<string, RemoteResult<never>>

function isToggleFace(value: Record<string, unknown>): value is Record<string, unknown> & WorktreeToggleInjected {
  return typeof value.request === 'function' && typeof value.cancel === 'function' && typeof value.bases === 'function'
    && typeof value.prefixChoice === 'object'
}

function isProgressFace(value: Record<string, unknown>): value is Record<string, unknown> & WorktreeProgressInjected {
  return typeof value.stop === 'function' && typeof value.retry === 'function' && typeof value.withdraw === 'function'
    && typeof value.restore === 'function' && typeof value.leave === 'function' && typeof value.prefixChoice === 'object'
}

function isToastFace(value: Record<string, unknown>): value is Record<string, unknown> & Pick<WorktreeNotices, 'hooks' | 'dismiss'> {
  return typeof value.dismiss === 'function' && typeof value.hooks === 'object'
}

function isSettingsFace(value: Record<string, unknown>): value is Record<string, unknown> & WorktreeSettingsInjected {
  return typeof value.edit === 'function' && typeof value.save === 'function' && typeof value.hooks === 'object'
}

/** A Session binding whose history opening settled with `openState`. */
function opened(openState = 'open', openError: Error | null = null) {
  return { session: { getSnapshot: () => ({ openState, openError }) } }
}

/** The archive notice the Workspace shows when no plugin replaces it. */
function fallback() {
  return Promise.resolve({ text: 'fallback', tone: 'success' as const })
}

async function base() {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
  }
  const remote = new Remote()
  const streams: ReturnType<typeof feed>[] = []
  const worktreeUi = {
    follow: vi.fn((_sessionId: SessionId, signal: AbortSignal) => {
      const handle = feed(signal)
      streams.push(handle)
      return handle
    }),
    worktreeCleanup: vi.fn(async (_sessionId: SessionId, _revision: number | null): Promise<Cleanup> => ({ ok: true, value: null })),
    worktreeBases: vi.fn(async (_sessionId: SessionId, _query: string, _signal?: AbortSignal): Promise<RemoteResult<WorktreeUiBases>> =>
      ({ ok: true, value: BASES })),
    revisit: vi.fn(async (_sessionId: SessionId): Promise<RemoteResult<WorktreeUiState | null>> => ({ ok: true, value: null })),
    requestWorktree: vi.fn(async (_sessionId: SessionId, _from: string | null, _name: string | null): Promise<RemoteResult<void>> => OK),
    requestFromCheckout: vi.fn(async (_sessionId: SessionId): Promise<RemoteResult<void>> => OK),
    cancelWorktree: vi.fn(async (_sessionId: SessionId): Promise<RemoteResult<void>> => OK),
    stopCreation: vi.fn(async (_sessionId: SessionId): Promise<RemoteResult<void>> => OK),
    retryWorktree: vi.fn(async (_sessionId: SessionId, _fetch: boolean): Promise<RemoteResult<void>> => OK),
    restoreWorktree: vi.fn(async (_sessionId: SessionId): Promise<RemoteResult<void>> => OK),
    continueInProject: vi.fn(async (_sessionId: SessionId): Promise<RemoteResult<void>> => OK),
  }
  ctx.provide('remote.worktreeUi', worktreeUi)
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.locale.setLocale('en')
  const scopes = new Map<SessionId, ReturnType<Context['plugin']>>()
  const sessions = {
    scope: vi.fn<(id: SessionId) => Context | undefined>((id) => {
      let fiber = scopes.get(id)
      if (fiber === undefined) { fiber = ctx.plugin(() => {}); scopes.set(id, fiber) }
      return fiber.ctx
    }),
    // A reference to a retained Session whose opening has settled; only its identity, readiness, open state, and release are supplied.
    retain: vi.fn((sessionId: SessionId, _options: { readonly source: string; readonly signal?: AbortSignal }) =>
      ({ sessionId, ready: Promise.resolve(opened()), release: vi.fn() })),
  }
  ctx.provide('sessions', sessions)
  const worktreeForm = stubConfigForm<WorktreeSettingsFields>()
  const formNames: string[] = []
  ctx.provide('configForms', {
    get: (name: string) => {
      formNames.push(name)
      return worktreeForm.scope
    },
  } as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: {
      'conversation.hero.options': { kind: 'list', scope: 'session' },
      'conversation.input.dock': { kind: 'list', scope: 'session' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'plugins.row.config': { kind: 'keyed', scope: 'root' },
      'sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true },
      'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  return { ctx, remote, unmount, streams, worktreeUi, sessions, scopes, worktreeForm, formNames }
}

async function fixture() {
  const b = await base()
  let dispose: (() => Promise<void>) | undefined
  await b.ctx.plugin({ inject: [...inject], apply: async (plugin: Context) => { dispose = await mountWorktreeUi(plugin, REMOTE) } })
  assert(dispose !== undefined)
  const entry = (slot: Parameters<typeof b.ctx.slots.entries>[0], component: unknown) =>
    b.ctx.slots.entries(slot).find(candidate => candidate.component === component)
  const toggleInject = entry('conversation.hero.options', WorktreeToggle)?.inject
  const progressInject = entry('conversation.input.dock', WorktreeProgress)?.inject
  const toastInject = entry('shell.overlay', WorktreeToast)?.inject
  const settingsInject = entry('plugins.row.config', WorktreeSettings)?.inject
  assert(toggleInject !== undefined && progressInject !== undefined && toastInject !== undefined && settingsInject !== undefined)
  const toggle = (sessionId: SessionId): WorktreeToggleInjected => {
    const value = toggleInject(sessionId as never)
    assert(isToggleFace(value))
    return value
  }
  const progress = (sessionId: SessionId): WorktreeProgressInjected => {
    const value = progressInject(sessionId as never)
    assert(isProgressFace(value))
    return value
  }
  const toast = (): Pick<WorktreeNotices, 'hooks' | 'dismiss'> => {
    const value = toastInject(undefined as never)
    assert(isToastFace(value))
    return value
  }
  const settings = (): WorktreeSettingsInjected => {
    const value = settingsInject(undefined as never)
    assert(isSettingsFace(value))
    return value
  }
  const notice = () => toast().hooks.notice.getSnapshot()
  return { ...b, dispose, entry, toggle, progress, toast, settings, notice }
}

describe('mountWorktreeUi registration', () => {
  it('declares the browser services it needs', () => {
    expect(inject).toEqual(['remote', 'slots', 'locale', 'sessions', 'configForms'])
  })

  it('registers the New Session option, the card above the composer, the toast, and the worktree row page', async () => {
    const f = await fixture()
    expect(f.entry('conversation.hero.options', WorktreeToggle)).toMatchObject({ options: { id: 'worktree-ui.option' }, locale: NS })
    expect(f.entry('conversation.input.dock', WorktreeProgress)).toMatchObject({ options: { id: 'worktree-ui.progress', order: 5 }, locale: NS })
    expect(f.entry('shell.overlay', WorktreeToast)).toMatchObject({ options: { id: 'worktree-ui.toast' }, locale: NS })
    expect(f.entry('plugins.row.config', WorktreeSettings))
      .toMatchObject({ options: { key: '@deepseek-ai/dsh-experimental-forge-bundle#worktree' }, locale: NS })
    expect(f.formNames).toEqual(['worktree'])
    expect(f.notice()).toBeNull()
    expect(f.worktreeUi.follow).not.toHaveBeenCalled()
    await f.dispose()
  })

  it('registers the Session row icon and hover section ahead of orders 10 and 20, without a face or a stream, and withdraws them on unload', async () => {
    const f = await fixture()
    const row = f.entry('sidebar.session.row.trailing', SessionRowWorktree)
    const hover = f.entry('sidebar.session.row.hover', SessionHoverWorktree)

    expect(row).toMatchObject({ options: { id: 'worktree-ui.row', order: 5 }, locale: NS })
    expect(hover).toMatchObject({ options: { id: 'worktree-ui.row', order: 15 }, locale: NS })
    expect(row?.inject).toBeUndefined()
    expect(hover?.inject).toBeUndefined()
    expect(f.worktreeUi.follow).not.toHaveBeenCalled()

    await f.dispose()

    expect(f.entry('sidebar.session.row.trailing', SessionRowWorktree)).toBeUndefined()
    expect(f.entry('sidebar.session.row.hover', SessionHoverWorktree)).toBeUndefined()
  })

  it('registers its copy in every shipped language', async () => {
    const f = await fixture()
    const t = f.ctx.locale.bind(NS)
    expect(t('worktree.label')).toBe(en['worktree.label'])
    f.ctx.locale.addLanguage({ id: 'de', label: 'Deutsch', fallback: 'en' })
    f.ctx.locale.setLocale('de')
    expect(t('worktree.label')).toBe(de['worktree.label'])
    expect(t('worktree.base', { branch: 'main' })).toBe(de['worktree.base'].replace('{branch}', 'main'))
    await f.dispose()
  })

  it('withdraws every entry, the copy, the settings form, and the notice handlers, closes the streams, and unmounts the Remote on unload', async () => {
    const f = await fixture()
    f.toggle(S1).hooks.worktree.subscribe(() => {})
    f.progress(S2)
    await vi.waitFor(() => { expect(f.streams).toHaveLength(1) })
    expect(f.worktreeForm.listenerCount()).toBeGreaterThan(0)
    expect(() => f.ctx.locale.register(NS, 'en', {})).toThrow('already has locale')

    await f.dispose()

    expect(f.streams[0]?.disposed).toHaveBeenCalled()
    expect(f.streams[0]?.signal?.aborted).toBe(true)
    expect(f.unmount).toHaveBeenCalledOnce()
    for (const [slot, component] of [
      ['conversation.hero.options', WorktreeToggle],
      ['conversation.input.dock', WorktreeProgress],
      ['shell.overlay', WorktreeToast],
      ['plugins.row.config', WorktreeSettings],
    ] as const) expect(f.entry(slot, component)).toBeUndefined()
    expect(f.worktreeForm.listenerCount()).toBe(0)
    f.ctx.locale.register(NS, 'en', {})()
    f.ctx.emit('connection/reset')
    expect(f.worktreeUi.follow).toHaveBeenCalledOnce()
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual(await fallback())
    f.ctx.emit('workspace/sessions-archived', [S1])
    await settle()
    expect(f.worktreeUi.worktreeCleanup).not.toHaveBeenCalled()
  })

  it('withdraws what it registered and unmounts the Remote when the UI registration fails', async () => {
    const b = await base()
    const original = b.ctx.slots.inject.bind(b.ctx.slots)
    vi.spyOn(b.ctx.slots, 'inject').mockImplementation((name, ...rest) => {
      if (name === 'shell.overlay') throw new Error('slot failed')
      return original(name, ...rest)
    })
    const fiber = b.ctx.plugin({ inject: [...inject], apply: (plugin: Context) => mountWorktreeUi(plugin, REMOTE) })
    await expect(fiber).rejects.toThrow('slot failed')
    expect(b.unmount).toHaveBeenCalledOnce()
    expect(b.ctx.slots.entries('conversation.hero.options')).toEqual([])
    expect(b.ctx.slots.entries('conversation.input.dock')).toEqual([])
    b.ctx.locale.register(NS, 'en', {})()
  })
})

describe('mountWorktreeUi Session state', () => {
  it('shares one state stream per Session between the option and the card, reopened after a transport reset', async () => {
    const f = await fixture()
    const worktree = f.toggle(S1).hooks.worktree
    expect(f.progress(S1).hooks.worktree).toBe(worktree)
    expect(f.toggle(S1).hooks.worktree).toBe(worktree)
    expect(f.toggle(S2).hooks.worktree).not.toBe(worktree)
    expect(f.worktreeUi.follow).not.toHaveBeenCalled()

    const seen: unknown[] = []
    const unsubscribe = worktree.subscribe(() => { seen.push(worktree.getSnapshot().state) })
    await vi.waitFor(() => { expect(f.worktreeUi.follow).toHaveBeenCalledWith(S1, expect.any(AbortSignal)) })
    f.streams[0]?.push(requested())
    await vi.waitFor(() => { expect(seen).toEqual([requested()]) })

    f.ctx.emit('connection/reset')
    expect(f.streams[0]?.disposed).toHaveBeenCalled()
    await vi.waitFor(() => { expect(f.worktreeUi.follow).toHaveBeenCalledTimes(2) })
    unsubscribe()
    expect(f.streams[1]?.disposed).toHaveBeenCalled()
    await f.dispose()
  })

  it('follows a Session only after the Session opened, holding a reference until the stream ends', async () => {
    const f = await fixture()
    const opening = Promise.withResolvers<ReturnType<typeof opened>>()
    const release = vi.fn()
    f.sessions.retain.mockReturnValueOnce({ sessionId: S1, ready: opening.promise, release })
    const unsubscribe = f.toggle(S1).hooks.worktree.subscribe(() => {})
    expect(f.sessions.retain.mock.calls.at(-1)?.[0]).toBe(S1)
    expect(f.sessions.retain.mock.calls.at(-1)?.[1]).toMatchObject({ source: 'worktreeUi' })
    expect(f.sessions.retain.mock.calls.at(-1)?.[1].signal).toBeInstanceOf(AbortSignal)
    await settle()
    expect(f.worktreeUi.follow).not.toHaveBeenCalled()

    opening.resolve(opened())
    await vi.waitFor(() => { expect(f.worktreeUi.follow).toHaveBeenCalledOnce() })
    expect(release).not.toHaveBeenCalled()
    unsubscribe()
    await vi.waitFor(() => { expect(release).toHaveBeenCalledOnce() })
    expect(f.streams[0]?.disposed).toHaveBeenCalled()
    await f.dispose()
  })

  it('releases the reference without following when the surface leaves before the Session opens', async () => {
    const f = await fixture()
    const release = vi.fn()
    f.sessions.retain.mockImplementationOnce((sessionId, options) => {
      const waiting = new Promise<never>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => { reject(new Error('waiter aborted')) }, { once: true })
      })
      return { sessionId, ready: waiting, release }
    })
    const unsubscribe = f.toggle(S1).hooks.worktree.subscribe(() => {})
    await settle()
    unsubscribe()
    await vi.waitFor(() => { expect(release).toHaveBeenCalledOnce() })
    expect(f.worktreeUi.follow).not.toHaveBeenCalled()
    await f.dispose()
  })

  it.each([
    ['with the error its opening reported', opened('error', new Error('history failed'))],
    ['without a reported error', opened('error')],
  ])('shows nothing for a Session that is not open %s, and follows after a transport reset', async (_name, binding) => {
    const f = await fixture()
    const release = vi.fn()
    f.sessions.retain.mockReturnValueOnce({ sessionId: S1, ready: Promise.resolve(binding), release })
    const worktree = f.progress(S1).hooks.worktree
    const reader = vi.fn()
    const unsubscribe = worktree.subscribe(reader)
    await vi.waitFor(() => { expect(release).toHaveBeenCalledOnce() })
    await vi.waitFor(() => { expect(reader).toHaveBeenCalledOnce() })
    expect(worktree.getSnapshot()).toEqual({ state: null })
    expect(f.worktreeUi.follow).not.toHaveBeenCalled()

    f.ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(f.worktreeUi.follow).toHaveBeenCalledOnce() })
    unsubscribe()
    await f.dispose()
  })

  it('releases the state of a closed Session and starts a new one when the Session opens again', async () => {
    const f = await fixture()
    const first = f.toggle(S1)
    first.hooks.worktree.subscribe(() => {})
    await vi.waitFor(() => { expect(f.streams).toHaveLength(1) })
    f.streams[0]?.push(ready())
    await vi.waitFor(() => { expect(first.hooks.worktree.getSnapshot().state).toEqual(ready()) })
    await f.scopes.get(S1)?.dispose()
    f.scopes.delete(S1)
    expect(f.streams[0]?.signal?.aborted).toBe(true)
    const next = f.toggle(S1)
    expect(next.hooks.worktree).not.toBe(first.hooks.worktree)
    expect(next.hooks.worktree.getSnapshot().state).toBeNull()
    expect(f.progress(S1).hooks.worktree).toBe(next.hooks.worktree)
    next.hooks.worktree.subscribe(() => {})
    await vi.waitFor(() => { expect(f.streams).toHaveLength(2) })
    await f.dispose()
  })

  it('keeps the state of a Session without a scope until unload', async () => {
    const f = await fixture()
    f.sessions.scope.mockReturnValue(undefined)
    const worktree = f.toggle(S1).hooks.worktree
    expect(f.progress(S1).hooks.worktree).toBe(worktree)
    worktree.subscribe(() => {})
    await vi.waitFor(() => { expect(f.streams).toHaveLength(1) })
    await f.dispose()
    expect(f.streams[0]?.disposed).toHaveBeenCalled()
  })
})

describe('mountWorktreeUi option actions', () => {
  it('requests and withdraws a worktree through the Remote', async () => {
    const f = await fixture()
    const option = f.toggle(S1)
    expect(await option.request('refs/heads/release', 'fix/x')).toBe('accepted')
    expect(await option.request(null, null)).toBe('accepted')
    expect(await option.cancel()).toBe(true)
    expect(f.worktreeUi.requestWorktree.mock.calls).toEqual([[S1, 'refs/heads/release', 'fix/x'], [S1, null, null]])
    expect(f.worktreeUi.cancelWorktree).toHaveBeenCalledWith(S1)
    expect(f.notice()).toBeNull()
    await f.dispose()
  })

  it.each([
    ['a started Session', REFUSED.started, 'toast.worktreeStarted'],
    ['any other failure', REFUSED.failed, 'toast.worktreeFailed'],
  ])('reports a request or withdrawal refused for %s until the notice is dismissed', async (_label, refusal, key) => {
    const f = await fixture()
    const option = f.toggle(S1)
    f.worktreeUi.requestWorktree.mockResolvedValueOnce(refusal)
    expect(await option.request('refs/heads/main', null)).toBe('failed')
    expect(f.notice()).toMatchObject({ key, tone: 'failure', seq: 1 })
    f.worktreeUi.cancelWorktree.mockResolvedValueOnce(refusal)
    expect(await option.cancel()).toBe(false)
    expect(f.notice()).toMatchObject({ key, tone: 'failure', seq: 2 })
    f.toast().dismiss()
    expect(f.notice()).toBeNull()
    await f.dispose()
  })

  it('asks the Host to request a worktree from the checkout\'s branch, reporting a refusal', async () => {
    const f = await fixture()
    const option = f.toggle(S1)

    expect(await option.requestCurrent()).toBe(true)
    expect(f.notice()).toBeNull()
    f.worktreeUi.requestFromCheckout.mockResolvedValueOnce(REFUSED.started)
    expect(await option.requestCurrent()).toBe(false)
    expect(f.notice()).toMatchObject({ key: 'toast.worktreeStarted', tone: 'failure' })
    f.worktreeUi.requestFromCheckout.mockResolvedValueOnce(REFUSED.failed)
    expect(await option.requestCurrent()).toBe(false)
    expect(f.notice()).toMatchObject({ key: 'toast.worktreeFailed', tone: 'failure' })

    expect(f.worktreeUi.requestFromCheckout.mock.calls).toEqual([[S1], [S1], [S1]])
    expect(f.worktreeUi.requestWorktree).not.toHaveBeenCalled()
    await f.dispose()
  })

  it('asks the Host to read a Session\'s checkout again, once at a time for each Session, also after a failed call', async () => {
    const f = await fixture()
    const first = Promise.withResolvers<RemoteResult<WorktreeUiState | null>>()
    const second = Promise.withResolvers<RemoteResult<WorktreeUiState | null>>()
    f.worktreeUi.revisit.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const option = f.toggle(S1)

    option.refresh()
    option.refresh()
    f.toggle(S2).refresh()
    expect(f.worktreeUi.revisit.mock.calls).toEqual([[S1], [S2]])
    first.resolve({ ok: true, value: null })
    await settle()
    option.refresh()
    expect(f.worktreeUi.revisit.mock.calls).toEqual([[S1], [S2], [S1]])
    f.worktreeUi.revisit.mockRejectedValueOnce(new Error('transport closed'))
    second.resolve({ ok: true, value: null })
    await settle()
    f.toggle(S2).refresh()
    await settle()
    f.toggle(S2).refresh()

    expect(f.worktreeUi.revisit.mock.calls).toEqual([[S1], [S2], [S1], [S2], [S2]])
    expect(f.notice()).toBeNull()
    await f.dispose()
  })

  it.each([
    ['branch-exists', REFUSED.exists],
    ['invalid-name', REFUSED.invalidName],
  ] as const)('returns a branch name refused as %s to the naming dialog without a notice', async (result, refusal) => {
    const f = await fixture()
    f.worktreeUi.requestWorktree.mockResolvedValueOnce(refusal)
    expect(await f.toggle(S1).request(null, 'taken')).toBe(result)
    f.worktreeUi.requestWorktree.mockResolvedValueOnce(refusal)
    expect(await f.progress(S1).request(null, 'taken')).toBe(result)
    expect(f.notice()).toBeNull()
    await f.dispose()
  })

  it('keeps one prefix choice for the option and the card, starting with the prefix, across mounts', async () => {
    const f = await fixture()
    expect(f.toggle(S1).prefixChoice.get()).toBe(true)
    f.progress(S1).prefixChoice.set(false)
    expect(f.toggle(S2).prefixChoice.get()).toBe(false)
    await f.dispose()
    const again = await fixture()
    expect(again.progress(S1).prefixChoice.get()).toBe(false)
    await again.dispose()
  })

  it('starts with the prefix when browser storage holds anything but false', async () => {
    localStorage.setItem('dsh.forge.worktreeNamePrefixed', '"false"')
    const f = await fixture()
    expect(f.toggle(S1).prefixChoice.get()).toBe(true)
    await f.dispose()
  })

  it('lists the bases of a new worktree through the Remote', async () => {
    const f = await fixture()
    const signal = new AbortController().signal
    expect(await f.toggle(S1).bases('rel', signal)).toEqual({ ok: true, value: BASES })
    expect(f.worktreeUi.worktreeBases).toHaveBeenCalledWith(S1, 'rel', signal)
    await f.dispose()
  })
})

describe('mountWorktreeUi card actions', () => {
  it.each([
    ['stops the attempt a message waits for', 'stop' as const, 'stopCreation' as const, []],
    ['makes another attempt for the waiting message', 'retry' as const, 'retryWorktree' as const, [false]],
    ['withdraws the request so the waiting message goes on', 'withdraw' as const, 'cancelWorktree' as const, []],
  ])('%s through the Remote and reports only a failure', async (_label, action, method, args) => {
    const f = await fixture()
    f.progress(S1)[action](false)
    await settle()
    expect(f.worktreeUi[method]).toHaveBeenCalledWith(S1, ...args)
    expect(f.notice()).toBeNull()

    f.worktreeUi[method].mockResolvedValueOnce(REFUSED.busy)
    f.progress(S1)[action](false)
    await settle()
    expect(f.notice()).toMatchObject({ key: 'toast.worktreeFailed', tone: 'failure' })
    await f.dispose()
  })

  it('restores a removed worktree through the Remote and confirms it', async () => {
    const f = await fixture()
    expect(await f.progress(S1).restore()).toBeUndefined()
    expect(f.worktreeUi.restoreWorktree).toHaveBeenCalledWith(S1)
    expect(f.notice()).toMatchObject({ key: 'toast.restored', tone: 'success' })
    await f.dispose()
  })

  it('returns why a restore failed for the card to show, without a notice', async () => {
    const f = await fixture()
    f.worktreeUi.restoreWorktree.mockResolvedValueOnce(REFUSED.restore)
    expect(await f.progress(S1).restore()).toBe('fatal: \'/work/repo-dsh\' already exists')
    expect(f.notice()).toBeNull()
    await f.dispose()
  })

  it('continues in the project through the Remote and reports only a failure', async () => {
    const f = await fixture()
    f.progress(S1).leave()
    await settle()
    expect(f.worktreeUi.continueInProject).toHaveBeenCalledWith(S1)
    expect(f.notice()).toBeNull()

    f.worktreeUi.continueInProject.mockResolvedValueOnce(REFUSED.busy)
    f.progress(S1).leave()
    await settle()
    expect(f.notice()).toMatchObject({ key: 'toast.leaveFailed', tone: 'failure' })
    await f.dispose()
  })
})

describe('mountWorktreeUi worktree row settings', () => {
  it('stages the retain switch over the worktree entry\'s form as a boolean write', async () => {
    const f = await fixture()
    const face = f.settings()
    f.worktreeForm.publish({ status: 'ready', value: { retainOnArchive: false }, base: { retainOnArchive: false }, user: {}, writable: true })
    expect(face.hooks.worktreeForm.getSnapshot()).toMatchObject({ available: true, dirty: false, retainOnArchive: { text: 'false' } })
    face.edit('retainOnArchive', 'true')
    expect(face.hooks.worktreeForm.getSnapshot()).toMatchObject({ dirty: true, retainOnArchive: { text: 'true', overridden: true } })
    face.save()
    await vi.waitFor(() => { expect(f.worktreeForm.mutate).toHaveBeenCalledOnce() })
    expect(f.worktreeForm.mutate.mock.calls[0]?.[0]).toEqual([{ op: 'set', path: ['retainOnArchive'], value: true }])
    await f.dispose()
    expect(f.worktreeForm.listenerCount()).toBe(0)
  })
})

describe('mountWorktreeUi archive notices', () => {
  it('uses the scheduled cleanup notice and reports a later failure', async () => {
    const f = await fixture()
    const failed = vi.fn()
    f.ctx.on('workspace/archive-followup-failed', failed)
    const completed = Promise.withResolvers<Cleanup>()
    f.worktreeUi.worktreeCleanup.mockImplementation(async (_id, revision) => revision === null
      ? { ok: true, value: { revision: 1, status: 'scheduled' } }
      : await completed.promise)
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual({ text: en['toast.archiveCleanupScheduled'], tone: 'success' })
    expect(f.worktreeUi.worktreeCleanup.mock.calls).toEqual([[S1, null], [S1, 1]])
    completed.resolve({ ok: true, value: { revision: 1, status: 'failed' } })
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledWith(S1, en['toast.archiveCleanupFailed']) })
    expect(f.notice()).toBeNull()
    await f.dispose()
  })

  it.each(['retained', 'removed'] as const)('leaves the ordinary archive notice for %s worktrees', async (status) => {
    const f = await fixture()
    f.worktreeUi.worktreeCleanup.mockResolvedValue({ ok: true, value: { revision: 1, status } })
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual(await fallback())
    expect(f.worktreeUi.worktreeCleanup).toHaveBeenCalledOnce()
    await f.dispose()
  })

  it.each([
    ['ends removed', { ok: true, value: { revision: 1, status: 'removed' } }],
    ['has no result any more', { ok: true, value: null }],
    ['cannot be read', REFUSED.failed],
  ] satisfies [string, Cleanup][])('emits nothing when a scheduled cleanup %s', async (_label, result) => {
    const f = await fixture()
    const restored = vi.fn()
    const failed = vi.fn()
    f.ctx.on('workspace/archive-followup-settled', restored)
    f.ctx.on('workspace/archive-followup-failed', failed)
    f.worktreeUi.worktreeCleanup.mockImplementation(async (_id, revision) => revision === null
      ? { ok: true, value: { revision: 1, status: 'scheduled' } }
      : result)
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual({ text: en['toast.archiveCleanupScheduled'], tone: 'success' })
    await vi.waitFor(() => { expect(f.worktreeUi.worktreeCleanup).toHaveBeenCalledTimes(2) })
    await settle()
    expect(restored).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    await f.dispose()
  })

  it('restores the ordinary notice when a scheduled cleanup ends retained', async () => {
    const f = await fixture()
    const restored = vi.fn()
    f.ctx.on('workspace/archive-followup-settled', restored)
    f.worktreeUi.worktreeCleanup.mockImplementation(async (_id, revision) =>
      ({ ok: true, value: { revision: 1, status: revision === null ? 'scheduled' : 'retained' } }))
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual({ text: en['toast.archiveCleanupScheduled'], tone: 'success' })
    await vi.waitFor(() => { expect(restored).toHaveBeenCalledWith(S1) })
    await f.dispose()
  })

  it('uses a warning for an already failed cleanup and falls back when its state is unavailable', async () => {
    const f = await fixture()
    f.worktreeUi.worktreeCleanup.mockResolvedValueOnce({ ok: true, value: { revision: 1, status: 'failed' } })
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual({ text: en['toast.archiveCleanupFailed'], tone: 'warning' })
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual(await fallback())
    f.worktreeUi.worktreeCleanup.mockResolvedValueOnce(REFUSED.failed)
    expect(await f.ctx.waterfall('workspace/archive-notice', S1, fallback)).toEqual(await fallback())
    await f.dispose()
  })

  it.each(['result', 'rejection'] as const)('contains a transport failure and ignores a late %s after unload', async (mode) => {
    const f = await fixture()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failed = vi.fn()
    f.ctx.on('workspace/archive-followup-failed', failed)
    f.worktreeUi.worktreeCleanup.mockResolvedValueOnce({ ok: true, value: { revision: 1, status: 'scheduled' } })
      .mockRejectedValueOnce(new Error('connection lost'))
    await f.ctx.waterfall('workspace/archive-notice', S1, () => Promise.resolve(undefined))
    await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith('archive worktree cleanup result unavailable:', expect.any(Error)) })
    const completed = Promise.withResolvers<Cleanup>()
    f.worktreeUi.worktreeCleanup.mockResolvedValueOnce({ ok: true, value: { revision: 2, status: 'scheduled' } })
      .mockImplementationOnce(async () => await completed.promise)
    await f.ctx.waterfall('workspace/archive-notice', S1, () => Promise.resolve(undefined))
    await f.dispose()
    if (mode === 'result') completed.resolve({ ok: true, value: { revision: 2, status: 'failed' } })
    else completed.reject(new Error('late connection loss'))
    await completed.promise.catch(() => {})
    await settle()
    expect(failed).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledTimes(1)
  })

  it('reports only cleanup failures, per Session, after a Workspace archive', async () => {
    const f = await fixture()
    const failed = vi.fn()
    const restored = vi.fn()
    f.ctx.on('workspace/archive-followup-failed', failed)
    f.ctx.on('workspace/archive-followup-settled', restored)
    const S3 = brandString<SessionId>('s3')
    const S4 = brandString<SessionId>('s4')
    const S5 = brandString<SessionId>('s5')
    const later = Promise.withResolvers<Cleanup>()
    f.worktreeUi.worktreeCleanup.mockImplementation(async (id, revision): Promise<Cleanup> => {
      if (id === S1) return { ok: true, value: { revision: 1, status: 'failed' } }
      if (id === S2) return revision === null ? { ok: true, value: { revision: 2, status: 'scheduled' } } : await later.promise
      if (id === S3) return { ok: true, value: { revision: 3, status: revision === null ? 'scheduled' : 'retained' } }
      if (id === S4) return { ok: true, value: null }
      return id === S5 ? { ok: true, value: { revision: 5, status: 'removed' } } : REFUSED.failed
    })
    f.ctx.emit('workspace/sessions-archived', [S1, S2, S3, S4, S5, brandString<SessionId>('refused')])
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledWith(S1, en['toast.archiveCleanupFailed']) })
    later.resolve({ ok: true, value: { revision: 2, status: 'failed' } })
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledWith(S2, en['toast.archiveCleanupFailed']) })
    await vi.waitFor(() => { expect(f.worktreeUi.worktreeCleanup).toHaveBeenCalledWith(S3, 3) })
    await settle()
    // The count notice announced no cleanup, so a retained worktree restores nothing.
    expect(restored).not.toHaveBeenCalled()
    expect(failed).toHaveBeenCalledTimes(2)
    expect(f.notice()).toBeNull()
    await f.dispose()
  })

  it.each(['result', 'rejection'] as const)('contains a Workspace archive state failure and ignores a late %s after unload', async (mode) => {
    const f = await fixture()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failed = vi.fn()
    f.ctx.on('workspace/archive-followup-failed', failed)
    f.worktreeUi.worktreeCleanup.mockRejectedValueOnce(new Error('connection lost'))
    f.ctx.emit('workspace/sessions-archived', [S1])
    await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith('archive worktree cleanup state unavailable:', expect.any(Error)) })
    const state = Promise.withResolvers<Cleanup>()
    f.worktreeUi.worktreeCleanup.mockImplementationOnce(async () => await state.promise)
    f.ctx.emit('workspace/sessions-archived', [S1])
    await f.dispose()
    if (mode === 'result') state.resolve({ ok: true, value: { revision: 1, status: 'failed' } })
    else state.reject(new Error('late connection loss'))
    await state.promise.catch(() => {})
    await settle()
    expect(failed).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledTimes(1)
  })
})
