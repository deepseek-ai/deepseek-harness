// @vitest-environment jsdom
/** The browser half: the New Session option's slot entry, its Session state, and the Remote that carries it. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { EnvironmentFace, EnvironmentSnapshot } from '../src/client/controller.ts'
import { EnvironmentController } from '../src/client/controller.ts'
import { inject, mountEnvironment } from '../src/client/mount.ts'
import { EnvironmentOption } from '../src/client/EnvironmentOption.tsx'
import { EnvironmentRow } from '../src/client/EnvironmentRow.tsx'
import type { EnvironmentState } from '../src/types.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-environment', descriptors: [] }
const STATE: EnvironmentState = {
  hosts: [{ handle: 'build', displayName: 'Build host' }], selection: null, startDirectory: '/srv/app',
}
const SESSION = 'session-one' as SessionId
const OTHER = 'session-two' as SessionId

/** Narrow one entry's untyped inject result to the option's face. */
function isOptionFace(value: Record<string, unknown>): value is Record<string, unknown> & EnvironmentFace {
  return typeof value.ensure === 'function' && typeof value.listDirectories === 'function'
    && typeof value.select === 'function' && typeof value.clear === 'function'
    && typeof value.hooks === 'object' && value.hooks !== null && 'environment' in value.hooks
}

/**
 * Read the face the option's slot entry injects for one Session.
 * @param slots - registry holding the option's entry.
 * @param sessionId - Session the row shows.
 * @returns the entry's face, narrowed from its untyped inject result.
 */
function faceOf(slots: SlotRegistry, sessionId: SessionId): EnvironmentFace {
  const [entry] = slots.entries('conversation.hero.options')
  const injected = entry?.inject?.(sessionId as never)
  if (injected === undefined || !isOptionFace(injected)) throw new Error('the option entry injected no face')
  return injected
}

/** The Remote double, accepting the generated `environmentOption` contribution as the Client Remote service would. */
class MountingRemote extends TestRemote {
  readonly mounted = vi.fn()
  readonly unmounted = vi.fn(async () => {})

  override $mount(value?: TypertRemoteContribution): Promise<() => Promise<void>> {
    this.mounted(value)
    return Promise.resolve(this.unmounted)
  }
}

/** The generated namespace face, scripted to commit what it is asked for. */
function namespace() {
  return {
    state: vi.fn(async (_sessionId: SessionId) => ({ ok: true as const, value: STATE })),
    setSelection: vi.fn(async (_sessionId: SessionId, handle: string, cwd: string) => (
      { ok: true as const, value: { host: handle, cwd } }
    )),
    clearSelection: vi.fn(async (_sessionId: SessionId) => ({ ok: true as const, value: undefined })),
    listDirectories: vi.fn(async (_handle: string, path: string) => ({
      ok: true as const, value: { path, parent: null, directories: [] },
    })),
  }
}

/** The browser services the plugin needs, with the option's slot declared and no plugin mounted yet. */
async function base(face = namespace()) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry)
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const remote = new MountingRemote(ctx, { environmentOption: face })
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      'conversation.hero.options': { kind: 'list', scope: 'session' },
      'conversation.session.panel.environment.row': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
  return { ctx, locale, remote, slots, face }
}

async function bench(face = namespace()) {
  const services = await base(face)
  const fiber = services.ctx.plugin({ inject: [...inject], apply: (child: Context) => mountEnvironment(child, contribution) })
  await fiber.await()
  return { ...services, fiber }
}

it('contributes the option, reads each Session\'s state once, and withdraws the option before the Remote', async () => {
  const { locale, remote, slots, fiber, face } = await bench()
  const [entry] = slots.entries('conversation.hero.options')
  expect(entry).toMatchObject({ locale: 'environment', component: EnvironmentOption })
  expect(entry?.options.id).toBe('remote-environment')
  const alone = faceOf(slots, SESSION)
  alone.ensure()
  alone.ensure()
  await vi.waitFor(() => { expect(alone.hooks.environment.getSnapshot()).toEqual({ status: 'ready', state: STATE }) })
  expect(face.state).toHaveBeenCalledOnce()
  expect(face.state).toHaveBeenCalledWith(SESSION)

  // The same Session keeps one controller, so a second face publishes beside the first.
  const same = faceOf(slots, SESSION)
  expect(same.hooks.environment).toBe(alone.hooks.environment)
  const second = faceOf(slots, OTHER)
  expect(second.hooks.environment).not.toBe(alone.hooks.environment)
  second.ensure()
  await vi.waitFor(() => { expect(second.hooks.environment.getSnapshot()).toEqual({ status: 'ready', state: STATE }) })
  expect(face.state).toHaveBeenCalledTimes(2)

  // The panel row shares the Session's controller with the option, so it reads the same state and never a second time.
  const [row] = slots.entries('conversation.session.panel.environment.row')
  expect(row).toMatchObject({ locale: 'environment', component: EnvironmentRow })
  expect(row?.options).toMatchObject({ id: 'environment.execution', order: 10 })
  const rowFace = row?.inject?.(SESSION as never) as Pick<EnvironmentFace, 'hooks' | 'ensure'> | undefined
  expect(rowFace?.hooks.environment).toBe(alone.hooks.environment)
  rowFace?.ensure()
  expect(face.state).toHaveBeenCalledTimes(2)

  expect(remote.mounted).toHaveBeenCalledWith(contribution)
  expect(locale.bind('environment')('localFailed')).toBe('Couldn’t return to the local machine. Try again.')
  await fiber.dispose()
  expect(slots.entries('conversation.hero.options')).toEqual([])
  expect(slots.entries('conversation.session.panel.environment.row')).toEqual([])
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('withdraws the Remote when the option cannot register', async () => {
  const { ctx, remote } = await base()
  const original = ctx.slots.inject.bind(ctx.slots)
  vi.spyOn(ctx.slots, 'inject').mockImplementation((name, ...rest) => {
    if (name === 'conversation.hero.options') throw new Error('slot failed')
    return original(name, ...rest)
  })
  const fiber = ctx.plugin({ inject: [...inject], apply: (child: Context) => mountEnvironment(child, contribution) })
  await expect(fiber).rejects.toThrow('slot failed')
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('reports that the Host cannot describe the Session', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  new TestRemote(ctx, {
    environmentOption: {
      state: async () => ({ ok: false, error: { code: 'environmentOption/unavailable', message: 'no', details: { host: null } } }),
    },
  })
  const face = new EnvironmentController(ctx, SESSION).face()
  face.ensure()
  await vi.waitFor(() => { expect(face.hooks.environment.getSnapshot()).toEqual({ status: 'unavailable' }) })
})

it('reads the state through the Client Remote service', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const face = namespace()
  const remote = new TestRemote(ctx, { environmentOption: face })
  expect(remote).toBeDefined()
  const controller = new EnvironmentController(ctx, SESSION)
  const snapshot = controller.face()
  snapshot.ensure()
  await vi.waitFor(() => { expect(snapshot.hooks.environment.getSnapshot()).toEqual({ status: 'ready', state: STATE }) })
  await expect(snapshot.select('build', '/srv/app')).resolves.toEqual({ ok: true, value: { host: 'build', cwd: '/srv/app' } })
  expect(snapshot.hooks.environment.getSnapshot()).toEqual({
    status: 'ready', state: { ...STATE, selection: { host: 'build', cwd: '/srv/app' } },
  })
  await expect(snapshot.clear()).resolves.toEqual({ ok: true, value: undefined })
  expect(snapshot.hooks.environment.getSnapshot()).toEqual({ status: 'ready', state: STATE })
  await expect(snapshot.listDirectories('build', '/srv/app', new AbortController().signal)).resolves.toMatchObject({
    ok: true, value: { path: '/srv/app' },
  })
})

it('publishes nothing a refused selection, a refused return, or a disposed controller reports', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  new TestRemote(ctx, {
    environmentOption: {
      state: async (): Promise<{ ok: true; value: EnvironmentState }> => ({ ok: true, value: STATE }),
      setSelection: async () => ({
        ok: false, error: { code: 'environmentOption/refused', message: 'no', details: { host: 'build', reason: 'sessionLocked' } },
      }),
      clearSelection: async () => ({
        ok: false, error: { code: 'environmentOption/refused', message: 'no', details: { host: null, reason: 'sessionLocked' } },
      }),
      listDirectories: async () => ({
        ok: false, error: { code: 'environmentOption/unavailable', message: 'no', details: { host: 'build' } },
      }),
    },
  })
  const controller = new EnvironmentController(ctx, SESSION)
  const face = controller.face()
  // A selection committed before the first read settles publishes nothing beside it.
  await expect(face.select('build', '/srv/app')).resolves.toMatchObject({ ok: false })
  face.ensure()
  await vi.waitFor(() => { expect(face.hooks.environment.getSnapshot()).toEqual({ status: 'ready', state: STATE }) })
  await expect(face.select('build', '/srv/app')).resolves.toMatchObject({ ok: false })
  await expect(face.clear()).resolves.toMatchObject({ ok: false })
  expect(face.hooks.environment.getSnapshot()).toEqual({ status: 'ready', state: STATE })

  // A settlement that arrives after the plugin withdrew is dropped.
  const late = namespace()
  const delayed = new Context()
  onTestFinished(async () => { await delayed.fiber.dispose() })
  new TestRemote(delayed, { environmentOption: late })
  const closing = new EnvironmentController(delayed, OTHER)
  const closed = closing.face()
  closing.dispose()
  closed.ensure()
  await vi.waitFor(() => { expect(closed.hooks.environment.getSnapshot()).toEqual({ status: 'reading' }) })
})

it('loads the browser entry through its generated Remote contribution', async () => {
  vi.doMock('@deepseek-ai/dsh-client-ui-environment/remote', () => ({ default: contribution }))
  onTestFinished(() => { vi.doUnmock('@deepseek-ai/dsh-client-ui-environment/remote') })
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const remote = new MountingRemote(ctx, { environmentOption: namespace() })
  const fiber = ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber.await()
  expect(remote.mounted).toHaveBeenCalledWith(contribution)
  await fiber.dispose()
  expect(remote.unmounted).toHaveBeenCalledOnce()
})

it('publishes a committed selection only beside a ready read', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  let release: (value: { ok: true; value: EnvironmentState }) => void = () => {}
  new TestRemote(ctx, {
    environmentOption: {
      state: async () => await new Promise<{ ok: true; value: EnvironmentState }>((resolve) => { release = resolve }),
      setSelection: async (_sessionId: SessionId, handle: string, cwd: string) => ({ ok: true, value: { host: handle, cwd } }),
      clearSelection: async () => ({ ok: true, value: undefined }),
      listDirectories: async () => ({
        ok: false, error: { code: 'environmentOption/unavailable', message: 'no', details: { host: 'build' } },
      }),
    },
  })
  const controller = new EnvironmentController(ctx, SESSION)
  const face = controller.face()
  face.ensure()
  const committed = await face.select('build', '/srv/app')
  expect(committed).toEqual({ ok: true, value: { host: 'build', cwd: '/srv/app' } })
  release({ ok: true, value: STATE })
  await vi.waitFor(() => { expect(face.hooks.environment.getSnapshot()).toEqual({ status: 'ready', state: STATE }) })
  await face.clear()
  expect((face.hooks.environment.getSnapshot() as Extract<EnvironmentSnapshot, { status: 'ready' }>).state.selection).toBeNull()
})
