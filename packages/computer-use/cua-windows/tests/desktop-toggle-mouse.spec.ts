/** Opt-in Windows foreground and input checks through the native helper. */
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { NativeClient } from '@deepseek-ai/dsh-cua/native-client'
import { AppsResult } from '@deepseek-ai/dsh-cua/protocol'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { Config } from '../src/index.ts'
import { WindowsNativeRuntime } from '../src/native-runtime.ts'

const helperPath = process.env.DSH_CUA_DESKTOP_TEST_HELPER
const fixturePath = process.env.DSH_CUA_DESKTOP_TEST_FIXTURE
const Counts = z.object({ left: z.number().int(), right: z.number().int(), middle: z.number().int() })
const FixtureState = z.object({
  window: z.string(), foreground: z.string(),
  minimized: z.boolean(), visible: z.boolean(),
  text: z.string(),
  cursor: z.object({ x: z.number().int(), y: z.number().int() }),
  inputEvents: z.array(z.string()),
  under: z.string(), buttons: z.string(), clicks: z.number().int(), downs: Counts, ups: Counts,
})
const Initial = z.object({ pid: z.number().int(), state: FixtureState })
const Cover = z.object({ form: FixtureState, sibling: FixtureState })
const App = z.object({ appHandle: z.string(), running: z.boolean() })
const Windows = z.array(z.object({ windowId: z.string(), title: z.string(), pid: z.never().optional() }))
const ToggleResult = z.object({ dispatched: z.boolean() })

interface Fixture {
  readonly child: ChildProcessWithoutNullStreams
  readonly exit: Promise<Error | undefined>
  read<T>(schema: z.ZodType<T>): Promise<T>
  command<T>(text: string, schema: z.ZodType<T>): Promise<T>
}

function fixtureProcess(path: string): Fixture {
  const child = spawn(path, [], { windowsHide: true })
  child.stderr.pipe(process.stderr)
  const reader = createInterface({ input: child.stdout })
  const iterator = reader[Symbol.asyncIterator]()
  const exit = new Promise<Error | undefined>((resolve) => {
    child.once('error', (error) => { reader.close(); resolve(error) })
    child.once('exit', (code, signal) => {
      reader.close()
      resolve(code === 0 ? undefined : new Error(`Fixture exited with code ${code}, signal ${signal}`))
    })
  })
  const read = async <T>(schema: z.ZodType<T>): Promise<T> => {
    const next = await iterator.next()
    if (next.done) throw new Error('The fixture exited before replying')
    return schema.parse(JSON.parse(next.value))
  }
  return { child, exit, read, command: async (text, schema) => { child.stdin.write(text + '\n'); return read(schema) } }
}

async function releaseAndClose(fixture: Fixture): Promise<void> {
  let forced = false
  const timer = setTimeout(() => { forced = true; fixture.child.kill() }, 5000)
  try {
    if (fixture.child.exitCode === null && fixture.child.signalCode === null && fixture.child.pid !== undefined) {
      // The fixture processes release before close even if an earlier inspection is still awaiting its reply.
      fixture.child.stdin.end('release-input\nclose\n')
    }
    const error = await fixture.exit
    if (forced) throw new Error('Fixture shutdown timed out; mouse-button release could not be confirmed', { cause: error })
    if (error) throw error
  } finally { clearTimeout(timer) }
}

it.skipIf(process.platform !== 'win32' || !helperPath || !fixturePath)(
  'reports only confirmed foreground windows and continues after the activation wait expires', async ({ onTestFinished, signal }) => {
    const fixture = fixtureProcess(fixturePath!)
    onTestFinished(() => releaseAndClose(fixture))
    const { state: { window: windowId } } = await fixture.read(Initial)
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LocalSubprocessRuntime)
    const config = { ...Config({}), helperPath: helperPath!, cwd: process.cwd() }
    const runtime = new WindowsNativeRuntime(ctx, config.pollIntervalMs, 'pipe')
    onTestFinished(() => runtime.dispose())
    const client = new NativeClient(ctx, config, () => runtime.connect(config))
    onTestFinished(() => client.dispose())
    const { appHandle } = App.parse(await client.request('getApp', { selector: fixturePath! }, signal))
    const target = { appHandle, windowId }
    const activate = () => client.request('activate', target, signal)
    const inspect = () => fixture.command('inspect', FixtureState)
    const shown = { minimized: false, visible: true }
    await client.request('listWindows', { appHandle }, signal)
    expect(await fixture.command('hide', FixtureState)).toMatchObject({ visible: false })
    expect(await client.request('activate', { appHandle }, signal)).toMatchObject({ dispatched: true })
    await expect.poll(inspect).toMatchObject(shown)
    await expect.poll(async () => (await fixture.command('focus', FixtureState)).foreground).toBe(windowId)
    expect(await activate()).toMatchObject({ windowId, foregroundChanged: false })

    const sibling = await fixture.command('sibling', FixtureState)
    expect(sibling.foreground).toBe(sibling.window)
    expect(await activate()).toMatchObject({ dispatched: true })
    expect(await fixture.command('minimize', FixtureState)).toMatchObject({ minimized: true })
    expect(await activate()).toMatchObject({ dispatched: true })
    await expect.poll(inspect).toMatchObject(shown)

    await fixture.command('disable', FixtureState)
    await expect(activate()).rejects.toMatchObject({ code: 'FOREGROUND_DENIED' })
    await fixture.command('enable', FixtureState)
    expect(await fixture.command('offscreen', z.object({ offscreen: z.boolean() }))).toEqual({ offscreen: true })
    const unconfirmed = await activate()
    expect(unconfirmed).toMatchObject({ dispatched: true })
    expect(unconfirmed).not.toHaveProperty('windowId')
    await expect(client.request('getCapabilities', {}, signal)).resolves.toMatchObject({ sessionLocked: false })
  }, 60_000)

it.skipIf(process.platform !== 'win32' || !helperPath || !fixturePath)(
  'holds Windows keys and buttons through the helper and releases owned input in dispatch order',
  async ({ onTestFinished, signal }) => {
    const fixture = fixtureProcess(fixturePath!)
    const ctx = new Context()
    const cleanups: Array<() => Promise<unknown>> = []
    onTestFinished(async () => {
      const errors: unknown[] = []
      for (const cleanup of [
        ...cleanups.toReversed(), () => releaseAndClose(fixture), () => ctx.fiber.dispose(),
      ]) {
        try { await cleanup() } catch (error) { errors.push(error) }
      }
      if (errors.length > 0) throw new AggregateError(errors, 'Desktop mouse test cleanup failed')
    })
    const inspect = () => fixture.command('inspect', FixtureState)
    const observed = async (expected: object) => {
      let state = await inspect()
      await expect.poll(async () => { state = await inspect(); return state }, { timeout: 5000, interval: 25 }).toMatchObject(expected)
      return state
    }
    const initial = await fixture.read(Initial)
    const focused = await fixture.command('focus', FixtureState)
    expect(focused.window).toBe(initial.state.window)
    expect(focused.foreground, 'Windows denied foreground to the private fixture').toBe(focused.window)
    expect(focused.buttons).toBe('None')

    await ctx.plugin(LocalSubprocessRuntime)
    const nativeRuntime = new WindowsNativeRuntime(ctx, 25, 'pipe')
    cleanups.push(() => nativeRuntime.dispose())
    const native = new NativeClient(ctx, { ...Config({}), helperPath: helperPath!, cwd: process.cwd() },
      (_owner, config) => nativeRuntime.connect({ ...config, inputGap: Config({}).inputGap }))
    cleanups.push(() => native.dispose())
    // The private fixture has a running window but no StartApps registration.
    const direct = AppsResult.parse(await native.request('findApps', { query: fixturePath!, maxAppMatches: 1 }, signal))
    expect(direct).toHaveLength(1)
    const fixtureApp = direct[0]!
    expect(fixtureApp.isRunning).toBe(true)
    const listed = z.array(z.object({ id: z.string() })).parse(await native.request('listApps', {}, signal))
    expect(listed.some(item => item.id === fixtureApp.id)).toBe(true)
    for (const query of ['', null, fixtureApp.displayName]) {
      const installed = AppsResult.parse(await native.request('findApps', { query, maxAppMatches: 1000 }, signal))
      expect(installed.some(item => item.id === fixtureApp.id)).toBe(false)
    }
    const app = App.parse(await native.request('getApp', { selector: fixtureApp.id }, signal))
    expect(app.running).toBe(true)
    const windows = Windows.parse(await native.request('listWindows', { appHandle: app.appHandle }, signal))
    const windowId = initial.state.window
    expect(windows.some(window => window.windowId === windowId)).toBe(true)
    const systemTarget = { appHandle: app.appHandle, windowId, useSystemInput: true }
    const toggle = async (mouseButton: 'left' | 'right' | 'middle', direction: 'down' | 'up') =>
      ToggleResult.parse(await native.request('toggleMouse', { ...systemTarget, mouseButton, direction }, signal))

    const { cursor } = await fixture.command('pointer', FixtureState)
    for (const mouseButton of ['left', 'right', 'middle'] as const) {
      const before = await inspect()
      expect((await toggle(mouseButton, 'down')).dispatched).toBe(true)
      const down = await observed({ cursor, buttons: { left: 'Left', right: 'Right', middle: 'Middle' }[mouseButton],
        downs: { [mouseButton]: before.downs[mouseButton] + 1 }, ups: before.ups })
      await native.request('getCapabilities', {}, signal)
      expect(await inspect()).toMatchObject({ cursor, buttons: down.buttons, ups: down.ups })
      // The Host omits useSystemInput on toggleMouse up so release follows the press route.
      expect(ToggleResult.parse(await native.request('toggleMouse',
        { appHandle: app.appHandle, windowId, mouseButton, direction: 'up' }, signal)).dispatched).toBe(true)
      await observed({ cursor, buttons: 'None', ups: { [mouseButton]: down.ups[mouseButton] + 1 },
        clicks: down.clicks + (mouseButton === 'left' ? 1 : 0) })
    }

    const motion = { ...systemTarget, moveBy: true, x: 6, y: 0 }
    for (const held of [false, true, false]) {
      await fixture.command('pointer', FixtureState)
      if (held) await toggle('left', 'down')
      try {
        if (held) await expect(native.request('mouseMove', { ...motion, useSystemInput: false }, signal))
          .rejects.toMatchObject({ code: 'INPUT_BUSY', message: 'For moveBy, match useSystemInput to the held mouse button. No movement was sent.' })
        expect(await native.request('mouseMove', motion, signal))
          .toEqual({ dispatched: true, hoverRoute: 'system-pointer', systemPointerMoved: true })
        await expect.poll(async () => (await inspect()).cursor.x).toBeGreaterThan(cursor.x)
        expect((await inspect()).buttons).toBe(held ? 'Left' : 'None')
      } finally { if (held) await toggle('left', 'up') }
    }

    const sibling = await fixture.command('sibling', FixtureState)
    expect(sibling.foreground).toBe(sibling.window)
    const background = await inspect()
    await expect(native.request('mouseMove', motion, signal)).rejects.toMatchObject({ code: 'FOREGROUND_REQUIRED' })
    expect(await native.request('mouseMove', { ...motion, useSystemInput: false }, signal))
      .toEqual({ dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false })
    expect(await inspect()).toMatchObject({ cursor: background.cursor, foreground: sibling.window })
    await expect(toggle('left', 'down')).rejects.toMatchObject({ code: 'FOREGROUND_REQUIRED' })
    expect(await inspect()).toMatchObject({ buttons: 'None', downs: background.downs })
    const restored = await fixture.command('focus', FixtureState)
    expect(restored.foreground).toBe(restored.window)

    const cover = await fixture.command('cover', Cover)
    expect(cover.form.foreground).toBe(cover.form.window)
    expect(cover.form.under).toBe(cover.sibling.window)
    expect(await native.request('mouseMove', { ...motion, x: 0 }, signal))
      .toEqual({ dispatched: true, hoverRoute: 'system-pointer', systemPointerMoved: false })
    await expect(toggle('left', 'down')).rejects.toMatchObject({ code: 'WINDOW_OBSCURED' })
    expect(await inspect()).toMatchObject({ buttons: 'None', downs: cover.form.downs })
    const uncovered = await fixture.command('uncover', FixtureState)
    expect(uncovered.foreground).toBe(uncovered.window)

    expect((await toggle('left', 'down')).dispatched).toBe(true)
    let pressed: z.infer<typeof FixtureState>
    let dragged: z.infer<typeof FixtureState>
    try {
      pressed = await observed({ buttons: 'Left', downs: { left: uncovered.downs.left + 1 } })
      const outside = await fixture.command('pointer-outside', FixtureState)
      expect(outside.cursor).not.toEqual(pressed.cursor)
      expect(outside.foreground).toBe(outside.window)
      expect(outside.under).not.toBe(outside.window)
      expect(await native.request('activate', { appHandle: app.appHandle, windowId }, signal)).toMatchObject({ windowId })
      expect(await native.request('mouseMove', motion, signal))
        .toEqual({ dispatched: true, hoverRoute: 'system-pointer', systemPointerMoved: true })
      await expect.poll(async () => (await inspect()).cursor.x).toBeGreaterThan(outside.cursor.x)
      dragged = await inspect()
      expect(dragged.buttons).toBe('Left')
    } finally {
      expect((await toggle('left', 'up')).dispatched).toBe(true)
    }
    await observed({ buttons: 'None', cursor: dragged.cursor, ups: { left: pressed.ups.left + 1 }, clicks: pressed.clicks })

    const key = (key: string, direction: 'down' | 'up') => native.request('sendKeyEvent', { ...systemTarget, key, direction }, signal)
    const holds = () => native.request('getHeldInputs', {}, signal)
    const released = z.array(z.object({ kind: z.string(), key: z.string().nullable(), button: z.string().nullable(), mode: z.literal('system') }))
    await fixture.command('pointer', FixtureState)
    const offset = (await inspect()).inputEvents.length
    await key('shift', 'down')
    await toggle('left', 'down')
    await expect(native.request('drag', { ...systemTarget, fromX: 20, fromY: 20, toX: 30, toY: 30,
      mouseButton: 'left', durationMs: 100, steps: 2 }, signal)).rejects.toMatchObject({ code: 'INPUT_BUSY' })
    await key('w', 'down')
    expect(released.parse(await holds()).map(input => input.key ?? input.button)).toEqual(['shift', 'left', 'w'])

    const other = new NativeClient(ctx, { ...Config({}), helperPath: helperPath!, cwd: process.cwd() },
      (_owner, config) => nativeRuntime.connect({ ...config, inputGap: Config({}).inputGap }))
    cleanups.push(() => other.dispose())
    const otherApp = App.parse(await other.request('getApp', { selector: fixturePath! }, signal))
    expect(await other.request('getHeldInputs', {}, signal)).toEqual([])
    expect(await other.requestCleanup('releaseHeldInputs', {})).toEqual([])
    await expect(other.request('sendKeyEvent', { ...systemTarget, appHandle: otherApp.appHandle, key: 'w', direction: 'up' }, signal))
      .rejects.toMatchObject({ code: 'INPUT_NOT_HELD' })
    const release = await native.requestCleanup('releaseHeldInputs', {})
    expect(released.parse(release).map(input => input.key ?? input.button)).toEqual(['w', 'left', 'shift'])
    await expect.poll(async () => (await inspect()).inputEvents.slice(offset)).toEqual(
      ['ShiftKey:down', 'Left:down', 'W:down', 'W:up', 'Left:up', 'ShiftKey:up'])

    const beforeExternal = await inspect()
    await toggle('left', 'down')
    await observed({ downs: { left: beforeExternal.downs.left + 1 } })
    await fixture.command('left-up', FixtureState)
    await observed({ ups: { left: beforeExternal.ups.left + 1 } })
    expect(released.parse(await holds()).map(input => input.button)).toEqual(['left'])
    const afterExternal = await native.requestCleanup('releaseHeldInputs', {})
    expect(released.parse(afterExternal).map(input => input.button)).toEqual(['left'])
    expect(await holds()).toEqual([])

    const beforeSwitch = (await inspect()).inputEvents.length
    await key('w', 'down')
    await expect.poll(async () => (await inspect()).inputEvents.slice(beforeSwitch)).toContain('W:down')
    const switched = await fixture.command('sibling', FixtureState)
    expect(switched.foreground).toBe(switched.window)
    const peerTarget = { appHandle: otherApp.appHandle, windowId: switched.window, key: 'd', useSystemInput: true }
    await other.request('sendKeyEvent', { ...peerTarget, direction: 'down' }, signal)
    await native.dispose()
    await expect.poll(async () => {
      const sibling = await fixture.command('inspect-sibling', FixtureState)
      return { foreground: sibling.foreground, events: sibling.inputEvents.slice(switched.inputEvents.length) }
    }).toEqual({ foreground: switched.window, events: ['W:up'] })
    expect(released.parse(await other.request('getHeldInputs', {}, signal)).map(input => input.key)).toEqual(['d'])
    await fixture.command('focus', FixtureState)
    expect(await other.request('sendKeyEvent', { ...peerTarget, direction: 'up' }, signal))
      .toMatchObject({ dispatched: true, foregroundChanged: null })
  }, 120_000)

it.skipIf(process.platform !== 'win32' || !helperPath || !fixturePath)(
  'finds input gaps by action and reports activity only on observed windows', async ({ onTestFinished, signal }) => {
    const fixture = fixtureProcess(fixturePath!)
    onTestFinished(() => releaseAndClose(fixture))
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const initial = await fixture.read(Initial)
    await expect.poll(async () => (await fixture.command('focus', FixtureState)).foreground,
      { timeout: 30_000 }).toBe(initial.state.window)
    const { cursor } = await fixture.command('pointer', FixtureState)
    await ctx.plugin(LocalSubprocessRuntime)
    const runtime = new WindowsNativeRuntime(ctx, 25, 'pipe')
    onTestFinished(() => runtime.dispose())
    const connect = (history: number | 'off' = 30_000, inputGap = Config({}).inputGap,
      options: { activityReadKey?: string; simulateUserInput?: boolean } = {}) => {
      const client = new NativeClient(ctx, { ...Config({}), helperPath: helperPath!, cwd: process.cwd() },
        (_owner, config) => runtime.connect({ ...config, inputGap, recentActivityWindowMs: history, ...options }))
      onTestFinished(() => client.dispose())
      return client
    }
    const client = connect()
    const app = App.parse(await client.request('getApp', { selector: fixturePath! }, signal))
    const target = { appHandle: app.appHandle, windowId: initial.state.window }
    const read = async () => z.object({ windows: z.array(z.object({ windowId: z.string(),
      bounds: z.object({ x: z.number(), y: z.number() }) })) }).parse(
      await client.request('getState', { ...target, maxElements: 20, maxDepth: 8 }, signal))
    const state = await read()
    const selected = state.windows.find(row => row.windowId === target.windowId)
    if (!selected) throw new Error('The private fixture window disappeared')
    const point = { ...target, x: cursor.x - selected.bounds.x, y: cursor.y - selected.bounds.y, useSystemInput: true }
    const changes = () => client.request('takeWindowActivity', {}, signal)
    const chord = { ...target, key: 'F12', useSystemInput: true }
    await client.request('pressKey', chord, signal)
    await client.request('mouseMove', point, signal)
    expect(await client.request('click', point, signal)).toEqual({ dispatched: true, foregroundChanged: false })
    await fixture.command('focus', FixtureState)
    await client.request('typeText', { ...target, text: '界' }, signal)
    await expect.poll(async () => (await fixture.command('inspect', FixtureState)).text).toBe('界')
    expect(await changes()).toEqual([])

    const peer = connect()
    const peerApp = App.parse(await peer.request('getApp', { selector: fixturePath! }, signal))
    const peerTarget = { appHandle: peerApp.appHandle, windowId: target.windowId }
    const peerState = z.object({ snapshotId: z.string(), tree: z.string() }).parse(
      await peer.request('getState', { ...peerTarget, maxElements: 20, maxDepth: 8 }, signal))
    expect(await peer.request('click', { ...point, appHandle: peerApp.appHandle, useSystemInput: false }, signal))
      .toEqual({ dispatched: true, foregroundChanged: null })
    const peers = z.array(z.object({ windowId: z.string(), appHandle: z.literal(app.appHandle),
      source: z.literal('agent') })).parse(await changes())
    expect(peers).toMatchObject([{ windowId: target.windowId, source: 'agent' }])
    expect(await changes()).toEqual([])
    const elementId = /\[([\d/-]+)\] Button "Record click"/.exec(peerState.tree)?.[1]
    if (!elementId) throw new Error('The fixture button is missing from its accessibility tree')
    const button = { ...peerTarget, snapshotId: peerState.snapshotId, elementId, useSystemInput: true }
    expect(await peer.request('mouseMove', { ...button, useSystemInput: false }, signal))
      .toEqual({ dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false })
    expect((await fixture.command('pointer-outside', FixtureState)).cursor).not.toEqual(cursor)
    const heldButton = { ...peerTarget, mouseButton: 'left' }
    await peer.request('toggleMouse', { ...heldButton, direction: 'down' }, signal)
    try {
      await expect(peer.request('mouseMove', { ...peerTarget, moveBy: true, x: -5, y: 2, useSystemInput: true }, signal))
        .rejects.toMatchObject({ code: 'INPUT_BUSY', message: 'For moveBy, match useSystemInput to the held mouse button. No movement was sent.' })
      expect(await peer.request('mouseMove', { ...peerTarget, moveBy: true, x: -5, y: 2 }, signal))
        .toEqual({ dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false })
      await expect.poll(async () => (await fixture.command('inspect', FixtureState)).buttons).toBe('Left')
    } finally {
      await peer.request('toggleMouse', { ...heldButton, direction: 'up' }, signal)
    }
    await expect.poll(async () => (await fixture.command('inspect', FixtureState)).buttons).toBe('None')
    expect(await peer.request('mouseMove', button, signal))
      .toEqual({ dispatched: true, hoverRoute: 'system-pointer', systemPointerMoved: true })
    const center = (await fixture.command('inspect', FixtureState)).cursor
    expect(Math.abs(center.x - cursor.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(center.y - cursor.y)).toBeLessThanOrEqual(1)
    const clicksBefore = (await fixture.command('inspect', FixtureState)).clicks
    await peer.request('click', button, signal)
    await expect.poll(async () => (await fixture.command('inspect', FixtureState)).clicks).toBe(clicksBefore + 1)

    // The observer can collect the press while the gesture is still held, even if the sender cancels it.
    for (const method of ['click', 'drag'] as const) {
      await read()
      const stop = new AbortController()
      const gesture = method === 'click' ? { ...button, holdMs: 5000 } : { ...peerTarget, useSystemInput: true,
        fromX: point.x, fromY: point.y, toX: point.x + 1, toY: point.y, durationMs: 5000, steps: 10 }
      const result = peer.request(method, gesture, AbortSignal.any([signal, stop.signal])).catch((error: unknown) => error)
      try {
        await expect.poll(changes).toEqual([{ ...target, source: 'agent' }])
      } finally { stop.abort(); await result }
      expect(await result).toMatchObject({ code: 'NATIVE_CANCELLED' })
      await expect.poll(async () => (await fixture.command('inspect', FixtureState)).buttons).toBe('None')
      expect(await changes()).toEqual([])
    }
    for (const useSystemInput of [false, true]) {
      expect(await peer.request('drag', { ...peerTarget, useSystemInput, fromX: point.x, fromY: point.y,
        toX: point.x + 1, toY: point.y, durationMs: 100, steps: 2 }, signal))
        .toEqual({ dispatched: true, foregroundChanged: useSystemInput ? false : null })
    }
    await read()
    await fixture.command('external-click', FixtureState)
    await expect.poll(changes).toMatchObject([{ windowId: target.windowId, source: 'external-input' }])
    expect(await changes()).toEqual([])

    const key = { ...target, key: 'w', direction: 'down', useSystemInput: true }
    await client.request('sendKeyEvent', key, signal)
    const clipboard = z.object({ digest: z.string() })
    const beforeClipboard = await fixture.command('clipboard-digest', clipboard)
    const before = await fixture.command('start-input', FixtureState)
    try {
      expect(await client.request('show', target, signal)).toMatchObject({ dispatched: true })
      expect(await client.request('activate', { appHandle: app.appHandle }, signal)).toMatchObject({ dispatched: true })
      for (const [method, params] of [
        ['pressKey', chord], ['click', point], ['typeText', { ...target, text: 'must not be typed' }],
        ['paste', { ...target, text: 'must not be pasted', maxClipboardBytes: 4096,
          pasteReadTimeoutMs: 1000, maxElements: 20, maxDepth: 8 }],
        ['scroll', { ...target, x: point.x, y: point.y, deltaLinesX: 0, deltaLinesY: 1 }],
      ] as const) {
        await expect(client.request(method, params, signal), method).rejects.toMatchObject({ code: 'USER_ACTIVE' })
      }
      expect(await client.request('sendKeyEvent', { ...key, direction: 'up' }, signal)).toMatchObject({ dispatched: true })
      expect(await fixture.command('clipboard-digest', clipboard)).toEqual(beforeClipboard)
      expect(await fixture.command('inspect', FixtureState)).toMatchObject({ text: before.text, clicks: before.clicks, downs: before.downs })
      await peer.request('getState', { appHandle: peerApp.appHandle, windowId: target.windowId, maxElements: 20, maxDepth: 8 }, signal)
      expect(await client.request('pressKey', { ...target, key: 'F12', useSystemInput: false }, signal)).toMatchObject({ dispatched: true })
      const quiet = connect('off')
      const quietApp = App.parse(await quiet.request('getApp', { selector: fixturePath! }, signal))
      expect(await quiet.request('takeWindowActivity', {}, signal)).toEqual([])
      await expect(quiet.request('pressKey', { ...chord, appHandle: quietApp.appHandle }, signal)).rejects.toMatchObject({ code: 'USER_ACTIVE' })
      const custom = connect(60_000, Config({ inputGap: { show: { quietForMs: 100, maxWaitMs: 200, events: 'all' } } }).inputGap)
      const customApp = App.parse(await custom.request('getApp', { selector: fixturePath! }, signal))
      await expect(custom.request('show', { ...target, appHandle: customApp.appHandle }, signal)).rejects.toMatchObject({ code: 'USER_ACTIVE' })
    } finally { await fixture.command('stop-input', FixtureState) }

    await client.request('show', target, signal)
    await fixture.command('start-keyboard', FixtureState)
    try {
      expect(await client.request('show', target, signal)).toMatchObject({ dispatched: true })
      await expect(client.request('activate', { appHandle: app.appHandle }, signal)).rejects.toMatchObject({ code: 'USER_ACTIVE' })
      await expect.poll(changes).toMatchObject([{ appHandle: app.appHandle, windowId: target.windowId, source: 'external-input' }])
      expect(await changes()).toEqual([])
    } finally { await fixture.command('stop-input', FixtureState) }
    expect(await client.request('show', target, signal)).toMatchObject({ dispatched: true })

    const readKey = randomUUID()
    const actionOnly = connect(30_000, Config({}).inputGap, { activityReadKey: readKey })
    const selectAlias = async () => App.parse(await actionOnly.request('getApp', { selector: fixturePath! }, signal)).appHandle
    const firstHandle = await selectAlias()
    const alias = await selectAlias()
    expect(alias).not.toBe(firstHandle)
    for (const appHandle of [firstHandle, alias]) {
      await actionOnly.request('show', { appHandle, windowId: target.windowId }, signal)
    }
    await fixture.command('external-click', FixtureState)
    const reader = connect('off')
    expect(await reader.request('takeWindowActivity', { readKey: randomUUID() }, signal)).toEqual([])
    await expect.poll(() => reader.request('takeWindowActivity', { readKey }, signal)).toEqual([
      { appHandle: alias, windowId: target.windowId, source: 'external-input' },
    ])
    expect(await actionOnly.request('takeWindowActivity', {}, signal)).toEqual([])

    const simulator = connect('off', Config({}).inputGap, { simulateUserInput: true })
    const simulatedApp = App.parse(await simulator.request('getApp', { selector: fixturePath! }, signal))
    await actionOnly.request('show', { appHandle: alias, windowId: target.windowId }, signal)
    await simulator.request('pressKey', { ...target, appHandle: simulatedApp.appHandle, key: 'F12' }, signal)
    expect(await actionOnly.request('takeWindowActivity', {}, signal)).toEqual([
      { appHandle: alias, windowId: target.windowId, source: 'external-input' },
    ])
  }, 90_000)
