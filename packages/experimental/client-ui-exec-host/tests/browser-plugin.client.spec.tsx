// @vitest-environment jsdom
/**
 * The browser half: the sidebar header action it holds while the Host lists a host, the mark of the workspace
 * control over the same host list, the Session panel row with its Session state, and the Remote that carries them.
 */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ExecHostFace } from '../src/client/controller.ts'
import { ExecHostController } from '../src/client/controller.ts'
import { inject, mountExecHost } from '../src/client/mount.ts'
import { AddRemoteWorkspace, type AddRemoteWorkspaceFace } from '../src/client/AddRemoteWorkspace.tsx'
import { ExecHostMark, type ExecHostMarkFace } from '../src/client/ExecHostMark.tsx'
import { ExecHostRow } from '../src/client/ExecHostRow.tsx'
import type { ExecHostOptionConnectProgress, ExecHostOptionHost, ExecHostOptionState } from '../src/types.ts'
import { hostStream } from './fixtures/host-stream.client.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-exec-host', descriptors: [] }
const BUILD: ExecHostOptionHost = { handle: 'build', displayName: 'Build host' }
const STATE: ExecHostOptionState = { hosts: [BUILD], selection: null }
const SESSION = 'session-one' as SessionId
const OTHER = 'session-two' as SessionId
/** The sidebar header's action list, which the plugin joins. */
const ACTIONS = 'sidebar.workspaces.header.action'
/** The directory-flow holes of the add-workspace surfaces, which the plugin leaves to the page's own picker. */
const HOLES = [
  'conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow',
] as const

/** The Remote double, accepting the generated `execHostOption` contribution as the Client Remote service would. */
class MountingRemote extends TestRemote {
  readonly mounted = vi.fn()
  readonly unmounted = vi.fn(async () => {})

  override $mount(value?: TypertRemoteContribution): Promise<() => Promise<void>> {
    this.mounted(value)
    return Promise.resolve(this.unmounted)
  }
}

/** The generated namespace face over a scripted host list. */
function namespace(hosts: readonly ExecHostOptionHost[] = [BUILD]) {
  const stream = hostStream(hosts)
  return {
    stream,
    face: {
      watchHosts: stream.watchHosts,
      state: vi.fn(async (_sessionId: SessionId) => ({ ok: true as const, value: STATE })),
      connect: vi.fn(async function* (_handle: string, _signal?: AbortSignal): AsyncGenerator<ExecHostOptionConnectProgress> {}),
      createWorkspace: vi.fn(async (handle: string, cwd: string) => ({ ok: true as const, value: { path: `/store/${handle}${cwd}` } })),
      listDirectories: vi.fn(async (_handle: string, path: string | undefined, _signal?: AbortSignal) => ({
        ok: true as const, value: { path: path ?? '/home/build', root: '/', home: '/home/build', crumbs: [], directories: [], truncated: false },
      })),
    },
  }
}

/** The browser services the plugin needs, with the slots it registers into declared and no plugin mounted yet. */
async function base(remoteFace = namespace()) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry)
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const remote = new MountingRemote(ctx, { execHostOption: remoteFace.face })
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      'conversation.session.panel.environment.row': { kind: 'list', scope: 'session' },
      'conversation.hero.workspace.mark': { kind: 'list', scope: 'session', inline: true },
      'conversation.hero.options': { kind: 'list', scope: 'session' },
      ...Object.fromEntries(HOLES.map(hole => [hole, { kind: 'single', scope: 'root' }])),
      [ACTIONS]: { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  return { ctx, locale, remote, slots, ...remoteFace }
}

async function bench(remoteFace = namespace()) {
  const services = await base(remoteFace)
  const fiber = services.ctx.plugin({ inject: [...inject], apply: (child: Context) => mountExecHost(child, contribution) })
  await fiber.await()
  return { ...services, fiber }
}

/** The plugin's entry in the header's action list. */
function actionEntry(slots: SlotRegistry) {
  return slots.entries(ACTIONS).find(entry => entry.component === AddRemoteWorkspace)
}

/** Narrow one entry's untyped inject result to the action's face. */
function isActionFace(value: Record<string, unknown>): value is Record<string, unknown> & AddRemoteWorkspaceFace {
  return typeof value.connect === 'function' && typeof value.listDirectories === 'function'
    && typeof value.createWorkspace === 'function'
    && typeof value.hooks === 'object' && value.hooks !== null && 'execHosts' in value.hooks
}

/** The face the plugin's header action injects. */
function actionFace(slots: SlotRegistry): AddRemoteWorkspaceFace {
  const injected = actionEntry(slots)?.inject?.(undefined as never)
  if (injected === undefined || !isActionFace(injected)) throw new Error('the plugin injects no action face')
  return injected
}

/** Narrow one entry's untyped inject result to the row's face. */
function isRowFace(value: Record<string, unknown>): value is Record<string, unknown> & ExecHostFace {
  return typeof value.ensure === 'function' && typeof value.hooks === 'object' && value.hooks !== null && 'execHost' in value.hooks
}

/** The face the Session panel row's entry injects for one Session. */
function rowFace(slots: SlotRegistry, sessionId: SessionId): ExecHostFace {
  const [entry] = slots.entries('conversation.session.panel.environment.row')
  const injected = entry?.inject?.(sessionId as never)
  if (injected === undefined || !isRowFace(injected)) throw new Error('the row entry injected no face')
  return injected
}

it('registers the header action only while the Host lists a host', async () => {
  const { slots, stream, fiber } = await bench(namespace([]))
  // Nothing is registered before the Host answers, nor while it lists no host: the header is the one it is without
  // this plugin.
  expect(slots.entries(ACTIONS)).toEqual([])
  await vi.waitFor(() => { expect(stream.opened).toHaveLength(1) })
  expect(slots.entries(ACTIONS)).toEqual([])

  stream.publish([BUILD])
  await vi.waitFor(() => { expect(actionEntry(slots)).toBeDefined() })
  expect(actionEntry(slots)).toMatchObject({ locale: 'execHost', component: AddRemoteWorkspace })
  expect(actionEntry(slots)?.options.id).toBe('exec-host.add')
  expect(slots.entries(ACTIONS)).toHaveLength(1)
  // A second host changes the list, not the registration.
  const first = actionEntry(slots)
  stream.publish([BUILD, { handle: 'ci', displayName: 'CI host' }])
  await vi.waitFor(() => { expect(actionFace(slots).hooks.execHosts.getSnapshot()).toHaveLength(2) })
  expect(actionEntry(slots)).toBe(first)

  stream.publish([])
  await vi.waitFor(() => { expect(slots.entries(ACTIONS)).toEqual([]) })
  stream.publish([BUILD])
  await vi.waitFor(() => { expect(actionEntry(slots)).toBeDefined() })

  await fiber.dispose()
  expect(slots.entries(ACTIONS)).toEqual([])
  expect(stream.opened[0]?.aborted).toBe(true)
})

it('leaves every surface\'s own directory flow alone, and carries the action\'s calls to the Host', async () => {
  const services = await base()
  const { ctx, slots, face: remoteFace } = services
  const Picker = () => null
  ctx.slots.register({ name: HOLES[1] }, Picker)
  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountExecHost(child, contribution) })
  await fiber.await()
  await vi.waitFor(() => { expect(actionEntry(slots)).toBeDefined() })
  // The page's picker is the only entry of its hole, and a hole without one stays empty.
  expect(slots.entries(HOLES[1]).map(entry => entry.component)).toEqual([Picker])
  expect(slots.entries(HOLES[0])).toEqual([])
  expect(slots.entries(HOLES[2])).toEqual([])

  const face = actionFace(slots)
  const signal = new AbortController().signal
  await expect(face.listDirectories('build', '/srv', signal)).resolves.toMatchObject({ ok: true, value: { path: '/srv' } })
  expect(remoteFace.listDirectories).toHaveBeenCalledWith('build', '/srv', signal)
  await expect(face.createWorkspace('build', '/srv/app')).resolves.toEqual({ ok: true, value: { path: '/store/build/srv/app' } })
  expect(remoteFace.createWorkspace).toHaveBeenCalledWith('build', '/srv/app')

  await fiber.dispose()
  expect(slots.entries(HOLES[1]).map(entry => entry.component)).toEqual([Picker])
})

it('passes the progress of a connection on in order and answers how its stream ended', async () => {
  const { slots, face: remoteFace } = await bench()
  await vi.waitFor(() => { expect(actionEntry(slots)).toBeDefined() })
  const { connect } = actionFace(slots)
  const signal = new AbortController().signal
  const reported: ExecHostOptionConnectProgress[] = []
  const onProgress = (progress: ExecHostOptionConnectProgress): void => { reported.push(progress) }

  remoteFace.connect.mockImplementationOnce(async function* () {
    yield { kind: 'stage', stage: 'node' }
    yield { kind: 'log', line: 'warn: slow mirror' }
  })
  await expect(connect('build', signal, onProgress)).resolves.toEqual({ ok: true, value: undefined })
  expect(remoteFace.connect).toHaveBeenCalledWith('build', signal)
  expect(reported).toEqual([{ kind: 'stage', stage: 'node' }, { kind: 'log', line: 'warn: slow mirror' }])

  // A failure the Host coded arrives as it was thrown, after the progress before it.
  const failure = new RemoteError('execHostOption/unavailable', 'no Node', { host: 'build', reason: 'nodeBootstrapFailed' })
  remoteFace.connect.mockImplementationOnce(async function* () {
    yield { kind: 'log', line: 'error: no Node' }
    throw failure
  })
  await expect(connect('build', signal, onProgress)).resolves.toEqual({ ok: false, error: failure })
  expect(reported.at(-1)).toEqual({ kind: 'log', line: 'error: no Node' })

  // A stream that ends any other way, such as a lost carrier, is an internal failure.
  remoteFace.connect.mockImplementationOnce(async function* () { throw new Error('carrier lost') })
  await expect(connect('build', signal, onProgress)).resolves.toMatchObject({
    ok: false, error: { code: 'gateway/internal', message: 'Error: carrier lost' },
  })
})

it('contributes the workspace control\'s mark over the host list and the Session panel row over each Session\'s state, read once, and withdraws them before the Remote', async () => {
  const { locale, remote, slots, fiber, face } = await bench()
  const [row] = slots.entries('conversation.session.panel.environment.row')
  expect(row).toMatchObject({ locale: 'execHost', component: ExecHostRow })
  expect(row?.options).toMatchObject({ id: 'exec-host.execution', order: 10 })
  const [mark] = slots.entries('conversation.hero.workspace.mark')
  expect(mark).toMatchObject({ locale: 'execHost', component: ExecHostMark })
  expect(mark?.options).toMatchObject({ id: 'exec-host.host' })
  // Nothing of the plugin is left beside the workspace and preset controls.
  expect(slots.entries('conversation.hero.options')).toEqual([])
  // The mark reads the hosts the page already follows for the header action, for every Session alike, so it
  // asks the Host nothing.
  const marked = mark?.inject?.(SESSION as never) as ExecHostMarkFace | undefined
  await vi.waitFor(() => { expect(actionEntry(slots)).toBeDefined() })
  expect(marked?.hooks.execHosts).toBe(actionFace(slots).hooks.execHosts)
  expect(marked?.hooks.execHosts.getSnapshot()).toEqual([BUILD])
  // With the list comes the fact that the Host answered, which the mark waits for before it names a host.
  expect(marked?.hooks.execHostsStatus.getSnapshot()).toBe('listed')
  expect(mark?.inject?.(OTHER as never)).toBe(marked)
  expect(face.state).not.toHaveBeenCalled()
  const alone = rowFace(slots, SESSION)
  alone.ensure()
  alone.ensure()
  await vi.waitFor(() => { expect(alone.hooks.execHost.getSnapshot()).toEqual({ status: 'ready', state: STATE }) })
  expect(face.state).toHaveBeenCalledOnce()
  expect(face.state).toHaveBeenCalledWith(SESSION)

  // The same Session keeps one controller, so a second face publishes beside the first.
  const same = rowFace(slots, SESSION)
  expect(same.hooks.execHost).toBe(alone.hooks.execHost)
  const second = rowFace(slots, OTHER)
  expect(second.hooks.execHost).not.toBe(alone.hooks.execHost)
  second.ensure()
  await vi.waitFor(() => { expect(second.hooks.execHost.getSnapshot()).toEqual({ status: 'ready', state: STATE }) })
  expect(face.state).toHaveBeenCalledTimes(2)

  expect(remote.mounted).toHaveBeenCalledWith(contribution)
  expect(locale.bind('execHost')('flowTitle')).toBe('Add a folder on another machine')
  await fiber.dispose()
  expect(slots.entries('conversation.session.panel.environment.row')).toEqual([])
  expect(slots.entries('conversation.hero.workspace.mark')).toEqual([])
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('withdraws the Remote when the row cannot register', async () => {
  const { ctx, remote, stream } = await base()
  const original = ctx.slots.inject.bind(ctx.slots)
  vi.spyOn(ctx.slots, 'inject').mockImplementation((name, ...rest) => {
    if (name === 'conversation.session.panel.environment.row') throw new Error('slot failed')
    return original(name, ...rest)
  })
  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountExecHost(child, contribution) })
  await expect(fiber).rejects.toThrow('slot failed')
  expect(remote.unmounted).toHaveBeenCalledOnce()
  // The host list the failed mount opened is closed with it.
  await vi.waitFor(() => { expect(stream.opened.every(signal => signal.aborted)).toBe(true) })
})

it('reports that the Host cannot describe the Session', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  new TestRemote(ctx, {
    execHostOption: {
      state: async () => ({ ok: false, error: { code: 'execHostOption/unavailable', message: 'no', details: { host: 'build' } } }),
    },
  })
  const face = new ExecHostController(ctx, SESSION).face()
  face.ensure()
  await vi.waitFor(() => { expect(face.hooks.execHost.getSnapshot()).toEqual({ status: 'unavailable' }) })
})

it('publishes nothing a disposed controller reads', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const { face: remoteFace } = namespace()
  new TestRemote(ctx, { execHostOption: remoteFace })
  const controller = new ExecHostController(ctx, OTHER)
  const face = controller.face()
  controller.dispose()
  face.ensure()
  await vi.waitFor(() => { expect(remoteFace.state).toHaveBeenCalledOnce() })
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(face.hooks.execHost.getSnapshot()).toEqual({ status: 'reading' })
})

it('loads the browser entry through its generated Remote contribution', async () => {
  vi.doMock('@deepseek-ai/dsh-client-ui-exec-host/remote', () => ({ default: contribution }))
  onTestFinished(() => { vi.doUnmock('@deepseek-ai/dsh-client-ui-exec-host/remote') })
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const remote = new MountingRemote(ctx, { execHostOption: namespace().face })
  const fiber = ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber.await()
  expect(remote.mounted).toHaveBeenCalledWith(contribution)
  await fiber.dispose()
  expect(remote.unmounted).toHaveBeenCalledOnce()
})
