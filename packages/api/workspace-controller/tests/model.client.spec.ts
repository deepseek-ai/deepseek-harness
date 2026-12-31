import { describe, expect, it, vi } from 'vitest'
import {
  ClientWorkspaceModel, type WorkspaceRemote,
} from '../src/client/index.ts'
import type {
  EnvironmentId,
  EnvironmentResourcesCheckRequest,
  EnvironmentResourcesCheckValue,
  EnvironmentUpdateRequest,
  EnvironmentValue,
  EnvironmentView,
  WorkspaceArchiveSessionRequest,
  WorkspaceArchiveValue,
  WorkspaceArchiveAllSessionsRequest,
  WorkspaceArchiveAllSessionsValue,
  WorkspaceCreateRequest,
  WorkspaceCreateValue,
  WorkspaceDeleteRequest,
  WorkspaceDeleteSessionRequest,
  WorkspaceDeleteSessionValue,
  WorkspaceDeleteValue,
  WorkspaceFollowFrame,
  WorkspaceInsertBeforeRequest,
  WorkspaceInsertSessionBeforeRequest,
  WorkspaceOrderValue,
  WorkspacePinSessionRequest,
  WorkspacePinValue,
  WorkspaceRenameRequest,
  WorkspaceUnarchiveSessionRequest,
  WorkspaceUnpinSessionRequest,
  WorkspaceValue,
  WorkspaceId,
  WorkspaceView,
} from '../src/types.ts'
import { RemoteError, type RemoteFailure, type RemoteResult, type RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import { streamHandle } from '@deepseek-ai/dsh-remote-mock'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DirectoryResource } from '@deepseek-ai/dsh-workspace/types'

/** Directory resources of the given paths, in order. */
const dirs = (...paths: string[]): DirectoryResource[] => paths.map(path => ({ kind: 'dir', path }))

const sid = (id: string): SessionId => id as SessionId
const wid = (id: string): WorkspaceId => id as WorkspaceId
const eid = (id: string): EnvironmentId => id as EnvironmentId

function workspace(
  id: string,
  sessionIds: readonly SessionId[] = [],
  updatedAt = '2026-01-01T00:00:00.000Z',
): WorkspaceView {
  return {
    workspaceId: wid(id),
    defaultEnvironmentId: eid(`env-${id}`),
    path: `/w/${id}`,
    title: id,
    sessionIds,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
  }
}

function environment(
  id: string,
  updatedAt = '2026-01-01T00:00:00.000Z',
  overrides: Partial<EnvironmentView> = {},
): EnvironmentView {
  return {
    environmentId: eid(id),
    resources: [{ kind: 'dir', path: `/e/${id}` }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    ...overrides,
  }
}

function remoteOk<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

function workspaceError(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, reject, resolve }
}

class FakeWorkspaceRemote implements WorkspaceRemote {
  readonly initializeDefault = vi.fn<WorkspaceRemote['initializeDefault']>(async () => remoteOk({ workspace: workspace('default') }))
  readonly calls: Array<{ readonly method: string; readonly request: unknown }> = []
  onCreate: (request: WorkspaceCreateRequest) => Promise<RemoteResult<WorkspaceCreateValue>> = request =>
    Promise.resolve(remoteOk({ workspace: workspace(request.path.split('/').pop() ?? 'workspace'), created: true }))
  onRename: (request: WorkspaceRenameRequest) => Promise<RemoteResult<WorkspaceValue>> = request =>
    Promise.resolve(remoteOk({ workspace: { ...workspace(String(request.workspaceId)), title: request.title } }))
  onUpdateEnvironment: (request: EnvironmentUpdateRequest) => Promise<RemoteResult<EnvironmentValue>> = request =>
    Promise.resolve(remoteOk({
      environment: environment(String(request.environmentId), undefined, { resources: request.resources }),
    }))
  onCheckResources: (request: EnvironmentResourcesCheckRequest) => Promise<RemoteResult<EnvironmentResourcesCheckValue>> = () =>
    Promise.resolve(remoteOk({ unavailable: [] }))

  onDelete: (_request: WorkspaceDeleteRequest) => Promise<RemoteResult<WorkspaceDeleteValue>> = () =>
    Promise.resolve(remoteOk({ deleted: true }))
  onInsertBefore: (
    request: WorkspaceInsertBeforeRequest,
  ) => Promise<RemoteResult<WorkspaceOrderValue>> = request =>
    Promise.resolve(remoteOk({ workspaceIds: [request.workspaceId] }))
  onInsertSessionBefore: (
    request: WorkspaceInsertSessionBeforeRequest,
  ) => Promise<RemoteResult<WorkspaceValue>> = request => Promise.resolve(remoteOk({
    workspace: workspace(String(request.workspaceId), [request.sessionId]),
  }))
  onArchiveSession: (
    request: WorkspaceArchiveSessionRequest,
  ) => Promise<RemoteResult<WorkspaceArchiveValue>> = request =>
    Promise.resolve(remoteOk({ archivedSessionIds: [request.sessionId] }))
  onArchiveAllSessions: (
    request: WorkspaceArchiveAllSessionsRequest,
  ) => Promise<RemoteResult<WorkspaceArchiveAllSessionsValue>> = () =>
    Promise.resolve(remoteOk({ archivedSessionIds: [], newlyArchivedSessionIds: [] }))
  onUnarchiveSession: (
    request: WorkspaceUnarchiveSessionRequest,
  ) => Promise<RemoteResult<WorkspaceArchiveValue>> = request =>
    Promise.resolve(remoteOk({ archivedSessionIds: [request.sessionId] }))
  onPinSession: (
    request: WorkspacePinSessionRequest,
  ) => Promise<RemoteResult<WorkspacePinValue>> = request =>
    Promise.resolve(remoteOk({ pinnedSessionIds: [request.sessionId] }))
  onUnpinSession: (
    _request: WorkspaceUnpinSessionRequest,
  ) => Promise<RemoteResult<WorkspacePinValue>> = () =>
    Promise.resolve(remoteOk({ pinnedSessionIds: [] }))
  onDeleteSession: (
    request: WorkspaceDeleteSessionRequest,
  ) => Promise<RemoteResult<WorkspaceDeleteSessionValue>> = request =>
    Promise.resolve(remoteOk({ deletedSessionIds: [request.sessionId] }))

  create(request: WorkspaceCreateRequest): Promise<RemoteResult<WorkspaceCreateValue>> {
    this.record('create', request)
    return this.onCreate(request)
  }

  rename(request: WorkspaceRenameRequest): Promise<RemoteResult<WorkspaceValue>> {
    this.record('rename', request)
    return this.onRename(request)
  }

  updateEnvironment(request: EnvironmentUpdateRequest): Promise<RemoteResult<EnvironmentValue>> {
    this.record('updateEnvironment', request)
    return this.onUpdateEnvironment(request)
  }

  checkResources(request: EnvironmentResourcesCheckRequest): Promise<RemoteResult<EnvironmentResourcesCheckValue>> {
    this.record('checkResources', request)
    return this.onCheckResources(request)
  }

  delete(request: WorkspaceDeleteRequest): Promise<RemoteResult<WorkspaceDeleteValue>> {
    this.record('delete', request)
    return this.onDelete(request)
  }

  insertBefore(request: WorkspaceInsertBeforeRequest): Promise<RemoteResult<WorkspaceOrderValue>> {
    this.record('insertBefore', request)
    return this.onInsertBefore(request)
  }

  insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<RemoteResult<WorkspaceValue>> {
    this.record('insertSessionBefore', request)
    return this.onInsertSessionBefore(request)
  }

  archiveSession(request: WorkspaceArchiveSessionRequest): Promise<RemoteResult<WorkspaceArchiveValue>> {
    this.record('archiveSession', request)
    return this.onArchiveSession(request)
  }

  archiveAllSessions(
    request: WorkspaceArchiveAllSessionsRequest,
  ): Promise<RemoteResult<WorkspaceArchiveAllSessionsValue>> {
    this.record('archiveAllSessions', request)
    return this.onArchiveAllSessions(request)
  }

  unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<RemoteResult<WorkspaceArchiveValue>> {
    this.record('unarchiveSession', request)
    return this.onUnarchiveSession(request)
  }

  pinSession(request: WorkspacePinSessionRequest): Promise<RemoteResult<WorkspacePinValue>> {
    this.record('pinSession', request)
    return this.onPinSession(request)
  }

  unpinSession(request: WorkspaceUnpinSessionRequest): Promise<RemoteResult<WorkspacePinValue>> {
    this.record('unpinSession', request)
    return this.onUnpinSession(request)
  }

  deleteSession(request: WorkspaceDeleteSessionRequest): Promise<RemoteResult<WorkspaceDeleteSessionValue>> {
    this.record('deleteSession', request)
    return this.onDeleteSession(request)
  }

  follow(_signal?: AbortSignal): RemoteStreamHandle<WorkspaceFollowFrame, never> {
    return streamHandle<WorkspaceFollowFrame>((async function* () {})())
  }

  private record(method: string, request: unknown): void {
    this.calls.push({ method, request })
  }
}

function modelFor(remote = new FakeWorkspaceRemote()): ClientWorkspaceModel {
  return new ClientWorkspaceModel(remote)
}

function baseline(
  model: ClientWorkspaceModel,
  items: readonly WorkspaceView[] = [],
  archivedSessionIds: readonly SessionId[] = [],
  pinnedSessionIds: readonly SessionId[] = [],
  environments: readonly EnvironmentView[] = [],
): void {
  model.replaceBaseline({ items, environments, archivedSessionIds, pinnedSessionIds, capabilities: { sessionDelete: true } })
}

describe('ClientWorkspaceModel', () => {
  it('publishes the prepared Workspace and leaves the list unchanged on refusal', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model)
    const signal = new AbortController().signal
    await expect(model.initializeDefault(signal)).resolves.toMatchObject({ ok: true })
    expect(remote.initializeDefault).toHaveBeenCalledWith(signal)
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['default'])
    const before = model.getSnapshot()
    remote.initializeDefault.mockResolvedValueOnce(remoteOk(undefined))
    await expect(model.initializeDefault())
      .resolves.toEqual({ ok: true, value: undefined })
    expect(model.getSnapshot()).toBe(before)
    remote.initializeDefault.mockResolvedValueOnce(workspaceError(
      new RemoteError('gateway/bad-request', 'choose a folder', {}),
    ))
    await expect(model.initializeDefault()).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot()).toBe(before)
  })

  it('replaces reconnect state and applies ordered increments', () => {
    const model = modelFor()
    expect(model.getSnapshot()).toMatchObject({ phase: 'pending', state: 'loading' })
    baseline(model, [workspace('old'), workspace('kept')])
    model.upsertView(workspace('new'))
    model.replaceOrder([wid('kept'), wid('new'), wid('old')])
    model.replaceArchived([sid('hidden')])
    model.removeView(wid('old'))
    expect(model.getSnapshot()).toMatchObject({ phase: 'ready', state: 'idle', archivedSessionIds: ['hidden'] })
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['kept', 'new'])

    baseline(model, [workspace('fresh')])
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['fresh'])
    expect(model.getSnapshot().archivedSessionIds).toEqual([])
  })

  it('keeps the last baseline during retry and exposes a terminal stream failure', () => {
    const model = modelFor()
    baseline(model, [workspace('visible')])
    model.handleCarrierFailure()
    expect(model.getSnapshot()).toMatchObject({ phase: 'ready', state: 'loading', error: null })
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['visible'])
    model.handleStreamFailure(new RemoteError('gateway/internal', 'wire down', {}))
    expect(model.getSnapshot()).toMatchObject({
      phase: 'ready', state: 'error', error: { code: 'gateway/internal', message: 'wire down' },
    })
    // An unmarked value never crosses the stream boundary: it is a local fault.
    expect(() => { model.handleStreamFailure('plain failure') }).toThrow()
    baseline(model, [workspace('restored')])
    expect(model.getSnapshot()).toMatchObject({ phase: 'ready', state: 'idle', error: null })
  })

  it('creates by path and prepends the returned row', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    remote.onCreate = request => Promise.resolve(remoteOk({
      workspace: workspace('created', [], '2026-02-01T00:00:00.000Z'),
      created: request.path === '/w/created',
    }))
    await expect(model.create({ path: '/w/created' })).resolves.toMatchObject({ ok: true })
    expect(remote.calls).toContainEqual({ method: 'create', request: { path: '/w/created' } })
    expect(model.getSnapshot().items[0]?.workspaceId).toBe('created')
  })

  it('lets newer stream order outrank unary echoes and rolls failures back', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [workspace('one'), workspace('two'), workspace('three')])

    const gate = deferred<RemoteResult<WorkspaceOrderValue>>()
    remote.onInsertBefore = () => gate.promise
    const pending = model.insertBefore(wid('three'), wid('one'))
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['three', 'one', 'two'])
    model.replaceOrder([wid('one'), wid('three'), wid('two')])
    gate.resolve(remoteOk({ workspaceIds: [wid('three'), wid('one'), wid('two')] }))
    await pending
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['one', 'three', 'two'])

    remote.onInsertBefore = () => Promise.resolve(workspaceError(
      new RemoteError('workspace/not-found', 'gone', { workspaceId: wid('three') }),
    ))
    const rejected = model.insertBefore(wid('three'))
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['one', 'two', 'three'])
    await expect(rejected).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['one', 'three', 'two'])
  })

  it('keeps a newer optimistic reorder when an older refused call settles', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [workspace('one'), workspace('two'), workspace('three')])
    const firstGate = deferred<RemoteResult<WorkspaceOrderValue>>()
    const secondGate = deferred<RemoteResult<WorkspaceOrderValue>>()
    let request = 0
    remote.onInsertBefore = () => request++ === 0 ? firstGate.promise : secondGate.promise

    const first = model.insertBefore(wid('three'), wid('one'))
    const second = model.insertBefore(wid('two'), wid('three'))
    firstGate.resolve(workspaceError(
      new RemoteError('workspace/not-found', 'first refused', { workspaceId: wid('three') }),
    ))
    await expect(first).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['two', 'three', 'one'])
    secondGate.resolve(remoteOk({ workspaceIds: [wid('two'), wid('three'), wid('one')] }))
    await expect(second).resolves.toMatchObject({ ok: true })
  })

  it('rolls overlapping rejected reorders back to the last Host order', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [workspace('one'), workspace('two'), workspace('three')])
    const firstGate = deferred<RemoteResult<WorkspaceOrderValue>>()
    const secondGate = deferred<RemoteResult<WorkspaceOrderValue>>()
    let request = 0
    remote.onInsertBefore = () => request++ === 0 ? firstGate.promise : secondGate.promise

    const first = model.insertBefore(wid('three'), wid('one'))
    const second = model.insertBefore(wid('two'), wid('three'))
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['two', 'three', 'one'])
    firstGate.resolve(workspaceError(new RemoteError('workspace/not-found', 'first rejected', { workspaceId: wid('three') })))
    await expect(first).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['two', 'three', 'one'])
    secondGate.resolve(workspaceError(new RemoteError('workspace/not-found', 'second rejected', { workspaceId: wid('two') })))
    await expect(second).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['one', 'two', 'three'])
  })

  it('retains removal tombstones across later baselines', () => {
    const model = modelFor()
    baseline(model, [workspace('gone'), workspace('kept')])
    model.removeView(wid('gone'))
    model.removeView(wid('gone'))
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['kept'])
    baseline(model, [workspace('gone')])
    expect(model.getSnapshot().items).toEqual([])
  })

  it('does not let delayed unary data resurrect a removed Workspace', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [workspace('gone')])
    const gate = deferred<RemoteResult<WorkspaceValue>>()
    remote.onRename = () => gate.promise
    const rename = model.rename(wid('gone'), 'late')
    model.removeView(wid('gone'))
    gate.resolve(remoteOk({ workspace: { ...workspace('gone'), title: 'late' } }))
    await expect(rename).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().items).toEqual([])
  })

  it('applies Workspace mutation echoes and leaves failed results unchanged', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [workspace('one', [sid('first'), sid('second')])], [sid('archived')])

    remote.onRename = () => Promise.resolve(workspaceError(new RemoteError('workspace/not-found', 'gone', { workspaceId: wid('one') })))
    await expect(model.rename(wid('one'), 'ignored')).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().items[0]?.title).toBe('one')

    remote.onDelete = () => Promise.resolve(workspaceError(new RemoteError('workspace/not-found', 'gone', { workspaceId: wid('one') })))
    await expect(model.delete(wid('one'))).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().items).toHaveLength(1)

    remote.onInsertSessionBefore = request => Promise.resolve(remoteOk({
      workspace: workspace('one', [request.sessionId, sid('first')], '2026-02-01T00:00:00.000Z'),
    }))
    await expect(model.insertSessionBefore(wid('one'), sid('second'), sid('first')))
      .resolves.toMatchObject({ ok: true })
    expect(remote.calls).toContainEqual({
      method: 'insertSessionBefore',
      request: { workspaceId: 'one', sessionId: 'second', beforeSessionId: 'first' },
    })

    remote.onInsertSessionBefore = () => Promise.resolve(workspaceError(
      new RemoteError('workspace/move-invalid', 'invalid move', { workspaceId: wid('one'), sessionId: sid('second') }),
    ))
    await expect(model.insertSessionBefore(wid('one'), sid('second')))
      .resolves.toMatchObject({ ok: false })
    expect(remote.calls).toContainEqual({
      method: 'insertSessionBefore',
      request: { workspaceId: 'one', sessionId: 'second' },
    })

    remote.onArchiveSession = () => Promise.resolve(workspaceError(
      new RemoteError('session/not-found', 'missing', { sessionId: sid('missing') }),
    ))
    await expect(model.archiveSession(sid('missing'))).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['archived'])
    remote.onArchiveSession = request => Promise.resolve(remoteOk({ archivedSessionIds: [request.sessionId] }))
    await expect(model.archiveSession(sid('fresh'))).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['fresh'])

    remote.onUnarchiveSession = () => Promise.resolve(workspaceError(
      new RemoteError('session/not-found', 'missing', { sessionId: sid('missing') }),
    ))
    await expect(model.unarchiveSession(sid('missing'))).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['fresh'])
    remote.onUnarchiveSession = () => Promise.resolve(remoteOk({ archivedSessionIds: [] }))
    await expect(model.unarchiveSession(sid('fresh'))).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual([])
    expect(remote.calls).toContainEqual({ method: 'unarchiveSession', request: { sessionId: 'fresh' } })
  })

  it('keeps the latest unarchive reply when overlapping requests settle out of order', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [sid('first'), sid('second')])
    const firstGate = deferred<RemoteResult<WorkspaceArchiveValue>>()
    const secondGate = deferred<RemoteResult<WorkspaceArchiveValue>>()
    let request = 0
    remote.onUnarchiveSession = () => request++ === 0 ? firstGate.promise : secondGate.promise

    const first = model.unarchiveSession(sid('first'))
    const second = model.unarchiveSession(sid('second'))
    secondGate.resolve(remoteOk({ archivedSessionIds: [] }))
    await expect(second).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual([])
    firstGate.resolve(remoteOk({ archivedSessionIds: [sid('second')] }))
    await expect(first).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual([])
  })

  it('keeps a pushed archive set when an unarchive reply lands later', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [sid('first')])
    const gate = deferred<RemoteResult<WorkspaceArchiveValue>>()
    remote.onUnarchiveSession = () => gate.promise

    const pending = model.unarchiveSession(sid('first'))
    model.replaceArchived([sid('first'), sid('second')])
    gate.resolve(remoteOk({ archivedSessionIds: [] }))
    await expect(pending).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['first', 'second'])
  })

  it('keeps the latest archive reply when overlapping requests settle out of order', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    const firstGate = deferred<RemoteResult<WorkspaceArchiveValue>>()
    const secondGate = deferred<RemoteResult<WorkspaceArchiveValue>>()
    let request = 0
    remote.onArchiveSession = () => request++ === 0 ? firstGate.promise : secondGate.promise

    const first = model.archiveSession(sid('first'))
    const second = model.archiveSession(sid('second'))
    secondGate.resolve(remoteOk({ archivedSessionIds: [sid('first'), sid('second')] }))
    await expect(second).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['first', 'second'])
    firstGate.resolve(remoteOk({ archivedSessionIds: [sid('first')] }))
    await expect(first).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['first', 'second'])
  })

  it('keeps a baseline archive set when an unarchive reply lands later', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [sid('first')])
    const gate = deferred<RemoteResult<WorkspaceArchiveValue>>()
    remote.onUnarchiveSession = () => gate.promise

    const pending = model.unarchiveSession(sid('first'))
    baseline(model, [], [sid('second')])
    gate.resolve(remoteOk({ archivedSessionIds: [] }))
    await expect(pending).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['second'])
  })

  it('applies pin mutation echoes and leaves failed results unchanged', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [], [sid('kept')])

    remote.onPinSession = () => Promise.resolve(workspaceError(
      new RemoteError('session/not-found', 'missing', { sessionId: sid('missing') }),
    ))
    await expect(model.pinSession(sid('missing'))).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['kept'])
    remote.onPinSession = request => Promise.resolve(remoteOk({
      pinnedSessionIds: [request.sessionId, sid('kept')],
    }))
    await expect(model.pinSession(sid('fresh'))).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['fresh', 'kept'])
    expect(remote.calls).toContainEqual({ method: 'pinSession', request: { sessionId: 'fresh' } })

    remote.onUnpinSession = () => Promise.resolve(workspaceError(
      new RemoteError('gateway/internal', 'wire down', {}),
    ))
    await expect(model.unpinSession(sid('fresh'))).resolves.toMatchObject({ ok: false })
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['fresh', 'kept'])
    remote.onUnpinSession = () => Promise.resolve(remoteOk({ pinnedSessionIds: [sid('kept')] }))
    await expect(model.unpinSession(sid('fresh'))).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['kept'])
    expect(remote.calls).toContainEqual({ method: 'unpinSession', request: { sessionId: 'fresh' } })

    const before = model.getSnapshot()
    model.replacePinned([sid('kept')])
    expect(model.getSnapshot()).toBe(before)
    model.replacePinned([sid('other')])
    expect(model.getSnapshot()).not.toBe(before)
    expect(model.getSnapshot().pinnedSessionIds).toEqual([sid('other')])
  })

  it('reports Host capabilities from the baseline', () => {
    const model = modelFor()
    expect(model.getSnapshot()).toMatchObject({ deletingSessionIds: [], capabilities: { sessionDelete: false } })
    baseline(model)
    const ready = model.getSnapshot()
    expect(ready).toMatchObject({ deletingSessionIds: [], capabilities: { sessionDelete: true } })
    // An unchanged baseline keeps the same capability object.
    baseline(model)
    expect(model.getSnapshot().capabilities).toBe(ready.capabilities)
  })

  it('hides a Session while its deletion runs and shows it again when the deletion fails', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [], [sid('kept')])
    const gate = deferred<RemoteResult<WorkspaceDeleteSessionValue>>()
    remote.onDeleteSession = () => gate.promise
    const pending = model.deleteSession(sid('doomed'))
    expect(remote.calls).toContainEqual({ method: 'deleteSession', request: { sessionId: 'doomed' } })
    expect(model.getSnapshot().deletingSessionIds).toEqual(['doomed'])
    // A reconnect baseline does not reveal a Session this Client is deleting.
    baseline(model, [], [], [sid('kept')])
    expect(model.getSnapshot().deletingSessionIds).toEqual(['doomed'])
    const failure = new RemoteError('workspace/session-delete-failed', 'removal failed', {
      sessionId: sid('doomed'), remainingSessionIds: [sid('doomed')],
    })
    gate.resolve(workspaceError(failure))
    await expect(pending).resolves.toEqual({ ok: false, error: failure })
    expect(model.getSnapshot().deletingSessionIds).toEqual([])
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['kept'])

    // A carrier rejection also shows the Session again.
    remote.onDeleteSession = () => Promise.reject(new Error('wire down'))
    await expect(model.deleteSession(sid('doomed'))).rejects.toThrow('wire down')
    expect(model.getSnapshot().deletingSessionIds).toEqual([])
  })

  it('keeps a Session hidden while another request for it is pending', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    const gates = [deferred<RemoteResult<WorkspaceDeleteSessionValue>>(), deferred<RemoteResult<WorkspaceDeleteSessionValue>>()]
    let request = 0
    remote.onDeleteSession = () => gates[request++]!.promise
    const first = model.deleteSession(sid('doomed'))
    const second = model.deleteSession(sid('doomed'))
    const busy = new RemoteError('workspace/session-delete-busy', 'held', { sessionId: sid('doomed') })
    gates[0]!.resolve(workspaceError(busy))
    await first
    expect(model.getSnapshot().deletingSessionIds).toEqual(['doomed'])
    gates[1]!.resolve(workspaceError(busy))
    await second
    expect(model.getSnapshot().deletingSessionIds).toEqual([])
  })

  it('keeps every deleted Session hidden after the deletion completes', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    remote.onDeleteSession = () => Promise.resolve(remoteOk({ deletedSessionIds: [sid('doomed'), sid('child')] }))
    await expect(model.deleteSession(sid('doomed'))).resolves.toEqual({
      ok: true, value: { deletedSessionIds: ['doomed', 'child'] },
    })
    const deleted = model.getSnapshot()
    expect(deleted.deletingSessionIds).toEqual(['doomed', 'child'])
    baseline(model)
    expect(model.getSnapshot().deletingSessionIds).toBe(deleted.deletingSessionIds)
    // A Session the Host reports as already gone stays hidden too.
    const gone = new RemoteError('session/not-found', 'gone', { sessionId: sid('gone') })
    remote.onDeleteSession = () => Promise.resolve(workspaceError(gone))
    await expect(model.deleteSession(sid('gone'))).resolves.toEqual({ ok: false, error: gone })
    expect(model.getSnapshot().deletingSessionIds).toEqual(['doomed', 'child', 'gone'])
  })

  it('keeps the latest pin reply when overlapping requests settle out of order', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    const firstGate = deferred<RemoteResult<WorkspacePinValue>>()
    const secondGate = deferred<RemoteResult<WorkspacePinValue>>()
    let request = 0
    remote.onPinSession = () => request++ === 0 ? firstGate.promise : secondGate.promise

    const first = model.pinSession(sid('first'))
    const second = model.pinSession(sid('second'))
    secondGate.resolve(remoteOk({ pinnedSessionIds: [sid('second'), sid('first')] }))
    await expect(second).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['second', 'first'])
    firstGate.resolve(remoteOk({ pinnedSessionIds: [sid('first')] }))
    await expect(first).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['second', 'first'])
  })

  it('keeps a pushed pin set when an unpin reply lands later', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [], [sid('first')])
    const gate = deferred<RemoteResult<WorkspacePinValue>>()
    remote.onUnpinSession = () => gate.promise

    const pending = model.unpinSession(sid('first'))
    model.replacePinned([sid('first'), sid('second')])
    gate.resolve(remoteOk({ pinnedSessionIds: [] }))
    await expect(pending).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['first', 'second'])
  })

  it('mirrors the Host pin drop locally when an archive echo lands', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [], [sid('pinned'), sid('kept')])

    await expect(model.archiveSession(sid('pinned'))).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['pinned'])
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['kept'])
  })

  it('installs a Workspace archive echo, drops the archived pins, and ignores a superseded reply', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [], [sid('a'), sid('kept')])
    remote.onArchiveAllSessions = () => Promise.resolve(remoteOk({
      archivedSessionIds: [sid('a'), sid('b')], newlyArchivedSessionIds: [sid('a'), sid('b')],
    }))
    await expect(model.archiveAllSessions(wid('one'))).resolves.toMatchObject({ ok: true })
    expect(remote.calls).toContainEqual({ method: 'archiveAllSessions', request: { workspaceId: 'one' } })
    expect(model.getSnapshot().archivedSessionIds).toEqual(['a', 'b'])
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['kept'])

    const gate = deferred<RemoteResult<WorkspaceArchiveAllSessionsValue>>()
    remote.onArchiveAllSessions = () => gate.promise
    const pending = model.archiveAllSessions(wid('one'))
    const later = model.archiveSession(sid('c'))
    await later
    gate.resolve(remoteOk({ archivedSessionIds: [sid('stale')], newlyArchivedSessionIds: [sid('kept')] }))
    await pending
    expect(model.getSnapshot().archivedSessionIds).toEqual(['c'])
    expect(model.getSnapshot().pinnedSessionIds).toEqual(['kept'])
  })

  it('keeps the newest row and places Workspaces missing from partial orders last', async () => {
    const model = modelFor()
    baseline(model, [
      workspace('one', [], '2026-02-01T00:00:00.000Z'),
      workspace('two'),
    ])
    model.upsertView(workspace('one', [], '2025-12-01T00:00:00.000Z'))
    expect(model.getSnapshot().items[0]?.updatedAt).toBe('2026-02-01T00:00:00.000Z')
    model.upsertView(workspace('one', [sid('new')], '2026-03-01T00:00:00.000Z'))
    expect(model.getSnapshot().items[0]?.sessionIds).toEqual(['new'])

    model.replaceOrder([wid('one')])
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['one', 'two'])
    model.replaceOrder([wid('two')])
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['two', 'one'])
    model.replaceOrder([wid('one')])
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['one', 'two'])

    await expect(model.insertBefore(wid('one'), wid('one'))).resolves.toMatchObject({ ok: true })
    expect(model.getSnapshot().items.map(item => item.workspaceId)).toEqual(['one', 'two'])
  })

  it('notifies subscribers and cancels a queued notification after an immediate delete echo', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [workspace('gone')])
    await Promise.resolve()
    const listener = vi.fn()
    const unsubscribe = model.subscribe(listener)

    const deletion = model.delete(wid('gone'))
    model.removeView(wid('gone'))
    await expect(deletion).resolves.toMatchObject({ ok: true })
    expect(listener).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(listener).toHaveBeenCalledOnce()

    unsubscribe()
    model.handleCarrierFailure()
    await Promise.resolve()
    expect(listener).toHaveBeenCalledOnce()
  })

  it('removes from a unary delete echo before the operation resolves', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [workspace('gone')])
    await expect(model.delete(wid('gone'))).resolves.toMatchObject({ ok: true })
    expect(remote.calls).toContainEqual({ method: 'delete', request: { workspaceId: 'gone' } })
    expect(model.getSnapshot().items).toEqual([])
    model.removeView(wid('gone'))
    expect(model.getSnapshot().items).toEqual([])
  })

  it('installs the baseline environments and merges later ones, keeping the newer projection of each', () => {
    const model = modelFor()
    expect(model.getEnvironments()).toEqual([])
    baseline(model, [], [], [], [environment('first'), environment('second', '2026-02-01T00:00:00.000Z')])
    const installed = model.getEnvironments()
    expect(installed.map(row => row.environmentId)).toEqual(['first', 'second'])
    // The list keeps its identity while no environment changes.
    model.upsertView(workspace('unrelated'))
    model.upsertEnvironment(environment('second', '2026-01-15T00:00:00.000Z', { resources: [{ kind: 'dir', path: '/e/stale' }] }))
    expect(model.getEnvironments()).toBe(installed)

    model.upsertEnvironment(environment('third'))
    model.upsertEnvironment(environment('first', '2026-03-01T00:00:00.000Z', { resources: [{ kind: 'dir', path: '/e/moved' }, { kind: 'dir', path: '/e/first' }] }))
    expect(model.getEnvironments()).not.toBe(installed)
    expect(model.getEnvironments()).toEqual([
      environment('first', '2026-03-01T00:00:00.000Z', { resources: [{ kind: 'dir', path: '/e/moved' }, { kind: 'dir', path: '/e/first' }] }),
      environment('second', '2026-02-01T00:00:00.000Z'),
      environment('third'),
    ])

    baseline(model, [], [], [], [environment('fresh')])
    expect(model.getEnvironments()).toEqual([environment('fresh')])
  })

  it('removes an environment and never installs it again from a later frame, reply, or baseline', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [], [], [environment('gone'), environment('kept')])

    model.removeEnvironment(eid('gone'))
    expect(model.getEnvironments()).toEqual([environment('kept')])
    const afterRemoval = model.getEnvironments()
    model.removeEnvironment(eid('gone'))
    model.upsertEnvironment(environment('gone', '2026-06-01T00:00:00.000Z'))
    remote.onUpdateEnvironment = () => Promise.resolve(remoteOk({ environment: environment('gone', '2026-06-01T00:00:00.000Z') }))
    await expect(model.updateEnvironment({ environmentId: eid('gone'), resources: dirs('/e/late') })).resolves.toMatchObject({ ok: true })
    expect(model.getEnvironments()).toBe(afterRemoval)
    baseline(model, [], [], [], [environment('gone'), environment('kept')])
    expect(model.getEnvironments()).toEqual([environment('kept')])

    // A removal that arrives before the environment itself still keeps it out.
    model.removeEnvironment(eid('early'))
    model.upsertEnvironment(environment('early'))
    expect(model.getEnvironments()).toEqual([environment('kept')])
  })

  it('records, per checked path, whether the Host reported the directory unavailable', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    const listener = vi.fn()
    const unsubscribe = model.subscribeUnavailableDirectories(listener)
    const none = model.getUnavailableDirectories()
    expect([...none]).toEqual([])

    remote.onCheckResources = () => Promise.resolve(remoteOk({ unavailable: dirs('/e/gone') }))
    await expect(model.checkResources({ resources: dirs('/e/kept', '/e/gone') })).resolves.toMatchObject({ ok: true })
    expect(remote.calls).toContainEqual({ method: 'checkResources', request: { resources: dirs('/e/kept', '/e/gone') } })
    expect([...model.getUnavailableDirectories()]).toEqual(['/e/gone'])
    expect(listener).toHaveBeenCalledTimes(1)
    // The same answer keeps the set's identity and notifies nobody.
    const recorded = model.getUnavailableDirectories()
    await model.checkResources({ resources: dirs('/e/gone') })
    expect(model.getUnavailableDirectories()).toBe(recorded)
    expect(listener).toHaveBeenCalledTimes(1)
    // A check answers only for the paths it named: another path joins, the first stays.
    remote.onCheckResources = () => Promise.resolve(remoteOk({ unavailable: dirs('/e/other') }))
    await model.checkResources({ resources: dirs('/e/other') })
    expect([...model.getUnavailableDirectories()].sort()).toEqual(['/e/gone', '/e/other'])
    // A directory that is back leaves the set at the next check that names it.
    remote.onCheckResources = () => Promise.resolve(remoteOk({ unavailable: [] }))
    await model.checkResources({ resources: dirs('/e/gone') })
    expect([...model.getUnavailableDirectories()]).toEqual(['/e/other'])
    expect(listener).toHaveBeenCalledTimes(3)

    // A check the Host does not answer changes nothing.
    remote.onCheckResources = () => Promise.resolve(workspaceError(new RemoteError('gateway/internal', 'wire down', {})))
    const before = model.getUnavailableDirectories()
    await expect(model.checkResources({ resources: dirs('/e/other') })).resolves.toMatchObject({ ok: false })
    expect(model.getUnavailableDirectories()).toBe(before)

    // An older answer that arrives after a newer one does not overwrite it.
    let answerOld: (result: RemoteResult<EnvironmentResourcesCheckValue>) => void = () => {}
    remote.onCheckResources = () => new Promise((resolve) => { answerOld = resolve })
    const old = model.checkResources({ resources: dirs('/e/late', '/e/only-old') })
    remote.onCheckResources = () => Promise.resolve(remoteOk({ unavailable: [] }))
    await model.checkResources({ resources: dirs('/e/late') })
    answerOld(remoteOk({ unavailable: dirs('/e/late', '/e/only-old') }))
    await old
    expect([...model.getUnavailableDirectories()].sort()).toEqual(['/e/only-old', '/e/other'])

    unsubscribe()
    await model.checkResources({ resources: dirs('/e/only-old') })
    expect([...model.getUnavailableDirectories()]).toEqual(['/e/other'])
    expect(listener).toHaveBeenCalledTimes(4)
  })

  it('applies a resource replacement echo and leaves a refused one unapplied', async () => {
    const remote = new FakeWorkspaceRemote()
    const model = modelFor(remote)
    baseline(model, [], [], [], [environment('kept'), environment('other')])

    remote.onUpdateEnvironment = request => Promise.resolve(remoteOk({
      environment: environment(String(request.environmentId), '2026-02-01T00:00:00.000Z', {
        resources: request.resources,
      }),
    }))
    await expect(model.updateEnvironment({ environmentId: eid('kept'), resources: dirs('/e/docs', '/e/kept') })).resolves.toMatchObject({ ok: true })
    expect(remote.calls).toContainEqual({ method: 'updateEnvironment', request: { environmentId: 'kept', resources: dirs('/e/docs', '/e/kept') } })
    expect(model.getEnvironments()).toEqual([
      environment('kept', '2026-02-01T00:00:00.000Z', { resources: [{ kind: 'dir', path: '/e/docs' }, { kind: 'dir', path: '/e/kept' }] }),
      environment('other'),
    ])

    remote.onUpdateEnvironment = () => Promise.resolve(workspaceError(
      new RemoteError('workspace/environment-resources-invalid', 'not a directory', { resources: dirs('/missing') }),
    ))
    const afterUpdate = model.getEnvironments()
    await expect(model.updateEnvironment({ environmentId: eid('kept'), resources: dirs('/missing') })).resolves.toMatchObject({
      ok: false, error: { code: 'workspace/environment-resources-invalid', details: { resources: dirs('/missing') } },
    })
    expect(model.getEnvironments()).toBe(afterUpdate)
  })

  it('notifies subscribers when an environment is added, changed, or removed, and not for a no-op', async () => {
    const model = modelFor()
    baseline(model, [], [], [], [environment('one')])
    await Promise.resolve()
    const listener = vi.fn()
    model.subscribe(listener)

    model.upsertEnvironment(environment('two'))
    await Promise.resolve()
    expect(listener).toHaveBeenCalledTimes(1)
    model.upsertEnvironment(environment('one', '2026-02-01T00:00:00.000Z', { resources: [{ kind: 'dir', path: '/e/moved' }] }))
    await Promise.resolve()
    expect(listener).toHaveBeenCalledTimes(2)
    model.removeEnvironment(eid('two'))
    await Promise.resolve()
    expect(listener).toHaveBeenCalledTimes(3)

    model.removeEnvironment(eid('two'))
    model.removeEnvironment(eid('never-delivered'))
    model.upsertEnvironment(environment('one', '2026-01-15T00:00:00.000Z'))
    await Promise.resolve()
    expect(listener).toHaveBeenCalledTimes(3)
  })
})
