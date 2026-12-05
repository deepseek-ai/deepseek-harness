/**
 * The browser half: the sent-message action entry, the root confirmation and
 * failure overlay, the one-at-a-time retraction per Session, the child hand-off
 * once the Host lists the child, and disposal.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { RewindRequest } from '../src/types.ts'
import { inject, mountRewind } from '../src/client/mount.ts'
import {
  RetractAction, RewindOverlay, type RetractActionInjected, type RewindNotice, type RewindOverlayInjected,
} from '../src/client/RetractAction.tsx'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-rewind', descriptors: [] }
const sessionId = brandString<SessionId>('s1'), childId = brandString<SessionId>('child'), messageId = brandString<MessageId>('m2')
const roots: Context[] = []
/** Let every settled Remote response and its continuation run. */
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

type RemoteOutcome<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string; details: Record<string, unknown> } }

async function fixture(options: { title?: string; failSlot?: boolean } = {}) {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  roots.push(ctx)
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      const owned = this.ctx.effect(() => unmount)
      return async () => { await owned() }
    }
  }
  new Remote()
  type RewindOutcome = RemoteOutcome<{ sessionId: SessionId; sourceArchived: boolean }>
  const rewind = vi.fn(async (_request: { sessionId: SessionId; messageId: MessageId }): Promise<RewindOutcome> =>
    ({ ok: true, value: { sessionId: childId, sourceArchived: true } }))
  const rename = vi.fn(async (_request: { sessionId: SessionId; title: string }): Promise<RemoteOutcome<{ title: string; seq: number }>> =>
    ({ ok: true, value: { title: 'Release checklist', seq: 9 } }))
  ctx.provide('remote.rewind', { rewind })
  ctx.provide('remote.session', { rename })
  ctx.provide('locale', new LocaleRuntime(ctx))
  type Row = { id: SessionId; title?: string; retainedBy: { mainView?: number } }
  const list = createSnapshotStore<{ byId: Record<string, Row> }>({
    byId: { [sessionId]: { id: sessionId, retainedBy: { mainView: 1 }, ...options.title === undefined ? {} : { title: options.title } } },
  })
  /** The Host's announcement of the child over the Session list, which the rewind response does not order against. */
  const announce = (id: SessionId = childId): void => {
    list.set({ ...list.getSnapshot(), byId: { ...list.getSnapshot().byId, [id]: { id, retainedBy: {} } } })
  }
  /** The main view shows `id`, which the list marks through `mainView` retention; no Session with undefined. */
  const view = (id: SessionId | undefined): void => {
    list.set({ byId: Object.fromEntries(Object.entries(list.getSnapshot().byId)
      .map(([key, row]) => [key, { ...row, retainedBy: key === id ? { mainView: 1 } : {} }])) })
  }
  const childOf = (source: SessionId): SessionId => (source === sessionId ? childId : brandString<SessionId>(`child-of-${source}`))
  // The Host announces the child as the rewind resolves unless a test holds the announcement back.
  let announced = true
  rewind.mockImplementation(async (request) => {
    if (announced) announce(childOf(request.sessionId))
    return { ok: true, value: { sessionId: childOf(request.sessionId), sourceArchived: true } }
  })
  const openSession = vi.fn((_id: SessionId) => {})
  const archiveSession = vi.fn(async (_id: SessionId, _opts?: { stopActivity?: boolean }) => {})
  ctx.provide('uiWorkspace', { openSession, archiveSession } as never)
  ctx.provide('sessions', { list } as never)
  const errors: string[] = []
  vi.spyOn(ctx.logger, 'error').mockImplementation((message: string) => { errors.push(message) })
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: {
      'shell.overlay': { kind: 'list', scope: 'root' },
      'conversation.chat.user-actions': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
  if (options.failSlot === true) vi.spyOn(ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('slot failed') })
  const mount = () => ctx.plugin({ inject: [...inject], apply: scope => mountRewind(scope, REMOTE) })
  const overlay = () => {
    const entry = ctx.slots.entries('shell.overlay').find(candidate => candidate.component === RewindOverlay)
    const injected = entry?.inject
    if (injected === undefined) throw new Error('rewind overlay entry is not registered')
    const face = injected('root' as never)
    const hooks = face['hooks'] as RewindOverlayInjected['hooks']
    return {
      target: () => hooks.confirmTarget.getSnapshot(),
      notice: () => hooks.notice.getSnapshot(),
      confirm: face['confirm'] as RewindOverlayInjected['confirm'],
      cancel: face['cancel'] as RewindOverlayInjected['cancel'],
      dismissNotice: face['dismissNotice'] as RewindOverlayInjected['dismissNotice'],
    }
  }
  /** Call the entry's inject as the renderer does for a session-scoped slot. */
  const action = (id: SessionId = sessionId) => {
    const entry = ctx.slots.entries('conversation.chat.user-actions').find(candidate => candidate.component === RetractAction)
    const injected = entry?.inject
    if (injected === undefined) throw new Error('retract action entry is not registered')
    const face = injected(id as never)
    const hooks = face['hooks'] as { retracting?: ObservableSnapshot<ReadonlySet<SessionId>> } | undefined
    if (typeof face['requestRetract'] !== 'function' || hooks?.retracting === undefined) {
      throw new Error('retract action entry injects no requestRetract verb or retracting store')
    }
    const retracting = hooks.retracting
    const request = face['requestRetract'] as RetractActionInjected['requestRetract']
    return {
      request,
      retract: (mid: MessageId): Promise<boolean> => {
        request(mid)
        return overlay().confirm()
      },
      pending: () => retracting.getSnapshot().has(id),
      subscribe: (listener: () => void) => retracting.subscribe(listener),
    }
  }
  const holdAnnouncement = (): void => { announced = false }
  return {
    ctx, unmount, rewind, rename, announce, holdAnnouncement, view,
    openSession, archiveSession, errors, mount, action, overlay,
  }
}

it('registers the action and overlay; confirming a requested retraction rewinds, titles the child, opens it, and clears confirmation', async () => {
  const b = await fixture({ title: 'Release checklist' })
  await b.mount()
  expect(b.ctx.slots.entries('conversation.chat.user-actions').find(entry => entry.component === RetractAction))
    .toMatchObject({ options: { id: 'rewind-retract', order: 90 }, locale: 'rewind' })
  expect(b.ctx.slots.entries('shell.overlay').find(entry => entry.component === RewindOverlay))
    .toMatchObject({ options: { id: 'rewind.overlay' }, locale: 'rewind' })
  expect(b.ctx.locale.bind('rewind')('action')).toBe('Retract and redo from here')

  // Idle cancel and idle confirm are safe no-ops.
  b.overlay().cancel()
  await expect(b.overlay().confirm()).resolves.toBe(false)

  // Requesting opens confirmation; cancelling dismisses it without calling the Remote.
  b.action().request(messageId)
  expect(b.overlay().target()).toEqual<RewindRequest>({ sessionId, messageId })
  b.overlay().cancel()
  expect(b.overlay().target()).toBeNull()
  expect(b.rewind).not.toHaveBeenCalled()

  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.overlay().target()).toBeNull()
  expect(b.rewind).toHaveBeenCalledExactlyOnceWith({ sessionId, messageId })
  expect(b.rename).toHaveBeenCalledExactlyOnceWith({ sessionId: childId, title: 'Release checklist' })
  expect(b.openSession).toHaveBeenCalledExactlyOnceWith(childId)
  expect(b.archiveSession).not.toHaveBeenCalled()
  expect(b.errors).toEqual([])

  // An announcement that lands after the response holds the open, and the Session's controls, until it arrives;
  // another Session's announcement in between releases nothing.
  const second = brandString<SessionId>('child-2')
  b.rewind.mockResolvedValueOnce({ ok: true, value: { sessionId: second, sourceArchived: true } })
  const later = b.action().retract(messageId)
  await settled()
  expect(b.rename).toHaveBeenCalledTimes(2)
  expect(b.action().pending()).toBe(true)
  expect(b.openSession).toHaveBeenCalledOnce()
  b.announce(brandString<SessionId>('unrelated'))
  await settled()
  expect(b.action().pending()).toBe(true)
  b.announce(second)
  await expect(later).resolves.toBe(true)
  expect(b.openSession).toHaveBeenLastCalledWith(second)
})

it('retracts one message per Session at a time: a second confirm joins the retraction in flight, ignores cancel/request while running, and leaves another Session independent', async () => {
  const b = await fixture({ title: 'Release checklist' })
  await b.mount()
  const other = brandString<SessionId>('s2')
  const first = Promise.withResolvers<Awaited<ReturnType<typeof b.rewind>>>()
  b.rewind.mockReturnValueOnce(first.promise)
  const changes: boolean[][] = []
  const unsubscribe = b.action().subscribe(() => { changes.push([b.action().pending(), b.action(other).pending()]) })
  expect(b.action().pending()).toBe(false)
  b.action().request(messageId)
  const retraction = b.overlay().confirm()
  expect(b.action().pending()).toBe(true)
  expect(b.action(other).pending()).toBe(false)
  // Cancel and new requests on the same Session are ignored while in flight; a second confirm joins the running task.
  b.overlay().cancel()
  b.action().request(brandString<MessageId>('m3'))
  expect(b.overlay().target()).toEqual({ sessionId, messageId })
  const joined = b.overlay().confirm()
  expect(b.rewind).toHaveBeenCalledOnce()
  // Another Session retracts on its own (leaving s1's in-flight confirmation target untouched until s1 settles).
  await expect(b.action(other).retract(messageId)).resolves.toBe(true)
  expect(b.rewind).toHaveBeenCalledTimes(2)
  expect(b.rewind).toHaveBeenLastCalledWith({ sessionId: other, messageId })
  first.resolve({ ok: true, value: { sessionId: childId, sourceArchived: true } })
  b.announce()
  await expect(retraction).resolves.toBe(true)
  await expect(joined).resolves.toBe(true)
  expect(b.action().pending()).toBe(false)
  expect(changes).toEqual([[true, false], [true, true], [true, false], [false, false]])
  unsubscribe()
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.rewind).toHaveBeenCalledTimes(3)
  expect(changes).toHaveLength(4)
})

it('opens an untitled source\'s child without renaming it, retries a failed Host archive, and opens a child whose Workspace attachment failed', async () => {
  const b = await fixture()
  await b.mount()
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.rename).not.toHaveBeenCalled()
  b.rewind.mockImplementationOnce(async () => {
    b.announce()
    return { ok: true, value: { sessionId: childId, sourceArchived: false } }
  })
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.archiveSession).toHaveBeenCalledExactlyOnceWith(sessionId, { stopActivity: true })
  expect(b.errors).toEqual([])
  b.rewind.mockImplementationOnce(async () => {
    b.announce()
    return { ok: true, value: { sessionId: childId, sourceArchived: false } }
  })
  b.archiveSession.mockRejectedValueOnce(new Error('archive offline'))
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.archiveSession).toHaveBeenCalledTimes(2)
  b.rewind.mockResolvedValueOnce({ ok: false, error: { code: 'session/workspace-attach-failed', message: 'full', details: { sessionId: childId, workspaceId: 'ws' } } })
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.openSession).toHaveBeenCalledTimes(4)
  expect(b.errors).toEqual([
    'rewind: source "s1" could not be archived',
    'rewind: session "s1" was rewound into an unattached child',
  ])
})

it('publishes noTurn Toast without logging an error for fork-unavailable, failed Toast with logged error for other refusals, and opens after a title refusal', async () => {
  const b = await fixture({ title: 'Release checklist' })
  await b.mount()
  b.rewind.mockResolvedValueOnce({ ok: false, error: { code: 'session/fork-unavailable', message: 'no completed prefix', details: { sessionId } } })
  await expect(b.action().retract(messageId)).resolves.toBe(false)
  expect(b.overlay().notice()).toEqual<RewindNotice>({ serial: 1, key: 'noTurn' })
  expect(b.errors).toEqual([])
  b.overlay().dismissNotice()
  expect(b.overlay().notice()).toBeNull()

  b.rewind.mockResolvedValueOnce({ ok: false, error: { code: 'rewind/in-flight', message: 'already rewinding', details: { sessionId } } })
  await expect(b.action().retract(messageId)).resolves.toBe(false)
  expect(b.overlay().notice()).toEqual<RewindNotice>({ serial: 2, key: 'failed' })

  b.rewind.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/internal', message: 'offline', details: {} } })
  await expect(b.action().retract(messageId)).resolves.toBe(false)
  expect(b.overlay().notice()).toEqual<RewindNotice>({ serial: 3, key: 'failed' })
  expect(b.openSession).not.toHaveBeenCalled()

  b.rename.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/internal', message: 'title offline', details: {} } })
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.openSession).toHaveBeenCalledExactlyOnceWith(childId)
  expect(b.errors).toEqual([
    'rewind: session "s1" was not rewound',
    'rewind: session "s1" was not rewound',
    'rewind: child "child" keeps its inherited title',
  ])
})

it.each([
  { name: 'the rewind', title: undefined, settle: (b: Awaited<ReturnType<typeof fixture>>) => b.rewind, value: { ok: true, value: { sessionId: childId, sourceArchived: true } } },
  { name: 'the archive retry', title: undefined, settle: (b: Awaited<ReturnType<typeof fixture>>) => b.archiveSession, value: undefined, unarchived: true },
  { name: 'the title', title: 'Release checklist', settle: (b: Awaited<ReturnType<typeof fixture>>) => b.rename, value: { ok: true, value: { title: 'Release checklist', seq: 9 } } },
] as const)('lets a response to $name that lands after disposal touch nothing', async (entry) => {
  const b = await fixture(entry.title === undefined ? {} : { title: entry.title })
  const fiber = b.mount()
  await fiber
  const heldAction = b.action()
  if ('unarchived' in entry) {
    b.rewind.mockImplementationOnce(async () => {
      b.announce()
      return { ok: true, value: { sessionId: childId, sourceArchived: false } }
    })
  }
  const pending = Promise.withResolvers<never>()
  entry.settle(b).mockReturnValueOnce(pending.promise)
  const retraction = heldAction.retract(messageId)
  await settled()
  await fiber.dispose()
  heldAction.request(messageId)
  expect(b.unmount).toHaveBeenCalledOnce()
  expect(b.ctx.slots.entries('conversation.chat.user-actions')).toHaveLength(0)
  if ('unarchived' in entry) pending.reject(new Error('disposed'))
  else pending.resolve(entry.value as never)
  await expect(retraction).resolves.toBe(false)
  expect(b.openSession).not.toHaveBeenCalled()
  expect(b.errors).toEqual([])
})

it('releases a wait for the child\'s listing at disposal, opening nothing', async () => {
  const b = await fixture()
  const fiber = b.mount()
  await fiber
  b.holdAnnouncement()
  const retraction = b.action().retract(messageId)
  await settled()
  expect(b.rewind).toHaveBeenCalledOnce()
  expect(b.action().pending()).toBe(true)
  await fiber.dispose()
  await expect(retraction).resolves.toBe(false)
  b.announce()
  expect(b.openSession).not.toHaveBeenCalled()
  expect(b.errors).toEqual([])
})

it('leaves a Session the user moved to open when the response lands after the move, with the child listed', async () => {
  const b = await fixture({ title: 'Release checklist' })
  await b.mount()
  b.holdAnnouncement()
  const retraction = b.action().retract(messageId)
  await settled()
  // The user opens another Session while the rewind runs; the announcement then lands.
  const other = brandString<SessionId>('elsewhere')
  b.announce(other)
  b.view(other)
  b.announce()
  await expect(retraction).resolves.toBe(true)
  expect(b.openSession).not.toHaveBeenCalled()
  expect(b.errors).toEqual([])
  // Back on the source, or on no Session after the archive cleared the view, the child opens.
  b.view(sessionId)
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.openSession).toHaveBeenCalledExactlyOnceWith(childId)
  b.view(undefined)
  await expect(b.action().retract(messageId)).resolves.toBe(true)
  expect(b.openSession).toHaveBeenCalledTimes(2)
})

it('withdraws the Remote when the action cannot register', async () => {
  const failing = await fixture({ failSlot: true })
  await expect(failing.mount()).rejects.toThrow('slot failed')
  expect(failing.unmount).toHaveBeenCalledOnce()
})

it('loads the browser entry through its generated Remote contribution', async () => {
  vi.doMock('@deepseek-ai/dsh-client-ui-rewind/remote', () => ({ default: REMOTE }))
  onTestFinished(() => { vi.doUnmock('@deepseek-ai/dsh-client-ui-rewind/remote') })
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const b = await fixture()
  const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber
  expect(b.ctx.slots.entries('conversation.chat.user-actions').find(entry => entry.component === RetractAction)).toBeDefined()
  await fiber.dispose()
  expect(b.unmount).toHaveBeenCalledOnce()
})
