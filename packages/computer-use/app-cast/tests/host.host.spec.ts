/** Capture lifecycle evidence with deterministic native command barriers. */
import { PassThrough, Writable } from 'node:stream'
import { existsSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CuaApplicationId } from '@deepseek-ai/dsh-cua/types'
import type {} from '@deepseek-ai/dsh-cua'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import type { FrameChannel, FrameRxId, FrameTx, FrameForwardingService } from '@deepseek-ai/dsh-frame-forwarding'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import AppCast, { type AppCastOverlayData, type AppCastOverlaySource } from '../src/index.ts'
import { Config } from '../src/config.ts'
import { DesktopCapture } from '../src/host/desktop-capture.ts'
import type { AppCastId, AppCastState } from '../src/types.ts'

vi.mock('node:fs', async original => ({ ...await original<typeof import('node:fs')>(), existsSync: vi.fn() }))
beforeEach(() => { vi.mocked(existsSync).mockReturnValue(true) })
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks() }
})
const session = brandString<SessionId>('cast-test-session')
const otherSession = brandString<SessionId>('other-session')
const appId = brandString<CuaApplicationId>('a'.repeat(64))
/** Display metadata that the mocked helper reports for a started window. */
const metadata = (windowId: unknown) => ({ title: `Window ${String(windowId)}`, width: 800, height: 600 })

function fixture(maxWindowsPerSession = 3, config: Partial<Omit<Config, 'reconnectDelayMs'>> = {}) {
  const ctx = new Context()
  const commands: Record<string, unknown>[] = []
  const spawned: string[] = []
  const specs: Parameters<SubprocessRuntime['spawn']>[0][] = []
  const timeline: string[] = []
  const exits: Array<() => void> = []
  const processes: PassThrough[] = []
  const waitForExit = vi.fn(async (done: Promise<unknown>) => { await done; return true })
  let waitForShutdown: (() => Promise<void>) | undefined
  /** Reply as the native helpers do; a stopped cast reports its end before the stop reply. */
  function answer(command: Record<string, unknown>): void {
    if (command.op === 'stop') send({ event: 'ended', cast: command.cast, reason: 'stopped' })
    let result: object = {}
    if (command.op === 'resolveWindow') result = { windowId: command.windowId }
    if (command.op === 'start') result = metadata(command.windowId)
    send({ id: command.id, ok: true, result })
  }
  let handler = answer
  function send(message: object): void { processes.at(-1)?.write(JSON.stringify(message) + '\n') }
  function spawn(spec: Parameters<SubprocessRuntime['spawn']>[0]): SubprocessHandle {
    const index = processes.length
    const stdout = new PassThrough(), done = Promise.withResolvers<{ exitCode: number; signal: null }>()
    let exited = false
    const exit = (): void => {
      if (!exited) timeline.push(`exit ${index}`)
      exited = true
      done.resolve({ exitCode: 0, signal: null })
    }
    spawned.push(spec.argv[0]!)
    specs.push(spec)
    timeline.push(`spawn ${index}`)
    exits.push(exit)
    processes.push(stdout)
    const stdin = new Writable({ write(chunk: Buffer, _encoding, callback) {
      const command = JSON.parse(chunk.toString()) as Record<string, unknown>
      commands.push(command); handler(command); callback()
    }, final(callback) {
      if (waitForShutdown) void waitForShutdown().then(() => { exit(); callback() })
      else { exit(); callback() }
    } })
    queueMicrotask(() => { stdout.write(JSON.stringify({ event: 'ready', protocol: 1 }) + '\n') })
    return { stdin, stdout, stderr: undefined, control: undefined, collected: {}, done: done.promise,
      terminate: exit, waitForExit: () => waitForExit(done.promise) }
  }
  const subprocess = { spawn } as Pick<SubprocessRuntime, 'spawn'> as SubprocessRuntime
  /** Connect to the Host's socket as the companion the Computer Use helper started, and answer like the helper process. */
  function companion(path: string): void {
    const index = processes.length
    const socket = connect(path), stdout = new PassThrough()
    let exited = false, buffer = ''
    const exit = (): void => {
      if (!exited) timeline.push(`exit ${index}`)
      exited = true
      socket.end()
    }
    timeline.push(`spawn ${index}`)
    exits.push(exit)
    processes.push(stdout)
    stdout.pipe(socket)
    socket.on('error', () => {})
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const command = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>
        buffer = buffer.slice(newline + 1)
        commands.push(command); handler(command)
      }
    })
    socket.on('end', () => { if (waitForShutdown) void waitForShutdown().then(exit); else exit() })
    socket.on('connect', () => { stdout.write(JSON.stringify({ event: 'ready', protocol: 1 }) + '\n') })
  }
  const launches: { kind: 'app-cast'; socket: string }[] = []
  const holds: AbortSignal[] = []
  /** Provide the Computer Use launcher; it starts the fixture companion unless `refuse` names the failure. */
  function launcher(refuse?: Error): void {
    ctx.provide('cuaCompanionLauncher', { startCompanion: async (kind, socket, signal) => {
      launches.push({ kind, socket })
      holds.push(signal)
      if (refuse) throw refuse
      companion(socket)
    } })
  }
  /** Provide the Computer Use preview preference; the handle changes it, withdraws it and counts what the plugin holds. */
  function preference(blocked = false) {
    const listeners = new Set<() => void>()
    let registrations = 0
    const withdraw = ctx.provide('cuaPreviewPreference', {
      blocked: { get: () => blocked },
      onChange: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      register: () => { registrations++; return () => { registrations-- } },
      available: () => registrations > 0,
    })
    return { withdraw, registrations: () => registrations, listeners: () => listeners.size,
      set(next: boolean) { blocked = next; for (const listener of listeners) listener() } }
  }
  let channel = 0
  const frames = {
    capabilities: vi.fn(async () => ({ supported: true })),
    channel: vi.fn(async (): Promise<FrameChannel> => ({ tx: brandString<FrameTx>(`private-${++channel}`), rx: brandString<FrameRxId>(`rx-${channel}`) })),
    close: vi.fn(async () => {}), isOpen: () => true,
  } satisfies FrameForwardingService
  /** Sessions with a live Agent, and whether their turn is open. */
  const live = new Set([session, otherSession])
  let turnOpen = true
  ctx.provide('agents', {
    get: (id: SessionId) => live.has(id) ? { id, session: { id } } as Agent : undefined,
    turnBoundaryOf: (_session: Session) => ({ openTurnStartSeq: turnOpen ? 0 : null }) as ReturnType<Context['agents']['turnBoundaryOf']>,
  } as Context['agents'])
  ctx.provide('subprocess', subprocess)
  ctx.provide('frameForwarding', frames)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const service = new AppCast(ctx, Config({ maxWindowsPerSession, ...config }))
  const abort = new AbortController()
  const events = service.events(session, abort.signal)[Symbol.asyncIterator]()
  cleanup.push(async () => {
    abort.abort()
    await events.return?.()
    await ctx.fiber.dispose()
    for (const exit of exits) exit()
    for (const stdout of processes) stdout.destroy()
  })
  /** Emit one CUA operation on a window; the returned function ends its native request. */
  type AccessOptions = { appName?: string; sessionId?: SessionId }
  function access(windowId: string, { appName = 'Consented App', sessionId = session }: AccessOptions = {}) {
    const operation = Promise.withResolvers<Record<string, never>>()
    const admission = ctx.parallel('cua/operation-submit', { sessionId, method: 'click', target: { appId, appName, windowId },
      finished: operation.promise })
    return async (): Promise<void> => {
      operation.resolve({})
      await admission
    }
  }
  async function next(): Promise<AppCastState[]> {
    const result = await events.next()
    if (result.done) throw new Error('Capture stream ended before the expected state')
    return result.value
  }
  async function until(matches: (states: AppCastState[]) => boolean): Promise<AppCastState[]> {
    for (;;) {
      const states = await next()
      if (matches(states)) return states
    }
  }
  async function state(status: AppCastState['status']): Promise<AppCastState> {
    for (;;) {
      const found = (await next()).find(value => value.status === status)
      if (found) return found
    }
  }
  return { ctx, service, frames, events, commands, spawned, specs, timeline, exits, warn, access, next, until, state, send, answer,
    launcher, launches, holds, waitForExit, preference, live,
    turn: (open: boolean) => { turnOpen = open },
    starts: () => commands.filter(command => command.op === 'start'),
    stops: () => commands.filter(command => command.op === 'stop'),
    sessionEvent: (type: SessionEvent['type'], id = session) => { ctx.emit('session/event', { id } as Session, { type } as SessionEvent) },
    delayShutdown: (wait: () => Promise<void>) => { waitForShutdown = wait },
    onCommand: (replace: typeof handler) => { handler = replace } }
}

function overlaySource(ctx: Context, key = 'pointer') {
  const stop = vi.fn<() => void>()
  const watch = vi.fn<AppCastOverlaySource['watch']>(() => stop)
  const remove = ctx.get('appCastOverlays')!.register({ key, watch })
  function show(x?: number, rect?: AppCastOverlayData['rect']): void {
    const notify = watch.mock.calls.at(-1)![1]
    notify(x === undefined ? undefined : { data: { x }, ...rect && { rect } })
  }
  return { watch, stop, remove, show }
}

test('adding and removing an effect during a preview never opens a second capture', async () => {
  const f = fixture()
  await f.next()
  await f.access('7')()
  const main = await f.state('streaming')
  expect(main.overlays).toBeUndefined()
  const service = overlaySource(f.ctx)
  expect(service.watch).toHaveBeenCalledWith({ sessionId: session, windowId: '7', documentId: '7' }, expect.any(Function))
  expect(() => overlaySource(f.ctx)).toThrow('Duplicate overlay key')
  service.show(100)
  expect((await f.state('streaming')).overlays).toEqual([{ key: 'pointer', frameRate: 15, data: { x: 100 } }])
  await f.access('7')()
  expect(service.watch).toHaveBeenCalledOnce()
  service.show()
  expect((await f.state('streaming')).overlays).toBeUndefined()
  service.show(101)
  await f.until(states => !!states[0]?.overlays)
  service.remove()
  service.remove()
  const [restored] = await f.until(states => !states[0]?.overlays)
  expect(restored?.media).toEqual(main.media)
  expect(service.stop).toHaveBeenCalledOnce()
  expect(f.starts()).toHaveLength(1)
  expect(f.frames.close).not.toHaveBeenCalled()
})

test('movement updates transient placement and switching targets invalidates the previous callback', async () => {
  const f = fixture()
  const service = overlaySource(f.ctx)
  f.onCommand((command) => {
    if (command.op === 'resolveWindow') f.send({ id: command.id, ok: true, result: { windowId: '7' } })
    else f.answer(command)
  })
  await f.next()
  await f.access('menu')()
  const main = await f.state('streaming')
  expect(service.watch).toHaveBeenCalledWith({ sessionId: session, windowId: 'menu', documentId: '7' }, expect.any(Function))
  service.show(101, { x: 40, y: -10, width: 140, height: 100 })
  const moved = { x: 110, y: 20, width: 160, height: 75 }
  service.show(101, moved)
  expect((await f.state('streaming')).overlays).toEqual([{ key: 'pointer', frameRate: 15, data: { x: 101 }, rect: moved }])
  await f.access('7')()
  service.watch.mock.calls[0]![1]({ data: { x: 99 } })
  expect((await f.state('streaming')).overlays).toBeUndefined()
  expect(service.stop).toHaveBeenCalledOnce()
  service.show(103)
  await f.until(states => !!states[0]?.overlays)
  f.sessionEvent('turn/end')
  expect((await f.state('streaming')).overlays).toBeUndefined()
  expect(service.stop).toHaveBeenCalledTimes(2)
  const late = overlaySource(f.ctx, 'late')
  expect(late.watch).not.toHaveBeenCalled()
  late.remove()
  await f.service.dismiss(main.id)
  expect(f.frames.close).toHaveBeenCalledTimes(1)
})

test('providers can load, fail and withdraw independently without reviving a stale callback', async () => {
  const f = fixture()
  const first = overlaySource(f.ctx)
  const second = overlaySource(f.ctx, 'highlight')
  await f.next()
  await f.access('A')()
  const main = await f.state('streaming')
  second.show(202)
  const [one] = await f.until(states => !!states[0]?.overlays)
  first.show(101)
  const [both] = await f.until(states => states[0]?.overlays?.length === 2)
  expect(both?.overlays).toEqual([
    { key: 'pointer', frameRate: 15, data: { x: 101 } }, { key: 'highlight', frameRate: 15, data: { x: 202 } },
  ])
  const failure = new Error('provider failed')
  const withdraw = f.ctx.get('appCastOverlays')!.register({ key: 'failed', watch() { throw failure } })
  expect(f.warn).toHaveBeenCalledWith(failure)
  withdraw()
  first.stop.mockImplementationOnce(() => { throw failure })
  first.remove()
  first.show(303)
  const [left] = await f.next()
  expect(left?.overlays).toEqual(one?.overlays)
  expect(left?.media).toEqual(main.media)
  expect(f.warn).toHaveBeenCalledTimes(2)
  expect(f.starts()).toHaveLength(1)
  second.remove()
  expect((await f.state('streaming')).overlays).toBeUndefined()
})

test('a first visit to a menu opens its document, nested menus reuse it and another document owns its own stream', async () => {
  const f = fixture(2)
  f.onCommand((command) => {
    if (command.op !== 'resolveWindow') {
      f.answer(command)
      return
    }
    const targets = new Map([['fill', 'A'], ['shapes', 'A'], ['detached', null]])
    const id = String(command.windowId)
    f.send({ id: command.id, ok: true, result: { windowId: targets.has(id) ? targets.get(id) : id } })
  })
  await f.next()
  await f.access('fill')()
  const document = await f.state('streaming')
  for (const target of ['shapes', 'A', 'B', 'detached']) await f.access(target)()
  const roster = await f.until(states => states.length === 2 && states.every(state => state.status === 'streaming'))
  expect(roster[0]?.id).toBe(document.id)
  expect(roster.map(state => state.window?.title)).toEqual(['Window A', 'Window B'])
  expect(f.starts().map(command => command.windowId)).toEqual(['A', 'B'])
  expect(f.frames.channel).toHaveBeenCalledTimes(2)
  expect(f.stops()).toEqual([])
})

/** Each child resolves to itself on admission. A recheck sees the companion's current live captures. */
function macViewer(limit = 3) {
  const f = fixture(limit)
  f.launcher()
  const live = new Map<unknown, string>()
  f.onCommand((cmd) => {
    const id = String(cmd.windowId)
    if (cmd.op === 'start') live.set(cmd.cast, id)
    if (cmd.op === 'stop') live.delete(cmd.cast)
    const windows = [...live.values()]
    if (cmd.op === 'resolveWindow' && windows.includes(id) && windows.includes('A') && ['B', 'C'].includes(id)) {
      f.send({ id: cmd.id, ok: true, result: { windowId: 'A' } })
    } else f.answer(cmd)
  })
  return f
}

test('siblings keep their channels while a later parent covers them and reappear when it closes', async () => {
  const f = macViewer(2)
  await f.next()
  await f.access('B')()
  const b = await f.state('streaming')
  await f.access('C')()
  const siblings = await f.until(states => states.length === 2)
  expect(siblings[0]).toEqual(b)
  await f.access('A')()
  const parent = await f.until(states => states[0]?.window?.title === 'Window A')
  expect(parent).toHaveLength(1)
  expect(f.stops()).toEqual([])
  await f.service.dismiss(parent[0]!.id)
  expect(await f.next()).toEqual(siblings)
  expect(f.starts()).toHaveLength(3)
  await f.access('X')()
  const limited = await f.until(states => states.some(item => item.window?.title === 'Window X'))
  expect(limited.map(item => item.window?.title)).toEqual(['Window C', 'Window X'])
})

test.each(['closes', 'expires'])('the parent overlay follows alternating visits and returns when the child %s', async (end) => {
  if (end === 'expires') useClock()
  const f = macViewer()
  const pointer = overlaySource(f.ctx)
  const targets = () => pointer.watch.mock.calls.filter(([target]) => target.documentId === 'A').map(([target]) => target.windowId)
  await f.next()
  await f.access('A')()
  const parent = await f.state('streaming')
  const finishChild = f.access('B')
  await f.until(states => states.some(item => item.active))
  await finishChild()
  const finishParent = f.access('A')
  await f.next()
  expect(targets()).toEqual(['A', 'B', 'A'])
  await f.access('B')()
  await f.next()
  expect(targets()).toEqual(['A', 'B', 'A', 'B'])
  const stale = pointer.watch.mock.calls.at(-1)![1]
  pointer.show(10)
  expect((await f.next())[0]?.overlays?.[0]?.data).toEqual({ x: 10 })

  if (end === 'expires') await vi.advanceTimersByTimeAsync(60000)
  else f.send({ event: 'ended', cast: f.starts().find(cmd => cmd.windowId === 'B')!.cast, reason: 'window-closed' })
  const restored = await f.until(() => f.frames.close.mock.calls.length === 1)
  expect(restored).toEqual([{ ...parent, active: true }])
  expect(targets()).toEqual(['A', 'B', 'A', 'B', 'A'])
  pointer.show(20)
  stale({ data: { x: 99 } })
  expect((await f.next())[0]?.overlays?.[0]?.data).toEqual({ x: 20 })
  await finishParent()
})

test('a child keeps its own operation and outlives the parent idle deadline', async () => {
  useClock()
  const run = vi.spyOn(DesktopCapture.prototype, 'run')
  const f = macViewer()
  const pointer = overlaySource(f.ctx)
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  const finish = f.access('B')
  const covered = await f.until(states => states.some(item => item.active))
  expect(covered).toEqual([{ ...a, active: true }])
  expect(pointer.watch).toHaveBeenLastCalledWith({ sessionId: session, windowId: 'B', documentId: 'A' }, expect.any(Function))
  await vi.advanceTimersByTimeAsync(60000)
  expect((await f.next()).map(item => item.window?.title)).toEqual(['Window B'])
  // A leaves the roster before its stop reply arrives over the socket. Advancing the clock would also time out that request.
  await expect(run.mock.results[0]?.value).resolves.toBeUndefined()
  await finish()
  await vi.advanceTimersByTimeAsync(60000)
  expect(await f.next()).toEqual([])
})

test.each(['failed', 'missing'])('a %s presentation recheck keeps the live preview', async (reason) => {
  const f = macViewer()
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  f.onCommand((cmd) => {
    if (cmd.op === 'resolveWindow' && cmd.windowId === 'A') {
      if (reason === 'missing') f.send({ id: cmd.id, ok: true, result: { windowId: null } })
      else f.send({ id: cmd.id, ok: false, error: { code: 'native-error', message: 'Lookup failed' } })
    } else f.answer(cmd)
  })
  await f.access('X')()
  const shown = await f.until(states => states.length === 2)
  expect(shown[0]).toEqual(a)
  expect(f.warn).toHaveBeenCalledTimes(reason === 'failed' ? 1 : 0)
  expect(f.starts()).toHaveLength(2)
})

test('closing a parent during a recheck cancels the old selection and shows the child', async () => {
  const f = macViewer()
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  const held = holdLookup(f, 'A')
  await f.access('B')()
  const visible = f.until(states => states[0]?.window?.title === 'Window B')
  const command = await held
  await f.service.dismiss(a.id)
  expect(await visible).toHaveLength(1)
  f.send({ id: command.id, ok: true, result: { windowId: 'A' } })
  expect(f.warn).not.toHaveBeenCalled()
})

function useClock(): void {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  cleanup.push(async () => { vi.useRealTimers() })
}

test.each([80, 100])('a lookup delayed by %i ms uses the original operation deadline', async (delay) => {
  useClock()
  const f = fixture(1, { idleTimeoutMs: 100 }), request = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((command) => { if (command.op === 'resolveWindow') request.resolve(command); else f.answer(command) })
  await f.next()
  const finished = f.access('menu')()
  const resolving = await request.promise
  f.sessionEvent('turn/end')
  await vi.advanceTimersByTimeAsync(delay)
  f.send({ id: resolving.id, ok: true, result: { windowId: 'A' } })
  await finished
  if (delay < 100) {
    await f.state('streaming')
    await vi.advanceTimersByTimeAsync(100 - delay)
    expect(await f.next()).toEqual([])
  } else expect(f.frames.channel).not.toHaveBeenCalled()
  expect(f.timeline).toEqual(['spawn 0', 'exit 0'])
})

test('documents expire independently sixty seconds after their last overlapping operation completes', async () => {
  useClock()
  const f = fixture()
  f.onCommand((cmd) => {
    if (cmd.op === 'resolveWindow' && cmd.windowId === 'menu') f.send({ id: cmd.id, ok: true, result: { windowId: 'A' } })
    else f.answer(cmd)
  })
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  await f.access('B')()
  await f.until(states => states.length === 2 && states.every(item => item.status === 'streaming'))
  await vi.advanceTimersByTimeAsync(8000)
  const finishMenu = f.access('menu')
  await f.until(states => states[0]?.id === a.id && states[0].active)
  await f.access('A')()
  f.sessionEvent('turn/end', otherSession)
  await vi.advanceTimersByTimeAsync(52000)
  expect(await f.next()).toEqual([expect.objectContaining({ id: a.id, active: true })])
  await finishMenu()
  await vi.advanceTimersByTimeAsync(59999)
  expect(await f.next()).toEqual([expect.objectContaining({ id: a.id, active: false })])
  await vi.advanceTimersByTimeAsync(1)
  expect(await f.next()).toEqual([])
  f.sessionEvent('turn/start')
  await f.access('A')()
  expect((await f.state('streaming')).id).not.toBe(a.id)
})

/** Hold the selected document lookup until the test answers its command. */
function holdLookup(f: ReturnType<typeof fixture>, windowId: string): Promise<Record<string, unknown>> {
  const request = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((command) => {
    if (command.op === 'resolveWindow' && command.windowId === windowId) request.resolve(command)
    else f.answer(command)
  })
  return request.promise
}

test('window lookups carry the configured minimum preview size', async () => {
  const f = fixture(2, { minWindowSize: 120 })
  await f.next()
  const lookup = holdLookup(f, 'A')
  const finish = f.access('A')
  const command = await lookup
  expect(command.minWindowSize).toBe(120)
  f.answer(command)
  await finish()
})

test('a document revisited during another lookup keeps its channel until its new idle deadline', async () => {
  useClock()
  const f = fixture(2, { idleTimeoutMs: 100 })
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  await vi.advanceTimersByTimeAsync(90)
  const lookup = holdLookup(f, 'B')
  const finishB = f.access('B')
  const b = await lookup
  const finishA = f.access('A')
  await vi.advanceTimersByTimeAsync(11)
  const duringLookup = await f.next()
  // A's idle interval starts at operation completion, even though B keeps admission queued.
  const finished = finishA()
  await vi.advanceTimersByTimeAsync(50)
  f.answer(b)
  await finished
  expect(duringLookup).toContainEqual(expect.objectContaining({ id: a.id, media: a.media, active: true }))
  await vi.advanceTimersByTimeAsync(49)
  expect(await f.next()).toContainEqual(expect.objectContaining({ id: a.id, media: a.media, active: false }))
  expect(f.frames.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(f.stops().map(stop => stop.cast)).toEqual([a.id])
  await finishB()
})

test('a queued document stays older than a later revisit when the next window needs a slot', async () => {
  const f = fixture(2)
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  const lookup = holdLookup(f, 'B')
  const finishedB = f.access('B')()
  const b = await lookup
  const finishedA = f.access('A')()
  f.answer(b)
  await Promise.all([finishedB, finishedA])
  await f.until(states => states.length === 2 && states.every(state => state.status === 'streaming'))
  await f.access('C')()
  const roster = await f.until(states => states.some(state => state.window?.title === 'Window C'))
  expect(roster.map(state => state.window?.title)).toEqual(['Window A', 'Window C'])
  expect(roster[0]?.id).toBe(a.id)
})

test.each([5, 15])('a known revisit queued before turn end respects its 10 ms grace when lookup takes %i ms', async (delay) => {
  useClock()
  const f = fixture(2, { turnEndTimeoutMs: 10 })
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  const lookup = holdLookup(f, 'B')
  const finishedB = f.access('B')()
  const b = await lookup
  const finishedA = f.access('A')()
  f.sessionEvent('turn/end')
  await vi.advanceTimersByTimeAsync(delay)
  f.answer(b)
  await Promise.all([finishedB, finishedA])
  await vi.advanceTimersByTimeAsync(Math.max(0, 10 - delay))
  expect(f.stops().map(stop => stop.cast)).toEqual([a.id])
  expect(f.starts().map(start => start.windowId)).toEqual(['A', 'B'])
})

test('turn end gives every visible document a fresh ten seconds, including one near expiry and one still active', async () => {
  useClock()
  const f = fixture()
  await f.next()
  await f.access('A')()
  await f.state('streaming')
  await vi.advanceTimersByTimeAsync(59000)
  const finishB = f.access('B')
  await f.until(states => states.length === 2 && states.every(state => state.status === 'streaming'))
  f.sessionEvent('turn/end')
  await vi.advanceTimersByTimeAsync(9000)
  await finishB()
  await vi.advanceTimersByTimeAsync(999)
  expect(await f.next()).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(await f.next()).toEqual([])
  expect(f.frames.close).toHaveBeenCalledTimes(2)
})

test('a later turn end restarts the configured grace period and a new visit restores only its document’s idle timeout', async () => {
  useClock()
  const f = fixture(2, { turnEndTimeoutMs: 4000 })
  await f.next()
  const finishA = f.access('A')
  await f.access('B')()
  await f.until(states => states.length === 2 && states.every(state => state.status === 'streaming'))
  f.sessionEvent('turn/end')
  await vi.advanceTimersByTimeAsync(3000)
  f.sessionEvent('turn/end')
  await vi.advanceTimersByTimeAsync(3000)
  f.sessionEvent('turn/start')
  const finishB = f.access('B')
  expect(await f.next()).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1000)
  expect((await f.next()).map(state => [state.window?.title, state.active])).toEqual([['Window B', true]])
  await finishA()
  await finishB()
  await vi.advanceTimersByTimeAsync(59999)
  expect(await f.next()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(await f.next()).toEqual([])
})

test.each([9000, 11000])('a menu lookup from before turn end cannot renew or reopen its document after %i ms', async (delay) => {
  useClock()
  const f = fixture(1, { helperTimeoutMs: 20000 }), request = Promise.withResolvers<Record<string, unknown>>()
  await f.next()
  await f.access('A')()
  await f.state('streaming')
  f.onCommand((cmd) => { if (cmd.op === 'resolveWindow') request.resolve(cmd); else f.answer(cmd) })
  const finished = f.access('menu')()
  const lookup = await request.promise
  f.sessionEvent('turn/end')
  await vi.advanceTimersByTimeAsync(delay)
  f.send({ id: lookup.id, ok: true, result: { windowId: 'A' } })
  await finished
  if (delay < 10000) await vi.advanceTimersByTimeAsync(10000 - delay)
  expect(await f.next()).toEqual([])
  expect(f.starts()).toHaveLength(1)
})

test('a menu lookup answered after its document was dismissed does not reopen it, and neither does a later direct or menu access', async () => {
  const f = fixture(1), request = Promise.withResolvers<Record<string, unknown>>()
  await f.next()
  await f.access('A')()
  const shown = await f.state('streaming')
  f.onCommand((cmd) => { if (cmd.windowId === 'menu') request.resolve(cmd); else f.answer(cmd) })
  const finished = f.access('menu')()
  const lookup = await request.promise
  await f.service.dismiss(shown.id)
  expect(await f.next()).toEqual([])
  f.send({ id: lookup.id, ok: true, result: { windowId: 'A' } })
  await finished
  const lookupsBeforeDirect = f.commands.filter(cmd => cmd.op === 'resolveWindow').length
  await f.access('A')()
  expect(f.commands.filter(cmd => cmd.op === 'resolveWindow')).toHaveLength(lookupsBeforeDirect)
  f.onCommand((cmd) => {
    if (cmd.op === 'resolveWindow' && cmd.windowId === 'menu2') f.send({ id: cmd.id, ok: true, result: { windowId: 'A' } })
    else f.answer(cmd)
  })
  await f.access('menu2')()
  expect(f.starts()).toHaveLength(1)
  await f.access('B')()
  expect((await f.state('streaming')).window?.title).toBe('Window B')
  expect(f.starts().map(start => start.windowId)).toEqual(['A', 'B'])
})

test('closing a document and reopening it gives the new preview its own idle deadline', async () => {
  useClock()
  const f = fixture(1, { idleTimeoutMs: 100 })
  await f.next()
  await f.access('A')()
  const first = await f.state('streaming')
  await vi.advanceTimersByTimeAsync(50)
  f.send({ event: 'ended', cast: first.id, reason: 'window-closed' })
  expect(await f.next()).toEqual([])
  await f.access('A')()
  const second = await f.state('streaming')
  expect(second.id).not.toBe(first.id)
  await vi.advanceTimersByTimeAsync(99)
  expect(f.stops().map(cmd => cmd.cast)).toEqual([first.id])
  await vi.advanceTimersByTimeAsync(1)
  expect(await f.next()).toEqual([])
})

test('invalid presentation metadata reports a failed visit without opening a channel', async () => {
  const f = fixture()
  f.onCommand((command) => { f.send({ id: command.id, ok: true, result: { windowId: '' } }) })
  await f.next()
  await f.access('A')()
  expect((await f.state('failed')).failure?.detail).toContain('invalid presentation window')
  expect(f.frames.channel).not.toHaveBeenCalled()
})

test('disposing the Session’s Agent discards its pending and queued lookups', async () => {
  const f = fixture(), blocked = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((command) => { if (command.windowId === 'menu') blocked.resolve(command); else f.answer(command) })
  await f.next()
  const first = f.access('menu')(), queued = f.access('another')()
  const request = await blocked.promise
  f.ctx.emit('agent/disposed', { agent: { id: session } as Agent })
  f.send({ id: request.id, ok: false, error: { code: 'window-not-found', message: 'Closed' } })
  await Promise.all([first, queued])
  await f.access('B')()
  expect((await f.state('streaming')).window?.title).toBe('Window B')
  expect(f.commands.filter(command => command.op === 'resolveWindow').map(command => command.windowId)).toEqual(['menu', 'B'])
  expect(f.starts().map(command => command.windowId)).toEqual(['B'])
})

test.each([true, false])('a popup retry follows its owner only while its card remains open (dismissed=%s)', async (dismissed) => {
  const f = fixture(), request = Promise.withResolvers<Record<string, unknown>>()
  await f.next()
  f.onCommand((command) => { f.send({ id: command.id, ok: false, error: { code: 'permission-denied', message: 'Permission required' } }) })
  await f.access('menu')()
  const failed = await f.state('failed')
  f.onCommand((command) => { if (command.windowId === 'menu') request.resolve(command); else f.answer(command) })
  f.service.retry(failed.id)
  f.service.retry(failed.id)
  const resolving = await request.promise
  if (dismissed) await f.service.dismiss(failed.id)
  f.send({ id: resolving.id, ok: true, result: { windowId: 'A' } })
  await f.access('B')()
  const roster = await f.until(states => states.some(state => state.window?.title === 'Window B'))
  expect(roster.map(state => state.window?.title)).toEqual(dismissed ? ['Window B'] : ['Window A', 'Window B'])
})

test('a lookup releases its idle helper and reports shutdown failure without blocking the next visit', async () => {
  const f = fixture(), failure = new Error('Could not confirm helper exit')
  f.waitForExit.mockRejectedValueOnce(failure)
  f.onCommand((command) => { f.send({ id: command.id, ok: true, result: { windowId: null } }) })
  await f.next()
  await f.access('detached')()
  expect(f.warn).toHaveBeenCalledWith(failure)
  f.onCommand(f.answer)
  await f.access('A')()
  expect((await f.state('streaming')).window?.title).toBe('Window A')
})

test('names a preview after its CUA authorization', async () => {
  const f = fixture(), starting = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((command) => {
    if (command.op === 'start') starting.resolve(command)
    else f.answer(command)
  })
  expect(await f.next()).toEqual([])
  const first = f.access('42', { appName: '' })()
  const start = await starting.promise
  await f.access('42', { appName: 'Starting App' })()
  f.onCommand(f.answer)
  f.answer(start)
  await first
  expect((await f.state('streaming')).window?.appName).toBe('Starting App')
  await f.access('42', { appName: 'Renamed App' })()
  const [renamed] = await f.until(states => states[0]?.window?.appName === 'Renamed App')
  expect(renamed?.window).toEqual({ ...metadata('42'), appName: 'Renamed App' })
  expect(f.starts()).toHaveLength(1)
})

test('opens automatically with helper metadata, reuses window streams and evicts the least recently accessed idle window', async () => {
  const f = fixture(2)
  expect(await f.next()).toEqual([])
  const done = f.access('42')
  const first = await f.state('streaming')
  expect(first.window).toEqual({ ...metadata('42'), appName: 'Consented App' })
  expect(JSON.stringify(first)).not.toContain('private-')
  expect(f.starts()[0]).toEqual({ op: 'start', id: expect.any(String) as string, cast: first.id, tx: 'private-1', windowId: '42',
    frameRate: 15, resizeSettleMs: 120, connectTimeoutMs: 10000 })
  await f.access('43')()
  await vi.waitFor(() => { expect(f.starts()).toHaveLength(2) })
  await f.access('42')()
  await f.access('44')()
  await vi.waitFor(() => { expect(f.frames.close).toHaveBeenCalledWith('rx-2') })
  const snapshot = await f.next()
  expect(snapshot.map(state => state.id)).toContain(first.id)
  expect(snapshot).toHaveLength(2)
  expect(snapshot.find(state => state.id === first.id)?.active).toBe(true)
  await done()
  expect(await f.until(states => states.some(state => state.id === first.id && !state.active))).toHaveLength(2)
})

test('at capacity an idle window leaves before a busy one, and the least recently accessed leaves among equals', async () => {
  const f = fixture(2)
  await f.next()
  const evicted = () => f.stops().map(stop => f.starts().find(start => start.cast === stop.cast)?.windowId)
  const open = async (windowId: string) => {
    const finish = f.access(windowId)
    await vi.waitFor(() => { expect(f.starts().at(-1)?.windowId).toBe(windowId) })
    return finish
  }
  const finishA = await open('A')
  await (await open('B'))()
  const finishC = await open('C')
  await vi.waitFor(() => { expect(evicted()).toEqual(['B']) })
  await finishA()
  await finishC()
  const finishD = await open('D')
  await vi.waitFor(() => { expect(evicted()).toEqual(['B', 'A']) })
  f.access('C')
  await finishD()
  await open('E')
  await vi.waitFor(() => { expect(evicted()).toEqual(['B', 'A', 'D']) })
  await open('F')
  await vi.waitFor(() => { expect(evicted()).toEqual(['B', 'A', 'D', 'C']) })
  expect((await f.until(states => states.length === 2)).map(state => state.id)).toEqual(f.starts().slice(-2).map(start => start.cast))
})

test('dismissing a preview closes it even after a newer access, ignores duplicate or unknown ids and remembers the dismissal', async () => {
  const f = fixture()
  await f.next()
  await f.access('42')()
  const first = await f.state('streaming')
  const revisit = f.access('42')
  await f.until(states => states[0]?.id === first.id && states[0].active)
  await Promise.all([f.service.dismiss(first.id), f.service.dismiss(first.id)])
  await revisit()
  expect(f.stops()).toEqual([expect.objectContaining({ cast: first.id })])
  expect(await f.next()).toEqual([])
  await f.service.dismiss(first.id)
  await f.access('42')()
  expect(f.starts()).toHaveLength(1)
  await f.access('43')()
  const other = await f.state('streaming')
  await f.service.dismiss(other.id)
  expect(await f.next()).toEqual([])
  await f.access('43')()
  expect(f.starts()).toHaveLength(2)
})

test('dismissing a failed preview also suppresses that window in the Session', async () => {
  const f = fixture()
  await f.next()
  f.onCommand((command) => {
    if (command.op === 'start' && command.windowId === '42') {
      f.send({ id: command.id, ok: false, error: { code: 'permission-denied', message: 'Allow Screen Recording.' } })
    } else f.answer(command)
  })
  await f.access('42')()
  const failed = await f.state('failed')
  await f.service.dismiss(failed.id)
  expect(await f.next()).toEqual([])
  f.onCommand(f.answer)
  await f.access('42')()
  expect(f.starts()).toHaveLength(1)
})

test('dismissal is scoped per Session, closes across all viewers of that Session and clears only on plugin restart', async () => {
  const f = fixture(), preview = f.preference()
  await vi.waitFor(() => { expect(preview.registrations()).toBe(1) })
  await f.next()
  const secondViewerAbort = new AbortController()
  const secondViewer = f.service.events(session, secondViewerAbort.signal)[Symbol.asyncIterator]()
  const otherSessionAbort = new AbortController()
  const otherViewer = f.service.events(otherSession, otherSessionAbort.signal)[Symbol.asyncIterator]()
  try {
    await secondViewer.next()
    await otherViewer.next()
    await f.access('42')()
    const firstShown = await f.state('streaming')
    await vi.waitFor(async () => {
      const result = await secondViewer.next()
      expect(result.done).toBe(false)
      if (!result.done) expect(result.value[0]?.status).toBe('streaming')
    })
    await f.access('42', { sessionId: otherSession })()
    await vi.waitFor(async () => {
      const result = await otherViewer.next()
      expect(result.done).toBe(false)
      if (!result.done) expect(result.value[0]?.status).toBe('streaming')
    })
    await f.service.dismiss(firstShown.id)
    expect(await f.next()).toEqual([])
    expect((await secondViewer.next()).value).toEqual([])
    await f.access('42', { sessionId: otherSession })()
    expect(f.starts().filter(start => start.windowId === '42')).toHaveLength(3)
    f.sessionEvent('turn/end')
    f.ctx.emit('agent/disposed', { agent: { id: session } as Agent })
    preview.set(true)
    preview.set(false)
    secondViewerAbort.abort()
    await secondViewer.return?.()
    const reconnectedAbort = new AbortController()
    const reconnected = f.service.events(session, reconnectedAbort.signal)[Symbol.asyncIterator]()
    try {
      expect((await reconnected.next()).value).toEqual([])
      await f.access('42')()
      expect(f.starts().filter(start => start.windowId === '42')).toHaveLength(3)
    } finally {
      reconnectedAbort.abort()
      await reconnected.return?.()
    }
  } finally {
    secondViewerAbort.abort()
    otherSessionAbort.abort()
    await Promise.all([secondViewer.return?.(), otherViewer.return?.()])
  }
  const restarted = fixture()
  await restarted.next()
  await restarted.access('42')()
  expect((await restarted.state('streaming')).window?.title).toBe('Window 42')
})

test('a queued revisit skips lookup when its window is dismissed before admission runs', async () => {
  const f = fixture(2)
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  const lookup = holdLookup(f, 'B')
  const finishedB = f.access('B')()
  const b = await lookup
  const finishedA = f.access('A')()
  await f.service.dismiss(a.id)
  f.answer(b)
  await Promise.all([finishedB, finishedA])
  const roster = await f.until(states => states.some(state => state.window?.title === 'Window B'))
  expect(roster.map(state => state.window?.title)).toEqual(['Window B'])
  expect(f.commands.filter(cmd => cmd.op === 'resolveWindow').map(cmd => cmd.windowId)).toEqual(['A', 'B'])
})

test('disposing the Session’s Agent removes a capture while its native start is pending', async () => {
  const f = fixture(), started = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((command) => {
    if (command.op === 'start') started.resolve(command)
    else f.answer(command)
  })
  await f.next()
  const finish = f.access('42')
  const request = await started.promise
  f.ctx.emit('agent/disposed', { agent: { id: session } as Agent })
  expect(await f.next()).toEqual([])
  await finish()
  f.answer(request)
  await vi.waitFor(() => { expect(f.stops()).toEqual([expect.objectContaining({ cast: request.cast })]) })
  expect(f.frames.close).toHaveBeenCalledOnce()
})

test('only an operation on a window, in an open turn of a live Agent, opens a preview', async () => {
  const f = fixture()
  await f.next()
  const finished = Promise.resolve({})
  await f.ctx.parallel('cua/operation-submit', { sessionId: session, method: 'listApps', finished })
  await f.ctx.parallel('cua/operation-submit', { sessionId: session, method: 'listWindows', target: { appId, appName: 'App' }, finished })
  f.turn(false)
  await f.access('41')()
  f.turn(true)
  f.live.delete(session)
  await f.access('42')()
  f.live.add(session)
  await f.access('43')()
  expect((await f.state('streaming')).window?.title).toBe('Window 43')
  expect(f.commands.filter(command => command.op === 'resolveWindow').map(command => command.windowId)).toEqual(['43'])
})

test('disposing the Session’s Agent ends its captures', async () => {
  const f = fixture()
  await f.next()
  await f.access('42')()
  const shown = await f.state('streaming')
  f.ctx.emit('agent/disposed', { agent: { id: session } as Agent })
  expect(await f.next()).toEqual([])
  await vi.waitFor(() => { expect(f.stops()).toEqual([expect.objectContaining({ cast: shown.id })]) })
  expect(f.frames.close).toHaveBeenCalledExactlyOnceWith('rx-1')
})

test('accesses, turn ends and Agent disposal in another Session leave this viewer unchanged', async () => {
  const f = fixture()
  await f.next()
  await f.access('41', { sessionId: otherSession })()
  await f.access('42')()
  const shown = await f.state('streaming')
  f.sessionEvent('turn/end', otherSession)
  f.sessionEvent('turn/start')
  f.ctx.emit('agent/disposed', { agent: { id: otherSession } as Agent })
  const finish = f.access('42')
  expect(await f.until(states => states[0]?.active === true)).toEqual([{ ...shown, active: true }])
  await finish()
  expect(await f.until(states => states[0]?.active === false)).toEqual([shown])
  expect(f.starts().map(start => start.windowId)).toEqual(['42'])
  expect(f.stops()).toEqual([])
})

test('Agent disposal during channel allocation closes the late channel before starting capture and logs a failed close', async () => {
  const f = fixture(), entered = Promise.withResolvers<undefined>(), channel = Promise.withResolvers<FrameChannel>()
  const failure = new Error('Receive channel close failed')
  f.frames.channel.mockImplementationOnce(() => { entered.resolve(undefined); return channel.promise })
  f.frames.close.mockRejectedValueOnce(failure)
  await f.next()
  f.access('42')
  await entered.promise
  f.ctx.emit('agent/disposed', { agent: { id: session } as Agent })
  expect(await f.next()).toEqual([])
  channel.resolve({ tx: brandString<FrameTx>('late-tx'), rx: brandString<FrameRxId>('late-rx') })
  await vi.waitFor(() => {
    expect(f.warn).toHaveBeenCalledWith(expect.objectContaining({ message: 'Application capture shutdown failed', errors: [failure] }))
  })
  expect(f.frames.close).toHaveBeenCalledExactlyOnceWith('late-rx')
  expect(f.starts()).toEqual([])
  await vi.waitFor(() => { expect(f.timeline).toEqual(['spawn 0', 'exit 0']) })
})

test('a helper error fails its preview until the next access restarts it, and a closed source removes its card', async () => {
  const f = fixture()
  await f.next()
  await f.access('42')()
  const first = await f.state('streaming')
  f.send({ event: 'ended', cast: first.id, reason: 'error', message: 'Capture output disconnected' })
  const failed = await f.state('failed')
  expect(failed.failure).toEqual({ code: 'capture-failed', detail: 'Capture output disconnected' })
  expect(failed).not.toHaveProperty('media')
  await f.access('43')()
  const closed = (await f.until(states => states[1]?.status === 'streaming'))[1]!
  await f.access('42')()
  const restarted = await f.until(states => states[0]?.status === 'streaming')
  expect(restarted[0]?.id).not.toBe(first.id)
  expect(restarted.map(state => state.window?.title)).toEqual(['Window 42', 'Window 43'])
  f.send({ event: 'ended', cast: closed.id, reason: 'window-closed' })
  expect(await f.next()).toEqual([restarted[0]])
})

test('helper notifications resize the matching preview, ignore unknown captures and report unexplained failures', async () => {
  const f = fixture()
  await f.next()
  await f.access('42')()
  const shown = await f.state('streaming')
  f.send({ event: 'ended', cast: 'unknown', reason: 'window-closed' })
  f.send({ event: 'resized', cast: shown.id, width: 1024, height: 768 })
  const [resized] = await f.until(states => states[0]?.window?.width === 1024)
  expect(resized?.window).toEqual({ ...metadata('42'), appName: 'Consented App', width: 1024, height: 768 })
  f.send({ event: 'ended', cast: shown.id, reason: 'error' })
  expect((await f.state('failed')).failure).toEqual({ code: 'capture-failed', detail: 'Application capture failed.' })
})

test('a resize that reaches a dismissed capture while it drains does not republish the roster', async () => {
  const f = fixture(), stopping = Promise.withResolvers<Record<string, unknown>>()
  await f.next()
  await f.access('42')()
  const shown = await f.state('streaming')
  f.onCommand((command) => {
    if (command.op === 'stop') stopping.resolve(command)
    else f.answer(command)
  })
  const dismissed = f.service.dismiss(shown.id)
  expect(await f.next()).toEqual([])
  const stop = await stopping.promise
  f.onCommand(f.answer)
  f.send({ event: 'resized', cast: shown.id, width: 1024, height: 768 })
  f.answer(stop)
  await dismissed
  // A republished roster would resolve this read before the next access.
  const next = f.next()
  f.access('43')
  expect(await next).toEqual([expect.objectContaining({ status: 'starting' })])
})

test('a start result without valid window metadata fails the preview and stops its producer', async () => {
  const f = fixture()
  f.onCommand((command) => {
    if (command.op === 'start') f.send({ id: command.id, ok: true, result: { ...metadata(command.windowId), width: 0 } })
    else f.answer(command)
  })
  await f.next()
  await f.access('42')()
  const failed = await f.state('failed')
  expect(failed.failure).toEqual({ code: 'capture-failed', detail: 'Application capture helper returned invalid window metadata.' })
  expect(failed.window).toBeUndefined()
  expect(f.warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'capture-failed' }))
  expect(f.stops()).toEqual([expect.objectContaining({ cast: failed.id })])
  expect(f.frames.close).toHaveBeenCalledExactlyOnceWith('rx-1')
})

test('start failures before the native request report a classified reason in the preview', async () => {
  const f = fixture()
  await f.next()
  vi.mocked(existsSync).mockReturnValue(false)
  await f.access('41')()
  await f.until(states => states[0]?.status === 'failed')
  vi.mocked(existsSync).mockReturnValue(true)
  f.frames.channel.mockRejectedValueOnce('unavailable')
  await f.access('42')()
  await f.until(states => states[1]?.status === 'failed')
  f.ctx.set('frameForwarding', undefined)
  await f.access('43')()
  const failed = await f.until(states => states[2]?.status === 'failed')
  expect(failed.map(state => state.failure)).toEqual([
    { code: 'capture-unavailable', detail: 'The application capture helper has not been built.' },
    { code: 'capture-failed', detail: 'unavailable' },
    { code: 'capture-unavailable', detail: 'Desktop frame forwarding was unloaded.' }])
  expect(f.frames.close).not.toHaveBeenCalled()
  expect(f.starts()).toEqual([])
})

test('a helper refusal is classified by its code and retry restarts the capture', async () => {
  const f = fixture()
  await f.next()
  f.onCommand((command) => {
    if (command.op === 'start' && command.windowId === '42') f.send({ id: command.id, ok: false, error: { code: 'permission-denied', message: 'Allow Screen Recording.' } })
    else f.answer(command)
  })
  await f.access('42')()
  const failed = await f.state('failed')
  expect(failed.failure).toEqual({ code: 'screen-recording-required', detail: 'Allow Screen Recording.' })
  f.onCommand(f.answer)
  // An unknown capture id changes nothing.
  f.service.retry(brandString<AppCastId>('unknown'))
  expect(f.starts()).toHaveLength(1)
  f.service.retry(failed.id)
  const [streaming] = await f.until(states => states[0]?.status === 'streaming')
  expect(streaming?.window?.title).toBe('Window 42')
  // A healthy capture ignores a retry.
  f.service.retry(streaming!.id)
  expect(f.starts()).toHaveLength(2)
})

test.each(['before', 'after'] as const)('a failure %s the operation finishes stays actionable through a slow retry', async (order) => {
  useClock()
  const f = fixture(1, { idleTimeoutMs: 100, turnEndTimeoutMs: 100 })
  await f.next()
  const finish = f.access('A')
  const shown = await f.state('streaming')
  if (order === 'after') await finish()
  f.send({ event: 'ended', cast: shown.id, reason: 'error', message: 'Capture stopped' })
  const failed = await f.state('failed')
  if (order === 'before') await finish()
  f.sessionEvent('turn/end')
  await vi.advanceTimersByTimeAsync(250)
  const lookup = Promise.withResolvers<Record<string, unknown>>()
  const start = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((cmd) => {
    if (cmd.op === 'resolveWindow') lookup.resolve(cmd)
    else if (cmd.op === 'start') start.resolve(cmd)
    else f.answer(cmd)
  })
  f.service.retry(failed.id)
  const resolving = await lookup.promise
  await vi.advanceTimersByTimeAsync(250)
  f.answer(resolving)
  const starting = await start.promise
  f.sessionEvent('turn/end')
  f.onCommand(f.answer)
  await f.access('A')()
  await vi.advanceTimersByTimeAsync(250)
  f.answer(starting)
  const recovered = await f.state('streaming')
  expect(recovered.active).toBe(false)
  expect(recovered.media?.rx).not.toBe(shown.media?.rx)
  await vi.advanceTimersByTimeAsync(99)
  expect(f.stops().map(cmd => cmd.cast)).toEqual([shown.id])
  await vi.advanceTimersByTimeAsync(1)
  expect(await f.next()).toEqual([])
})

test('a window that closes during lookup or start leaves the roster without a failure card', async () => {
  const f = fixture(1)
  await f.next()
  f.onCommand((cmd) => {
    if (cmd.windowId === 'gone') f.send({ id: cmd.id, ok: false, error: { code: 'window-not-found', message: 'Gone' } })
    else if (cmd.op === 'start') f.send({ id: cmd.id, ok: false, error: { code: 'permission-denied', message: 'Grant required' } })
    else f.answer(cmd)
  })
  await f.access('gone')()
  expect(f.frames.channel).not.toHaveBeenCalled()
  await f.access('A')()
  const failed = await f.state('failed')
  f.onCommand((cmd) => {
    if (cmd.op === 'stop') f.answer(cmd)
    else f.send({ id: cmd.id, ok: false, error: { code: 'window-not-found', message: 'Gone' } })
  })
  f.service.retry(failed.id)
  expect(await f.until(states => states.length === 0)).toEqual([])
  f.onCommand((cmd) => {
    if (cmd.op === 'start') f.send({ id: cmd.id, ok: false, error: { code: 'window-not-found', message: 'Gone' } })
    else f.answer(cmd)
  })
  await f.access('B')()
  expect(await f.until(states => states.length === 0)).toEqual([])
  expect(f.frames.close).toHaveBeenCalledTimes(2)
})

test.each([['win32', 'dsh-app-cast-helper.exe'], ['darwin', 'dsh-app-cast-helper']] as const)(
  'a %s Host starts the helper executable built for its platform', async (platform, executable) => {
    const f = fixture()
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
    await f.next()
    try {
      Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
      await f.access('42')()
      await f.state('streaming')
    } finally { Object.defineProperty(process, 'platform', descriptor) }
    const path = fileURLToPath(new URL(`../native/bin/${platform}-${process.arch}/${executable}`, import.meta.url))
    expect(f.specs).toEqual([{ argv: [path], cwd: dirname(path), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }, graceMs: 10_000 }])
  })

test('falls back to the bundled Windows provider helper path when no local app-cast build exists', async () => {
  const bundled = fileURLToPath(new URL('../../cua-windows/native/bin/win-x64/dsh-app-cast-helper.exe', import.meta.url))
  const f = fixture()
  f.ctx.provide('cuaAppCastHelperPath', bundled)
  vi.mocked(existsSync).mockImplementation(candidate => candidate === bundled)
  await f.next()
  await f.access('42')()
  await f.state('streaming')
  expect(f.specs).toEqual([{ argv: [bundled], cwd: dirname(bundled), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }, graceMs: 10_000 }])
  vi.mocked(existsSync).mockReturnValue(false)
  const missing = fixture()
  missing.ctx.provide('cuaAppCastHelperPath', bundled)
  await missing.next()
  await missing.access('43')()
  const [failed] = await missing.until(states => states[0]?.status === 'failed')
  expect(failed?.failure?.code).toBe('capture-unavailable')
})

test('the Computer Use helper starts the capture helper as its companion over a socket the Host listens on', async () => {
  const f = fixture()
  vi.mocked(existsSync).mockReturnValue(false)
  f.launcher()
  await f.next()
  await f.access('42')()
  const shown = await f.state('streaming')
  expect(f.launches.map(({ kind }) => kind)).toEqual(['app-cast'])
  expect(f.launches[0]?.socket).toMatch(/dsh-app-cast-[0-9a-f]{12}(?:\.sock)?$/u)
  expect(f.spawned).toEqual([])
  expect(f.holds[0]?.aborted).toBe(false)
  await f.service.dismiss(shown.id)
  // Ending the companion's input ends it; its exit releases the hold on the Computer Use helper.
  await vi.waitFor(() => { expect(f.holds[0]?.aborted).toBe(true) })
  expect(f.timeline).toEqual(['spawn 0', 'exit 0'])
  expect(f.stops()).toEqual([expect.objectContaining({ cast: shown.id })])
})

test('a refused companion start fails the preview with the helper\'s reason', async () => {
  const f = fixture()
  f.launcher(Object.assign(new Error('Companion executable is not signed by this application\'s team'), { code: 'COMPANION_REJECTED' }))
  await f.next()
  await f.access('42')()
  const [failed] = await f.until(states => states[0]?.status === 'failed')
  expect(failed?.failure).toEqual({ code: 'capture-failed',
    detail: 'Application capture helper could not start: Companion executable is not signed by this application\'s team' })
  expect(f.holds[0]?.aborted).toBe(true)
  expect(f.frames.channel).not.toHaveBeenCalled()
})

test('a producer connection timeout closes only its own preview channel', async () => {
  useClock()
  const f = fixture()
  await f.next()
  const finishA = f.access('A')
  const a = await f.state('streaming')
  const start = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((command) => {
    if (command.op === 'start' && command.windowId === 'B') start.resolve(command)
    else f.answer(command)
  })
  const finishB = f.access('B')
  const b = await start.promise
  expect(b.connectTimeoutMs).toBe(10_000)
  // The SDK checks its deadline on its poll cycle and the error still has to reach the Host.
  await vi.advanceTimersByTimeAsync(10_050)
  f.send({ id: b.id, ok: false, error: { code: 'native-error', message: 'Producer connection timed out.' } })
  const failed = await f.state('failed')
  expect(failed.id).toBe(b.cast)
  expect(failed.failure?.detail).toBe('Producer connection timed out.')
  expect(f.frames.close.mock.calls).toEqual([['rx-2']])
  f.send({ event: 'resized', cast: a.id, width: 901, height: 601 })
  const roster = await f.until(states => states.some(row => row.id === a.id && row.window?.width === 901))
  expect(roster.find(row => row.id === a.id)?.status).toBe('streaming')
  expect(f.timeline).toEqual(['spawn 0'])
  await finishA()
  await finishB()
})

test('a helper exit fails its previews and the next access starts another helper', async () => {
  const f = fixture()
  await f.next()
  await f.access('42')()
  await f.state('streaming')
  f.exits[0]!()
  await f.state('failed')
  await f.access('43')()
  const states = await f.until(values => values[1]?.status === 'streaming')
  expect(states.map(state => state.status)).toEqual(['failed', 'streaming'])
  expect(f.timeline).toEqual(['spawn 0', 'exit 0', 'spawn 1'])
})

test('a capture that starts while the idle helper shuts down waits for its exit and starts another helper', async () => {
  const f = fixture()
  await f.next()
  await f.access('42')()
  const first = await f.state('streaming')
  const shutdown = Promise.withResolvers<undefined>()
  f.delayShutdown(() => shutdown.promise)
  const dismissed = f.service.dismiss(first.id)
  await vi.waitFor(() => { expect(f.stops()).toHaveLength(1) })
  const pending = f.access('43')()
  expect(f.timeline).toEqual(['spawn 0'])
  shutdown.resolve(undefined)
  await pending
  expect((await f.state('streaming')).window?.title).toBe('Window 43')
  expect(f.timeline).toEqual(['spawn 0', 'exit 0', 'spawn 1'])
  await dismissed
})

test('a failed channel close is logged and replaces the shared helper, failing the previews it served', async () => {
  const f = fixture()
  const failure = new Error('Receive channel close failed')
  f.frames.close.mockRejectedValueOnce(failure)
  await f.next()
  await f.access('42')()
  await f.access('43')()
  const [dismissed] = await f.until(states => states.length === 2 && states.every(state => state.status === 'streaming'))
  await f.service.dismiss(dismissed!.id)
  expect(f.warn).toHaveBeenCalledWith(failure)
  expect(f.warn).toHaveBeenCalledWith(expect.objectContaining({ message: 'Application capture shutdown failed', errors: [failure] }))
  expect((await f.until(states => states[0]?.status === 'failed')).map(state => state.window?.title)).toEqual(['Window 43'])
  expect(f.timeline).toEqual(['spawn 0', 'exit 0'])
})

test('each viewer releases only its own streams', async () => {
  const f = fixture()
  await f.next()
  const second = f.service.events(session, new AbortController().signal)[Symbol.asyncIterator]()
  try {
    await second.next()
    f.access('42')
    await vi.waitFor(() => { expect(f.starts()).toHaveLength(2) })
    await second.return?.()
    expect(f.frames.close).toHaveBeenCalledTimes(1)
    expect((await f.state('streaming')).window?.title).toBe('Window 42')
  } finally { await second.return?.() }
})

test('disposing the plugin ends live captures and the viewer stream, and later accesses start nothing', async () => {
  const f = fixture()
  await f.next()
  await f.access('42')()
  const shown = await f.state('streaming')
  await f.ctx.fiber.dispose()
  expect(f.stops()).toEqual([expect.objectContaining({ cast: shown.id })])
  expect(f.frames.close).toHaveBeenCalledExactlyOnceWith('rx-1')
  expect(await f.events.next()).toEqual({ done: true, value: undefined })
  f.access('43')
  expect(f.starts()).toHaveLength(1)
})

test('the Computer Use preference closes live previews and starts none until it clears', async () => {
  const f = fixture(), preview = f.preference()
  await vi.waitFor(() => { expect(preview.registrations()).toBe(1) })
  await f.next()
  await f.access('A')()
  const shown = await f.state('streaming')
  preview.set(true)
  expect(await f.until(states => states.length === 0)).toEqual([])
  await vi.waitFor(() => { expect(f.stops()).toEqual([expect.objectContaining({ cast: shown.id })]) })
  await f.access('A')()
  await f.access('B')()
  expect(f.starts()).toHaveLength(1)
  preview.set(false)
  await f.access('B')()
  expect((await f.state('streaming')).window?.title).toBe('Window B')
  expect(f.starts().map(command => command.windowId)).toEqual(['A', 'B'])
})

test('a preference set at load starts no preview, and withdrawing the preference service allows previews again', async () => {
  const f = fixture(), preview = f.preference(true)
  await f.next()
  await f.access('A')()
  expect(f.starts()).toEqual([])
  preview.withdraw()
  await vi.waitFor(() => { expect(preview.registrations()).toBe(0) })
  expect(preview.listeners()).toBe(0)
  await f.access('A')()
  await f.state('streaming')
  expect(f.starts()).toHaveLength(1)
})

test('disposing the plugin withdraws its preview declaration and its preference listener', async () => {
  const f = fixture(), preview = f.preference()
  await vi.waitFor(() => { expect([preview.registrations(), preview.listeners()]).toEqual([1, 1]) })
  await f.ctx.fiber.dispose()
  expect([preview.registrations(), preview.listeners()]).toEqual([0, 0])
})

test('the Loader composition rejects unsupported display before starting a helper', async () => {
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  ctx.baseUrl = new URL('./fixtures/', import.meta.url).href
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, 'app-cast': AppCast })
  const spawn = vi.fn<SubprocessRuntime['spawn']>()
  ctx.provide('subprocess', { spawn } as Pick<SubprocessRuntime, 'spawn'> as SubprocessRuntime)
  ctx.provide('agents', {} as Context['agents'])
  await ctx.loader.create({ name: 'cordis:include', config: { path: new URL('./fixtures/cordis.yml', import.meta.url).href } })
  await ctx.loader.await()
  const service = Reflect.get(ctx, 'appCast') as AppCast
  expect(service?.config.frameRate).toBe(24)
  await expect(service.events(session, new AbortController().signal)[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'capture-unavailable' })
  expect(spawn).not.toHaveBeenCalled()
})

test('a slow presentation lookup fails only its own preview and its late reply leaves the active document streaming', async () => {
  useClock()
  const f = fixture(3, { helperTimeoutMs: 200 })
  await f.next()
  await f.access('A')()
  const a = await f.state('streaming')
  const pending = Promise.withResolvers<Record<string, unknown>>()
  f.onCommand((command) => {
    if (command.op === 'resolveWindow' && command.windowId === 'B') pending.resolve(command)
    else f.answer(command)
  })
  const finish = f.access('B')()
  const lookup = await pending.promise
  await vi.advanceTimersByTimeAsync(200)
  await finish
  const roster = await f.until(states => states.some(state => state.failure?.code === 'capture-failed'))
  expect(roster[0]).toMatchObject({ id: a.id, status: 'streaming', media: a.media })
  f.answer(lookup)
  await f.access('C')()
  await f.until(states => states[2]?.status === 'streaming')
  expect(f.frames.close).not.toHaveBeenCalled()
  expect(f.spawned).toHaveLength(1)
})

test('companion EOF fails the active preview and a retry starts a replacement', async () => {
  const f = fixture()
  f.launcher()
  await f.next()
  await f.access('A')()
  await f.state('streaming')
  f.exits[0]!()
  const failed = await f.state('failed')
  expect(f.holds[0]?.aborted).toBe(true)
  expect(failed.media).toBeUndefined()
  f.service.retry(failed.id)
  await f.state('streaming')
  expect(f.launches).toHaveLength(2)
})

test('a lookup of a disposed Agent cannot open a window from a concurrent native reply', async () => {
  const f = fixture()
  await f.next()
  f.onCommand((command) => {
    f.answer(command)
    f.ctx.emit('agent/disposed', { agent: { id: session } as Agent })
  })
  await f.access('A')()
  expect(f.frames.channel).not.toHaveBeenCalled()
})

test('closing the viewer cancels an unanswered lookup', async () => {
  const f = fixture(), started = Promise.withResolvers<undefined>()
  await f.next()
  f.onCommand(() => { started.resolve(undefined) })
  const visit = f.access('A')()
  await started.promise
  await f.events.return?.()
  await visit
  expect(f.frames.channel).not.toHaveBeenCalled()
  expect(f.timeline).toEqual(['spawn 0', 'exit 0'])
})

test('an unexpected exit reports a failed helper shutdown', async () => {
  const f = fixture()
  await f.next()
  await f.access('A')()
  await f.state('streaming')
  const failure = new Error('could not confirm exit')
  f.waitForExit.mockRejectedValueOnce(failure)
  f.exits[0]!()
  await f.state('failed')
  expect(f.warn).toHaveBeenCalledWith(failure)
})
