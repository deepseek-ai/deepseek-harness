/**
 * Workspace Controller client plugin, state stream, and command facade driven
 * through the assembled Gateway client: every `workspace/*` call crosses the
 * roster's own Connection and is answered by endpoint name.
 */

import { describe, expect, onTestFinished, vi } from 'vitest'
import { RemoteStreamCarrierError, type ClientRemote } from '@deepseek-ai/dsh-api-gateway/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { frames, openStream, type RemoteMock, type StreamScript } from '@deepseek-ai/dsh-remote-mock'
import { createClientTest, type TestClient, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import {
  ClientWorkspaceModel,
  createWorkspaceStateStream,
  WorkspaceArchiveError,
  WorkspaceController,
  WorkspaceCreateError,
  type WorkspaceFollowSink,
  WorkspaceSessionDeleteError,
} from '../src/client/index.ts'
import type { EnvironmentId, WorkspaceFollowFrame, WorkspaceId } from '../src/types.ts'
import { FOLLOW, baseline, environment, err, followGenerations, workspace, workspaceWorld } from './remote/workspace.client.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DirectoryResource } from '@deepseek-ai/dsh-workspace/types'

/** Directory resources of the given paths, in order. */
const dirs = (...paths: string[]): DirectoryResource[] => paths.map(path => ({ kind: 'dir', path }))

const SELF = '@deepseek-ai/dsh-api-workspace-controller'
/** The plugin as the web bundle composes it: itself plus the Gateway client, the Connection, and the Typert registry. */
const PLUGIN_ROSTER = webApp.closure([SELF])
/** A stream or model built by hand talks through the Gateway client alone. */
const API_ROSTER = webApp.closure(['@deepseek-ai/dsh-api-gateway'])
const pluginTest = createClientTest({ roster: PLUGIN_ROSTER })
const it = createClientTest({ roster: API_ROSTER })
/** The first client boot pays the cold module transform of the plugin cone. */
const COLD_BOOT_TIMEOUT_MS = 60_000

const wid = (id: string): WorkspaceId => id as WorkspaceId
const sid = (id: string): SessionId => brandString<SessionId>(id)
const eid = (id: string): EnvironmentId => brandString<EnvironmentId>(id)

/** Boot the plugin with `follow` answering its state stream. */
async function pluginClient(mock: RemoteMock, start: () => Promise<TestClient>, follow: StreamScript): Promise<TestClient> {
  mock.stream(FOLLOW, follow)
  return start()
}

/** Boot the Gateway client with the Workspace command answers registered, so `remote:workspace` is provided. */
async function gatewayClient(mock: RemoteMock, start: () => Promise<TestClient>): Promise<{ remote: ClientRemote; client: TestClient }> {
  mock.load(workspaceWorld)
  const client = await start()
  return { remote: client.ctx.remote, client }
}

const carrierLoss = (message: string): StreamScript => (_args, stream) => {
  stream.fail(new RemoteStreamCarrierError(message))
}

function accepts(overrides: Partial<WorkspaceFollowSink> = {}): WorkspaceFollowSink {
  const ignore = (): void => {}
  return {
    replaceBaseline: ignore,
    upsertView: ignore,
    removeView: ignore,
    replaceOrder: ignore,
    replaceArchived: ignore,
    replacePinned: ignore,
    upsertEnvironment: ignore,
    removeEnvironment: ignore,
    ...overrides,
  }
}

function streamStates(mock: RemoteMock): string[] {
  return mock.log.streams(FOLLOW).map(row => row.state)
}

describe('Workspace Controller Client apply', () => {
  pluginTest('provides the Workspace service and stops its follow generation with the plugin fiber', async ({ mock, start }) => {
    const client = await pluginClient(mock, start, openStream([baseline('mounted')]))
    await vi.waitFor(() => {
      expect(client.ctx.workspaces.list.getSnapshot()).toMatchObject({
        phase: 'ready',
        state: 'idle',
        items: [{ workspaceId: 'mounted' }],
      })
    })

    await client.unload(SELF)

    expect(streamStates(client.mock)).toEqual(['cancelled'])
    expect(client.ctx.get('workspaces')).toBeUndefined()
  }, COLD_BOOT_TIMEOUT_MS)

  pluginTest('reopens the follow and re-provides the service across a Loader rebuild', async ({ mock, start }) => {
    const client = await pluginClient(mock, start, openStream([baseline('mounted')]))
    await vi.waitFor(() => {
      expect(client.ctx.workspaces.list.getSnapshot()).toMatchObject({ phase: 'ready', items: [{ workspaceId: 'mounted' }] })
    })
    const before = client.ctx.workspaces

    await client.reload(SELF)

    expect(streamStates(client.mock)).toEqual(['cancelled', 'open'])
    expect(client.ctx.workspaces).not.toBe(before)
    await vi.waitFor(() => {
      expect(client.ctx.workspaces.list.getSnapshot()).toMatchObject({ phase: 'ready', items: [{ workspaceId: 'mounted' }] })
    })
  })

  pluginTest('publishes the saved environments of the follow stream and their later changes', async ({ mock, start }) => {
    const opening = baseline('mounted')
    const client = await pluginClient(mock, start, openStream([
      { type: 'baseline', value: { ...opening.value, environments: [environment('shop')] } },
    ]))
    const environments = client.ctx.workspaces.environments
    const ids = (): string[] => environments.getSnapshot().map(row => row.environmentId)
    await vi.waitFor(() => { expect(environments.getSnapshot()).toEqual([environment('shop')]) })
    const listener = vi.fn()
    const unsubscribe = environments.subscribe(listener)

    mock.streams.push(FOLLOW, { type: 'environment', environment: environment('docs') })
    await vi.waitFor(() => { expect(ids()).toEqual(['shop', 'docs']) })
    await vi.waitFor(() => { expect(listener).toHaveBeenCalledTimes(1) })
    mock.streams.push(FOLLOW, { type: 'environmentRemoved', environmentId: eid('shop') })
    await vi.waitFor(() => { expect(ids()).toEqual(['docs']) })
    await vi.waitFor(() => { expect(listener).toHaveBeenCalledTimes(2) })

    unsubscribe()
    mock.streams.push(FOLLOW, { type: 'environmentRemoved', environmentId: eid('docs') })
    await vi.waitFor(() => { expect(ids()).toEqual([]) })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  pluginTest('publishes exhausted carrier retries as a gateway/internal error state', async ({ mock, start }) => {
    // Neither generation reaches an accepted baseline, so the retry budget runs
    // out and the escaping carrier failure crosses the stream boundary marked.
    const client = await pluginClient(mock, start, followGenerations([
      carrierLoss('generation lost'),
      carrierLoss('generation lost again'),
    ]))
    await vi.waitFor(() => {
      expect(client.ctx.workspaces.list.getSnapshot()).toMatchObject({
        state: 'error',
        error: { code: 'gateway/internal', message: 'generation lost again' },
      })
    })
    expect(streamStates(client.mock)).toEqual(['failed', 'failed'])
  })

  pluginTest('marks carrier loss while retrying and publishes a later protocol failure', async ({ mock, start }) => {
    const carrierFailure = vi.spyOn(ClientWorkspaceModel.prototype, 'handleCarrierFailure')
    const streamFailure = vi.spyOn(ClientWorkspaceModel.prototype, 'handleStreamFailure')
    onTestFinished(() => {
      carrierFailure.mockRestore()
      streamFailure.mockRestore()
    })
    const client = await pluginClient(mock, start, followGenerations([
      (_args, stream) => {
        stream.push(baseline('old'))
        stream.fail(new RemoteStreamCarrierError('generation lost'))
      },
      openStream([baseline('fresh'), baseline('duplicate')]),
    ]))
    await vi.waitFor(() => {
      expect(client.ctx.workspaces.list.getSnapshot()).toMatchObject({
        phase: 'ready',
        state: 'error',
        items: [{ workspaceId: 'fresh' }],
        error: { code: 'gateway/internal', message: 'Workspace state stream emitted more than one opening snapshot' },
      })
    })

    expect(carrierFailure).toHaveBeenCalledOnce()
    expect(streamFailure).toHaveBeenCalledOnce()
  })
})

describe('Workspace state stream', () => {
  it('delivers one baseline followed by increments', async ({ mock, start }) => {
    const { remote } = await gatewayClient(mock, start)
    const opening = baseline('one')
    const view = opening.value.items[0]!
    const increments: WorkspaceFollowFrame[] = [
      { type: 'upsert', workspace: view },
      { type: 'remove', workspaceId: view.workspaceId },
      { type: 'order', workspaceIds: [view.workspaceId] },
      { type: 'archived', archivedSessionIds: [sid('session-one')] },
      { type: 'pinned', pinnedSessionIds: [sid('session-two')] },
      { type: 'environment', environment: environment('shop') },
      { type: 'environmentRemoved', environmentId: eid('shop') },
    ]
    mock.stream(FOLLOW, openStream([opening, ...increments]))
    const replaceBaseline = vi.fn<WorkspaceFollowSink['replaceBaseline']>()
    const upsertView = vi.fn<WorkspaceFollowSink['upsertView']>()
    const removeView = vi.fn<WorkspaceFollowSink['removeView']>()
    const replaceOrder = vi.fn<WorkspaceFollowSink['replaceOrder']>()
    const replaceArchived = vi.fn<WorkspaceFollowSink['replaceArchived']>()
    const replacePinned = vi.fn<WorkspaceFollowSink['replacePinned']>()
    const upsertEnvironment = vi.fn<WorkspaceFollowSink['upsertEnvironment']>()
    const removeEnvironment = vi.fn<WorkspaceFollowSink['removeEnvironment']>()
    const stream = createWorkspaceStateStream(remote, {
      accept: accepts({
        replaceBaseline, upsertView, removeView, replaceOrder, replaceArchived, replacePinned, upsertEnvironment, removeEnvironment,
      }),
      failed: vi.fn(),
    })

    stream.start()
    stream.start()
    await vi.waitFor(() => { expect(removeEnvironment).toHaveBeenCalledOnce() })

    expect(replaceBaseline).toHaveBeenCalledWith(opening.value)
    expect(upsertView).toHaveBeenCalledWith(view)
    expect(removeView).toHaveBeenCalledWith(view.workspaceId)
    expect(replaceOrder).toHaveBeenCalledWith([view.workspaceId])
    expect(replaceArchived).toHaveBeenCalledWith(['session-one'])
    expect(replacePinned).toHaveBeenCalledWith(['session-two'])
    expect(upsertEnvironment).toHaveBeenCalledExactlyOnceWith(environment('shop'))
    expect(removeEnvironment).toHaveBeenCalledExactlyOnceWith('shop')
    await stream.dispose()
    expect(streamStates(mock)).toEqual(['cancelled'])
  })

  it('applies a replace increment in place, so a Workspace hidden and shown again never errors or reconnects', async ({ mock, start }) => {
    const { remote } = await gatewayClient(mock, start)
    mock.stream(FOLLOW, openStream([baseline('one', 'two')]))
    const model = new ClientWorkspaceModel(remote.workspace)
    const carrierFailed = vi.fn(() => { model.handleCarrierFailure() })
    const failed = vi.fn((error: unknown) => { model.handleStreamFailure(error) })
    const stream = createWorkspaceStateStream(remote, { accept: model, carrierFailed, failed })
    const states = new Set<string>()
    model.subscribe(() => { states.add(model.getSnapshot().state) })
    const ids = (): string[] => model.getSnapshot().items.map(item => item.workspaceId).sort()
    const replace = (...workspaceIds: string[]): WorkspaceFollowFrame => ({ type: 'replace', value: baseline(...workspaceIds).value })

    stream.start()
    await vi.waitFor(() => { expect(ids()).toEqual(['one', 'two']) })
    // Access to `two` is revoked, restored through a replace, revoked again, and restored through an upsert.
    mock.streams.push(FOLLOW, replace('one'))
    await vi.waitFor(() => { expect(ids()).toEqual(['one']) })
    mock.streams.push(FOLLOW, replace('one', 'two'))
    await vi.waitFor(() => { expect(ids()).toEqual(['one', 'two']) })
    mock.streams.push(FOLLOW, replace('one'))
    await vi.waitFor(() => { expect(ids()).toEqual(['one']) })
    mock.streams.push(FOLLOW, { type: 'upsert', workspace: workspace('two') })
    await vi.waitFor(() => { expect(ids()).toEqual(['one', 'two']) })

    expect(states).not.toContain('error')
    expect(model.getSnapshot()).toMatchObject({ phase: 'ready', state: 'idle', error: null })
    expect(carrierFailed).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    expect(streamStates(mock)).toEqual(['open'])
    await stream.dispose()
  })

  it('retains the old state across carrier loss and applies the replacement baseline', async ({ mock, start }) => {
    const { remote } = await gatewayClient(mock, start)
    const carrier = new RemoteStreamCarrierError('socket lost')
    mock.stream(FOLLOW, followGenerations([
      (_args, stream) => {
        stream.push(baseline('old'))
        stream.fail(carrier)
      },
      openStream([baseline('fresh')]),
    ]))
    const replaceBaseline = vi.fn<WorkspaceFollowSink['replaceBaseline']>()
    const carrierFailed = vi.fn()
    const failed = vi.fn()
    const stream = createWorkspaceStateStream(remote, {
      accept: accepts({ replaceBaseline }),
      carrierFailed,
      failed,
    })

    stream.start()
    await vi.waitFor(() => { expect(replaceBaseline).toHaveBeenCalledTimes(2) })

    expect(replaceBaseline.mock.calls.map(([value]) => value.items[0]?.title)).toEqual(['old', 'fresh'])
    expect(carrierFailed).toHaveBeenCalledWith(carrier)
    expect(failed).not.toHaveBeenCalled()
    await stream.dispose()
  })

  it('classifies a normal end after the opening baseline as carrier loss', async ({ mock, start }) => {
    const { remote } = await gatewayClient(mock, start)
    mock.stream(FOLLOW, followGenerations([
      frames([baseline('old')]),
      openStream([baseline('fresh')]),
    ]))
    const replaceBaseline = vi.fn<WorkspaceFollowSink['replaceBaseline']>()
    const carrierFailed = vi.fn()
    const stream = createWorkspaceStateStream(remote, {
      accept: accepts({ replaceBaseline }),
      carrierFailed,
      failed: vi.fn(),
    })

    stream.start()
    await vi.waitFor(() => { expect(replaceBaseline).toHaveBeenCalledTimes(2) })
    expect(carrierFailed.mock.calls[0]?.[0]).toMatchObject({
      message: 'Workspace state stream ended without a terminal result',
    })
    await stream.dispose()
  })

  it('suppresses callback failure after disposal begins', async ({ mock, start }) => {
    const { remote } = await gatewayClient(mock, start)
    mock.stream(FOLLOW, frames([baseline()]))
    const failed = vi.fn()
    let closing: Promise<void> | undefined
    const stream = createWorkspaceStateStream(remote, {
      accept: accepts({
        replaceBaseline: () => {
          closing = stream.dispose()
          throw new Error('disposed callback')
        },
      }),
      failed,
    })

    stream.start()
    await vi.waitFor(() => { expect(closing).toBeDefined() })
    await closing
    expect(failed).not.toHaveBeenCalled()
  })

  it.for([
    {
      name: 'an increment before the baseline',
      items: [{ type: 'remove', workspaceId: wid('one') }] as WorkspaceFollowFrame[],
      message: 'update before its opening snapshot',
    },
    {
      name: 'a duplicate baseline',
      items: [baseline(), baseline()] as WorkspaceFollowFrame[],
      message: 'more than one opening snapshot',
    },
    {
      name: 'a normal end before the baseline',
      items: [] as WorkspaceFollowFrame[],
      message: 'ended before its opening snapshot',
    },
  ])('reports $name as a terminal failure', async ({ items, message }, { mock, start }) => {
    const { remote } = await gatewayClient(mock, start)
    mock.stream(FOLLOW, frames(items))
    const failed = vi.fn()
    const stream = createWorkspaceStateStream(remote, { accept: accepts(), failed })

    stream.start()
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledOnce() })
    const failure: unknown = failed.mock.calls[0]?.[0]
    expect(failure).toBeInstanceOf(Error)
    if (!(failure instanceof Error)) throw new Error('expected Workspace stream failure')
    expect(failure.message).toContain(message)
    // A protocol failure is terminal: no retry opens a second generation.
    expect(mock.log.requests(FOLLOW)).toHaveLength(1)
    await stream.dispose()
  })

  it('restarts a live generation without reporting cancellation as failure', async ({ mock, start }) => {
    const { remote } = await gatewayClient(mock, start)
    mock.stream(FOLLOW, followGenerations([
      openStream([baseline('first')]),
      openStream([baseline('second')]),
    ]))
    const replaceBaseline = vi.fn<WorkspaceFollowSink['replaceBaseline']>()
    const failed = vi.fn()
    const stream = createWorkspaceStateStream(remote, {
      accept: accepts({ replaceBaseline }),
      failed,
    })

    stream.start()
    await vi.waitFor(() => { expect(replaceBaseline).toHaveBeenCalledOnce() })
    stream.restart()
    await vi.waitFor(() => { expect(replaceBaseline).toHaveBeenCalledTimes(2) })
    expect(failed).not.toHaveBeenCalled()
    expect(streamStates(mock)).toEqual(['cancelled', 'open'])
    await stream.dispose()
  })
})

describe('WorkspaceController', () => {
  it('returns no Workspace when startup is ineligible without changing the list', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const model = new ClientWorkspaceModel(remote.workspace)
    model.replaceBaseline(baseline().value)
    const controller = new WorkspaceController(client.ctx, model)
    const before = model.getSnapshot()
    mock.remote.workspace.initializeDefault.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(controller.initializeDefault()).resolves.toBeUndefined()
    expect(model.getSnapshot()).toBe(before)
  })

  it('publishes the model source and exposes successful Workspace commands', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const model = new ClientWorkspaceModel(remote.workspace)
    model.replaceBaseline(baseline('one').value)
    const controller = new WorkspaceController(client.ctx, model)

    expect(controller.list).toBe(model)
    expect(client.ctx.workspaces.list).toBe(model)
    await expect(controller.initializeDefault(new AbortController().signal)).resolves.toMatchObject({ workspaceId: 'default' })
    await expect(controller.create({ path: '/work/created' })).resolves.toMatchObject({ workspaceId: 'created' })
    await expect(controller.rename(wid('one'), 'renamed')).resolves.toMatchObject({ title: 'renamed' })
    await expect(controller.insertBefore(wid('one'))).resolves.toBeUndefined()
    await expect(controller.insertSessionBefore(wid('one'), sid('session'))).resolves.toMatchObject({
      sessionIds: ['session'],
    })
    await expect(controller.archiveSession(sid('session'))).resolves.toBeUndefined()
    await expect(controller.unarchiveSession(sid('session'))).resolves.toBeUndefined()
    await expect(controller.archiveAllSessions(wid('one'))).resolves.toEqual([])
    expect(mock.log.requests('workspace/archiveAllSessions')).toEqual([{ workspaceId: 'one' }])
    await expect(controller.pinSession(sid('session'))).resolves.toBeUndefined()
    await expect(controller.unpinSession(sid('session'))).resolves.toBeUndefined()
    await expect(controller.deleteSession(sid('session'))).resolves.toEqual(['session'])
    await expect(controller.delete(wid('one'))).resolves.toBeUndefined()
    // Each command crosses the wire as one positional request object.
    expect(mock.log.requests('workspace/create')).toEqual([{ path: '/work/created' }])
    expect(mock.log.requests('workspace/rename')).toEqual([{ workspaceId: 'one', title: 'renamed' }])
    expect(mock.log.requests('workspace/insertBefore')).toEqual([{ workspaceId: 'one' }])
    expect(mock.log.requests('workspace/insertSessionBefore')).toEqual([{ workspaceId: 'one', sessionId: 'session' }])
    await expect(controller.archiveSession(sid('session'), { stopActivity: true })).resolves.toBeUndefined()
    expect(mock.log.requests('workspace/archiveSession')).toEqual([{ sessionId: 'session' }, { sessionId: 'session', stopActivity: true }])
    expect(mock.log.requests('workspace/unarchiveSession')).toEqual([{ sessionId: 'session' }])
    expect(mock.log.requests('workspace/pinSession')).toEqual([{ sessionId: 'session' }])
    expect(mock.log.requests('workspace/unpinSession')).toEqual([{ sessionId: 'session' }])
    expect(mock.log.requests('workspace/deleteSession')).toEqual([{ sessionId: 'session' }])
    expect(mock.log.requests('workspace/delete')).toEqual([{ workspaceId: 'one' }])
  })

  it('publishes the saved environments and replaces the resources of one through the Host', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const model = new ClientWorkspaceModel(remote.workspace)
    const controller = new WorkspaceController(client.ctx, model)
    expect(client.ctx.workspaces.environments).toBe(controller.environments)
    expect(controller.environments.getSnapshot()).toEqual([])
    model.replaceBaseline({ ...baseline().value, environments: [environment('kept')] })
    expect(controller.environments.getSnapshot()).toBe(model.getEnvironments())
    // The baseline's own notification is delivered before the subscription starts.
    await Promise.resolve()
    const listener = vi.fn()
    const unsubscribe = controller.environments.subscribe(listener)

    mock.remote.workspace.updateEnvironment.mockResolvedValueOnce({
      ok: true,
      value: {
        environment: environment('kept', {
          resources: [{ kind: 'dir', path: '/work/docs' }, { kind: 'dir', path: '/work/kept' }], updatedAt: '2026-02-01T00:00:00.000Z',
        }),
      },
    })
    await expect(controller.updateEnvironment(eid('kept'), dirs('/work/docs', '/work/kept')))
      .resolves.toMatchObject({ environmentId: 'kept', resources: [{ kind: 'dir', path: '/work/docs' }, { kind: 'dir', path: '/work/kept' }] })
    // The identity and the directory list cross the wire as one request object.
    expect(mock.log.requests('workspace/updateEnvironment')).toEqual([{ environmentId: 'kept', resources: dirs('/work/docs', '/work/kept') }])
    expect(controller.environments.getSnapshot()).toMatchObject([
      { environmentId: 'kept', resources: [{ kind: 'dir', path: '/work/docs' }, { kind: 'dir', path: '/work/kept' }] },
    ])
    await Promise.resolve()
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    mock.remote.workspace.updateEnvironment.mockResolvedValueOnce({
      ok: true, value: { environment: environment('kept', { resources: [{ kind: 'dir', path: '/work/kept' }], updatedAt: '2026-03-01T00:00:00.000Z' }) },
    })
    await controller.updateEnvironment(eid('kept'), dirs('/work/kept'))
    await Promise.resolve()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('asks the Host which folders are unavailable and serves the recorded answer as a source', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const controller = new WorkspaceController(client.ctx, new ClientWorkspaceModel(remote.workspace))
    const listener = vi.fn()
    const unsubscribe = controller.unavailableDirectories.subscribe(listener)
    expect([...controller.unavailableDirectories.getSnapshot()]).toEqual([])

    mock.remote.workspace.checkResources.mockResolvedValueOnce({ ok: true, value: { unavailable: dirs('/work/gone') } })
    await expect(controller.checkResources(dirs('/work/kept', '/work/gone'))).resolves.toBe(true)
    expect(mock.log.requests('workspace/checkResources')).toEqual([{ resources: dirs('/work/kept', '/work/gone') }])
    expect([...controller.unavailableDirectories.getSnapshot()]).toEqual(['/work/gone'])
    expect(listener).toHaveBeenCalledTimes(1)
    // A check the Host fails to answer resolves false and keeps what was recorded.
    mock.remote.workspace.checkResources.mockResolvedValueOnce(err(new RemoteError('gateway/internal', 'wire down', {})))
    await expect(controller.checkResources(dirs('/work/gone'))).resolves.toBe(false)
    expect([...controller.unavailableDirectories.getSnapshot()]).toEqual(['/work/gone'])
    unsubscribe()
  })

  it('sends an accepted installation directory with the list, and asks the Host whether one folder is inside it', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const controller = new WorkspaceController(client.ctx, new ClientWorkspaceModel(remote.workspace))
    const resources = dirs('/work/kept', '/installed/data')
    mock.remote.workspace.updateEnvironment.mockResolvedValue({ ok: true, value: { environment: environment('kept', { resources }) } })
    await controller.updateEnvironment(eid('kept'), resources, { acceptInstallationDirectory: true })
    await controller.updateEnvironment(eid('kept'), resources, {})
    expect(mock.log.requests('workspace/updateEnvironment')).toEqual([
      { environmentId: 'kept', resources, acceptInstallationDirectory: true },
      { environmentId: 'kept', resources },
    ])

    mock.remote.workspace.checkResources.mockResolvedValueOnce({
      ok: true, value: { unavailable: dirs('/installed/data'), insideInstallationDirectory: dirs('/installed/data') },
    })
    await expect(controller.insideInstallationDirectory('/installed/data')).resolves.toBe(true)
    expect(mock.log.requests('workspace/checkResources')).toEqual([{ resources: dirs('/installed/data') }])
    // The same check records the folder's availability.
    expect([...controller.unavailableDirectories.getSnapshot()]).toEqual(['/installed/data'])
    // Outside it, on a Host without an installation directory, and without an answer, the folder is not inside.
    mock.remote.workspace.checkResources.mockResolvedValueOnce({ ok: true, value: { unavailable: [], insideInstallationDirectory: [] } })
    await expect(controller.insideInstallationDirectory('/work/kept')).resolves.toBe(false)
    mock.remote.workspace.checkResources.mockResolvedValueOnce({ ok: true, value: { unavailable: [] } })
    await expect(controller.insideInstallationDirectory('/installed/data')).resolves.toBe(false)
    mock.remote.workspace.checkResources.mockResolvedValueOnce(err(new RemoteError('gateway/internal', 'wire down', {})))
    await expect(controller.insideInstallationDirectory('/installed/data')).resolves.toBe(false)
  })

  it('maps a refused resource replacement to the command facade error', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const model = new ClientWorkspaceModel(remote.workspace)
    model.replaceBaseline({ ...baseline('one').value, environments: [environment('kept')] })
    const controller = new WorkspaceController(client.ctx, model)
    const environments = model.getEnvironments()

    mock.remote.workspace.updateEnvironment.mockResolvedValueOnce(err(
      new RemoteError('workspace/environment-not-found', 'no environment', { environmentId: eid('missing') }),
    ))
    await expect(controller.updateEnvironment(eid('missing'), dirs('/work/kept')))
      .rejects.toThrow('workspace environment update failed: workspace/environment-not-found: no environment')
    mock.remote.workspace.updateEnvironment.mockResolvedValueOnce(err(
      new RemoteError('workspace/environment-resources-invalid', 'not a directory', { resources: dirs('/missing') }),
    ))
    await expect(controller.updateEnvironment(eid('kept'), dirs('/missing'))).rejects.toMatchObject({
      name: 'WorkspaceCommandError',
      code: 'WORKSPACE_COMMAND_REFUSED',
      message: 'workspace environment update failed: workspace/environment-resources-invalid: not a directory',
      rpcError: { code: 'workspace/environment-resources-invalid', details: { resources: dirs('/missing') } },
    })

    expect(model.getEnvironments()).toBe(environments)
  })

  it('maps generated business failures to the command facade errors', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const controller = new WorkspaceController(client.ctx, new ClientWorkspaceModel(remote.workspace))
    const missingWorkspace = new RemoteError('workspace/not-found', 'gone', { workspaceId: wid('missing') })
    const missingSession = new RemoteError('session/not-found', 'missing session', { sessionId: sid('session') })

    mock.remote.workspace.initializeDefault.mockResolvedValueOnce(err(new RemoteError('gateway/internal', 'directory denied', {})))
    await expect(controller.initializeDefault()).rejects.toBeInstanceOf(WorkspaceCreateError)

    mock.remote.workspace.create.mockResolvedValueOnce(err(new RemoteError('workspace/invalid-path', 'missing path', { path: '/missing' })))
    const create = controller.create({ path: '/missing' })
    await expect(create).rejects.toBeInstanceOf(WorkspaceCreateError)
    await expect(create).rejects.toThrow('workspace create failed: workspace/invalid-path: missing path')

    mock.remote.workspace.rename.mockResolvedValueOnce(err(missingWorkspace))
    await expect(controller.rename(wid('missing'), 'name')).rejects.toThrow('workspace rename failed: workspace/not-found: gone')
    mock.remote.workspace.delete.mockResolvedValueOnce(err(missingWorkspace))
    await expect(controller.delete(wid('missing'))).rejects.toThrow('workspace delete failed: workspace/not-found: gone')
    mock.remote.workspace.insertBefore.mockResolvedValueOnce(err(missingWorkspace))
    await expect(controller.insertBefore(wid('missing'))).rejects.toThrow('workspace reorder failed: workspace/not-found: gone')
    mock.remote.workspace.archiveSession.mockResolvedValueOnce(err(missingSession))
    const archiveMissing = controller.archiveSession(sid('session'))
    await expect(archiveMissing).rejects.toBeInstanceOf(WorkspaceArchiveError)
    await expect(archiveMissing).rejects.toThrow('workspace session archive failed: session/not-found: missing session')
    // The active-session refusal keeps its structured details so a surface
    // can name what still runs.
    const active = new RemoteError('workspace/session-active', 'session is active', {
      sessionId: sid('session'), activity: [{ kind: 'probe' }, { kind: 'probe-items', items: [{ id: 'item-1' }] }],
    })
    mock.remote.workspace.archiveSession.mockResolvedValueOnce(err(active))
    await expect(controller.archiveSession(sid('session'))).rejects.toMatchObject({
      name: 'WorkspaceArchiveError',
      rpcError: { code: 'workspace/session-active', details: { activity: [{ kind: 'probe' }, { kind: 'probe-items', items: [{ id: 'item-1' }] }] } },
    })
    const sessionsActive = new RemoteError('workspace/sessions-active', 'sessions are active', {
      workspaceId: wid('one'), sessions: [{ sessionId: sid('session'), activity: [{ kind: 'probe' }] }],
    })
    mock.remote.workspace.archiveAllSessions.mockResolvedValueOnce(err(sessionsActive))
    await expect(controller.archiveAllSessions(wid('one'))).rejects.toMatchObject({
      name: 'WorkspaceArchiveError',
      rpcError: { code: 'workspace/sessions-active', details: { sessions: [{ sessionId: 'session' }] } },
    })
    mock.remote.workspace.unarchiveSession.mockResolvedValueOnce(err(missingSession))
    await expect(controller.unarchiveSession(sid('session')))
      .rejects.toThrow('workspace session unarchive failed: session/not-found: missing session')
    mock.remote.workspace.pinSession.mockResolvedValueOnce(err(missingSession))
    await expect(controller.pinSession(sid('session')))
      .rejects.toThrow('workspace session pin failed: session/not-found: missing session')
    mock.remote.workspace.unpinSession.mockResolvedValueOnce(err(missingSession))
    await expect(controller.unpinSession(sid('session')))
      .rejects.toThrow('workspace session unpin failed: session/not-found: missing session')
    const unsupported = new RemoteError('session/delete-unsupported', 'closed backend', { sessionId: sid('session') })
    mock.remote.workspace.deleteSession.mockResolvedValueOnce(err(unsupported))
    const deleteUnsupported = controller.deleteSession(sid('session'))
    await expect(deleteUnsupported).rejects.toBeInstanceOf(WorkspaceSessionDeleteError)
    await expect(deleteUnsupported).rejects.toMatchObject({
      name: 'WorkspaceSessionDeleteError',
      message: 'workspace session delete failed: session/delete-unsupported: closed backend',
      rpcError: { code: 'session/delete-unsupported', details: { sessionId: 'session' } },
    })
    mock.remote.workspace.insertSessionBefore.mockResolvedValueOnce(err(new RemoteError(
      'workspace/move-invalid', 'invalid move', { workspaceId: wid('missing'), sessionId: sid('session') },
    )))
    await expect(controller.insertSessionBefore(wid('missing'), sid('session')))
      .rejects.toThrow('workspace move failed: workspace/move-invalid: invalid move')
  })

  it('receives a carrier throw as the client\'s gateway/internal fold, never as a rejection', async ({ mock, start }) => {
    const { remote, client } = await gatewayClient(mock, start)
    const controller = new WorkspaceController(client.ctx, new ClientWorkspaceModel(remote.workspace))

    mock.remote.workspace.create.mockImplementation(() => Promise.reject(new Error('create wire down')))
    const create = controller.create({ path: '/work/created' })
    await expect(create).rejects.toBeInstanceOf(WorkspaceCreateError)
    await expect(create).rejects.toThrow(
      'workspace create failed: gateway/internal: client api: workspace/create failed: create wire down',
    )
    expect(mock.log.calls('workspace/create').map(call => call.state)).toEqual(['failed'])
  })
})

// The wire relays whatever families the Host's providers report; this suite merges its own.
declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    probe: true
    'probe-items': true
  }
}
