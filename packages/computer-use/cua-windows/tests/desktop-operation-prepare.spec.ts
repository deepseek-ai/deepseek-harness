/** Opt-in real Windows `prepare` frames through the native helper and a private fixture window. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { NativeClient, type NativePrepare, type NativePrepareObserver } from '@deepseek-ai/dsh-cua/native-client'
import { AppResult, StateResult } from '@deepseek-ai/dsh-cua/protocol'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { Config } from '../src/index.ts'
import { WindowsNativeRuntime } from '../src/native-runtime.ts'

const helperPath = process.env.DSH_CUA_DESKTOP_TEST_HELPER
const fixturePath = process.env.DSH_CUA_DESKTOP_TEST_FIXTURE
const FixtureState = z.object({
  client: z.object({ width: z.number(), height: z.number() }),
  window: z.string(), clicks: z.number().int(), text: z.string(), button: z.object({ x: z.number(), y: z.number() }),
})

it.skipIf(process.platform !== 'win32' || !helperPath || !fixturePath)(
  'sends where window input acts in a prepare frame, waits for the answer, and refuses a window that changed meanwhile',
  async ({ signal }) => {
    const child = spawn(fixturePath!, [], { windowsHide: true })
    const reader = createInterface({ input: child.stdout })
    const lines = reader[Symbol.asyncIterator]()
    const exited = new Promise<void>((resolve) => { child.once('exit', () => { resolve() }) })
    onTestFinished(async () => {
      const deadline = setTimeout(() => child.kill(), 5000)
      try { child.stdin.end('close\n'); await exited } finally { clearTimeout(deadline); reader.close() }
    })
    const read = async <T>(schema: z.ZodType<T>): Promise<T> => {
      const next = await lines.next()
      if (next.done) throw new Error('The desktop fixture exited before replying')
      return schema.parse(JSON.parse(next.value))
    }
    const command = async (text: string) => { child.stdin.write(text + '\n'); return read(FixtureState) }
    const { state: initial } = await read(z.object({ state: FixtureState }))
    const windowId = initial.window

    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LocalSubprocessRuntime)
    const config = { ...Config({}), helperPath: helperPath!, cwd: process.cwd() }
    const runtime = new WindowsNativeRuntime(ctx, 25, 'pipe')
    onTestFinished(() => runtime.dispose())
    const client = new NativeClient(ctx, config, () => runtime.connect(config))
    onTestFinished(() => client.dispose())
    const { appHandle } = AppResult.parse(await client.request('getApp', { selector: fixturePath! }, signal))
    const observe = async () => {
      const state = StateResult.parse(await client.request('getState', { appHandle, windowId, maxElements: 200, maxDepth: 20 }, signal))
      const element = (role: string, name: string) => {
        const elementId = new RegExp(String.raw`\[([\d/-]+)\] ${role}\b.*${name}`).exec(state.tree)?.[1]
        if (!elementId) throw new Error(`The fixture tree has no ${role} named ${name}:\n${state.tree}`)
        return { appHandle, windowId, snapshotId: state.snapshotId, elementId }
      }
      return { button: element('Button', 'Record click'), editor: element('Edit', 'CUA test text') }
    }
    // Each observer records a prepare frame and what the fixture had received by then.
    const prepared: Array<{ prepare: NativePrepare; clicks: number; text: string }> = []
    const observer = (during?: () => Promise<unknown>): NativePrepareObserver => async (prepare) => {
      const { clicks, text } = await command('inspect')
      prepared.push({ prepare, clicks, text })
      await during?.()
    }
    const request = (method: string, params: Parameters<NativeClient['request']>[1], observePrepare = observer()) =>
      client.request(method, params, signal, undefined, observePrepare)

    const target = await observe()
    // The client refuses a prepare frame for a request that passed no observer, so this request received none.
    expect(await client.request('mouseMove', { appHandle, windowId, x: 30, y: 60 }, signal)).toMatchObject({ dispatched: true })
    expect(await request('invoke', target.button)).toEqual({ dispatched: true })
    expect(prepared).toHaveLength(1)
    expect(prepared[0]).toMatchObject({ clicks: 0, text: '', prepare: { pointer: { gesture: { kind: 'click', count: 1, holdMs: 0 } } } })
    // The fixture reports its button in client coordinates; a prepare frame carries window pixels, which include the window's border.
    expect(Math.abs(prepared[0]!.prepare.pointer!.x - initial.button.x)).toBeLessThan(32)
    await expect.poll(async () => (await command('inspect')).clicks, { timeout: 5000 }).toBe(1)

    prepared.length = 0
    expect(await request('setValue', { ...target.editor, value: 'prepared' })).toMatchObject({ dispatched: true })
    expect(prepared).toHaveLength(1)
    expect(prepared[0]).toMatchObject({ clicks: 1, text: '', prepare: { pointer: { gesture: { kind: 'move' } } } })
    expect((await command('inspect')).text).toBe('prepared')

    prepared.length = 0
    expect(await request('mouseMove', { appHandle, windowId, x: 30, y: 60 })).toMatchObject({ dispatched: true })
    expect(prepared.map(({ prepare }) => prepare)).toEqual([{ pointer: { x: 30, y: 60, gesture: { kind: 'move' } } }])

    prepared.length = 0
    const motion = { appHandle, windowId, moveBy: true, x: -4, y: 6 }
    await request('mouseMove', motion)
    await request('mouseMove', { ...motion, useSystemInput: false })
    await request('mouseMove', { ...motion, x: -2147483648, y: -2147483648 })
    await request('mouseMove', { ...motion, x: 2147483647, y: 2147483647 })
    await request('mouseMove', { ...motion, x: 0, y: 0 })
    const { x, y } = prepared[2]!.prepare.pointer!
    const center = { x: x + Math.floor(initial.client.width / 2), y: y + Math.floor(initial.client.height / 2) }
    const offset = { x: center.x - 4, y: center.y + 6 }
    expect(prepared.map(({ prepare }) => prepare.pointer)).toMatchObject([
      offset, offset, { x, y }, { x: x + initial.client.width - 1, y: y + initial.client.height - 1 }, center,
    ])

    // An edit control has no default action, so its invoke has no pointer input. A refused request sends no prepare frame.
    prepared.length = 0
    expect(await request('invoke', target.editor)).toEqual({ dispatched: false })
    await expect(request('mouseMove', { appHandle, windowId, x: 100_000, y: 10 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(request('drag', { appHandle, windowId, fromX: 30, fromY: 30, toX: 100_000, toY: 30, durationMs: 50, steps: 2 }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(request('pressKey', { appHandle, windowId, key: 'no such key' })).rejects.toBeInstanceOf(Error)
    expect(prepared.map(({ prepare }) => prepare)).toEqual([{}])

    prepared.length = 0
    const resized = await observe()
    for (const [method, params] of [
      ['invoke', resized.button],
      ['setValue', { ...resized.editor, value: 'after the resize' }],
    ] as const) {
      await expect(request(method, params, observer(() => command('resize')))).rejects.toMatchObject({ code: 'WINDOW_CHANGED' })
    }
    expect(prepared).toHaveLength(2)
    expect(await command('inspect')).toMatchObject({ clicks: 1, text: 'prepared' })

    // A read, a window operation, each key press and a key release send one prepare frame without pointer input.
    // None of them waits: every request settles while its observer is still running.
    const frames: NativePrepare[] = []
    const held: PromiseWithResolvers<void> = Promise.withResolvers()
    const unsettled: NativePrepareObserver = async (prepare) => { frames.push(prepare); await held.promise }
    await request('listWindows', { appHandle }, unsettled)
    await request('getState', { appHandle, windowId, maxElements: 500, maxDepth: 20 }, unsettled)
    expect(await request('pressKey', { appHandle, windowId, key: 'End' }, unsettled)).toMatchObject({ dispatched: true })
    expect(await request('pressKey', { appHandle, windowId, key: 'Page_Down' }, unsettled)).toMatchObject({ dispatched: true })
    expect(await request('sendKeyEvent', { appHandle, windowId, key: 'Control', direction: 'down' }, unsettled)).toMatchObject({ dispatched: true })
    expect(await client.request('getHeldInputs', {}, signal)).toMatchObject([{ key: 'ctrl' }])
    expect(await request('sendKeyEvent', { appHandle, windowId, key: 'ctrl', direction: 'up' }, unsettled)).toMatchObject({ dispatched: true })
    expect(await client.request('getHeldInputs', {}, signal)).toEqual([])
    expect(frames).toEqual([{}, {}, {}, {}, {}, {}])
    held.resolve()

    // A show names its window before it acts, and a show or an activation needs a window of the application. Each
    // refusal precedes the prepare frame; a successful show and activation each send one.
    frames.length = 0
    await expect(request('show', { appHandle, windowId: '1' }, unsettled)).rejects.toMatchObject({ code: 'WINDOW_CHANGED' })
    expect(frames).toEqual([])
    expect(await request('show', { appHandle, windowId }, unsettled)).toMatchObject({ dispatched: true, windowId })
    // Windows can refuse the foreground to a background process; the activation has sent its frame by then.
    await request('activate', { appHandle }, unsettled).catch((error: unknown) => {
      expect(error).toMatchObject({ code: 'FOREGROUND_DENIED' })
    })
    expect(frames).toEqual([{}, {}])
    frames.length = 0
    child.stdin.write('close\n')
    await exited
    await expect(request('activate', { appHandle }, unsettled)).rejects.toMatchObject({ code: 'WINDOW_NOT_FOUND' })
    await expect(request('show', { appHandle }, unsettled)).rejects.toMatchObject({ code: 'WINDOW_NOT_FOUND' })
    expect(frames).toEqual([])
  }, 60_000)
