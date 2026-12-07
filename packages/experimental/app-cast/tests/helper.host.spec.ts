/** Native helper process lifecycle over a scripted process handle and a fake clock. */
import { once } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { SubprocessHandle, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Helper } from '../src/host/helper.ts'

type HelperEvent = Parameters<ConstructorParameters<typeof Helper>[2]>[0]
type HelperFixture = ReturnType<typeof spawnHelper>

/** Readiness, command and shutdown deadline of every helper in this file. */
const timeout = 1_000
const ready = { event: 'ready', protocol: 1 }

const cleanup: Array<() => Promise<void>> = []
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(async () => {
  try {
    for (const dispose of cleanup.splice(0).reverse()) await dispose()
    // A settled helper leaves no readiness, command or shutdown deadline armed.
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

/** Fields of the failure that the helper raises for one native outcome. */
function nativeFailure(message: string, code = 'native-error') {
  return { name: 'RemoteError', code: 'appCast/native', message, details: { code } }
}

/** Deviations of the scripted helper process from a well-behaved one. */
interface Script {
  /** Spawn without an input pipe. */
  stdin?: false
  /** Spawn without an output pipe. */
  stdout?: false
  /** Keep running after the input pipe ends, until terminated. */
  ignoreEnd?: true
  /** Failure that the input pipe reports for every write. */
  writeError?: Error
}

/** Construct a Helper over a scripted process whose pipes, exit and managed range the test drives. */
function spawnHelper(script: Script = {}) {
  const done = Promise.withResolvers<SubprocessOutcome>()
  const range = Promise.withResolvers<boolean>()
  const exit = (): void => {
    done.resolve({ exitCode: 0, signal: null })
    range.resolve(true)
  }
  const terminate = vi.fn(exit)
  const input: string[] = []
  let write = Promise.withResolvers<Record<string, unknown>>()
  const stdin = script.stdin === false ? undefined : new Writable({
    write(chunk: Buffer, _encoding, callback) {
      input.push(chunk.toString())
      write.resolve(JSON.parse(chunk.toString()) as Record<string, unknown>)
      write = Promise.withResolvers()
      callback(script.writeError)
    },
    final(callback) {
      if (!script.ignoreEnd) exit()
      callback()
    },
  })
  const stdout = script.stdout === false ? undefined : new PassThrough()
  const handle: SubprocessHandle = { stdin, stdout, stderr: undefined, control: undefined, collected: {}, done: done.promise, terminate,
    waitForExit: () => range.promise }
  const events: HelperEvent[] = []
  const exited = vi.fn()
  const helper = new Helper(handle, timeout, (event) => { events.push(event) }, exited)
  cleanup.push(async () => {
    const closed = helper.close()
    exit()
    await Promise.allSettled([closed])
    stdout?.destroy()
    stdin?.destroy()
  })
  /** Write raw helper output; resolves once the Helper's earlier-registered data listener has consumed the chunk. */
  async function emit(chunk: string | Buffer): Promise<void> {
    const consumed = once(stdout!, 'data')
    stdout!.write(chunk)
    await consumed
  }
  return { helper, terminate, exited, events, input, done, range, exit, stdin, stdout, emit,
    /** Resolves with the next command written to the input pipe; take it before issuing that command. */
    written: () => write.promise,
    send: (message: object) => emit(`${JSON.stringify(message)}\n`) }
}

/** A helper whose process has completed the ready handshake. */
async function readyHelper(script?: Script): Promise<HelperFixture> {
  const f = spawnHelper(script)
  await f.send(ready)
  return f
}

/** Issue a command and wait until the helper has written it; `failed` settles once the command rejects with `message`. */
async function inFlight(f: HelperFixture, message: string): Promise<{ failed: Promise<void> }> {
  const written = f.written()
  const failed = expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure(message))
  await written
  return { failed }
}

test('sends commands once ready and settles each one from the reply that carries its id', async () => {
  const f = spawnHelper()
  const startWritten = f.written()
  const start = f.helper.request({ op: 'start', cast: 'cast-1' })
  await f.send(ready)
  const startCommand = await startWritten
  const stopWritten = f.written()
  const stop = f.helper.request({ op: 'stop', cast: 'cast-2' })
  const stopCommand = await stopWritten
  expect(startCommand).toEqual({ op: 'start', cast: 'cast-1', id: expect.any(String) as string })
  expect(stopCommand).toEqual({ op: 'stop', cast: 'cast-2', id: expect.any(String) as string })
  expect(stopCommand.id).not.toBe(startCommand.id)
  expect(f.input).toEqual([`${JSON.stringify(startCommand)}\n`, `${JSON.stringify(stopCommand)}\n`])
  // The handshake cleared the readiness deadline; each command in flight holds its own.
  expect(vi.getTimerCount()).toBe(2)
  const stopped = expect(stop).rejects.toMatchObject(nativeFailure('Window cast-2 is gone', 'window-not-found'))
  await f.send({ id: stopCommand.id, ok: false, error: { code: 'window-not-found', message: 'Window cast-2 is gone' } })
  await stopped
  const window = { appName: 'Fixture', title: 'Window', width: 800, height: 600 }
  await f.send({ id: startCommand.id, ok: true, result: window })
  await expect(start).resolves.toEqual(window)
  expect(vi.getTimerCount()).toBe(0)
  expect(f.exited).not.toHaveBeenCalled()
})

test('forwards capture notifications in order and reassembles lines split across chunks and UTF-8 sequences', async () => {
  const f = await readyHelper()
  const ended = { event: 'ended', cast: '窗口', reason: 'error', message: 'Capture output disconnected' }
  const resized = { event: 'resized', cast: '窗口', width: 1024, height: 768 }
  const output = Buffer.from(`${JSON.stringify(ended)}\n${JSON.stringify(resized)}\n`)
  const split = output.indexOf('窗') + 1
  await f.emit(output.subarray(0, split))
  expect(f.events).toEqual([])
  await f.emit(output.subarray(split))
  expect(f.events).toEqual([ended, resized])
  expect(f.exited).not.toHaveBeenCalled()
})

test.each<[string, Script]>([
  ['silent output', {}],
  ['no output pipe', { stdout: false }],
])('a helper with %s fails at the readiness deadline', async (_label, script) => {
  const f = spawnHelper(script)
  const failed = expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper did not become ready.'))
  vi.advanceTimersByTime(timeout - 1)
  expect(f.exited).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(f.exited).toHaveBeenCalledOnce()
  expect(f.terminate).toHaveBeenCalledOnce()
  await failed
  expect(f.input).toEqual([])
})

test.each<[string, object]>([
  ['a capture notification', { event: 'ended', cast: 'cast-1', reason: 'stopped' }],
  ['a command reply', { id: 'early', ok: true, result: {} }],
])('%s before the ready handshake fails the helper', async (_label, message) => {
  const f = spawnHelper()
  const failed = expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper handshake failed.'))
  await f.send(message)
  await failed
  expect(f.exited).toHaveBeenCalledOnce()
  expect(f.terminate).toHaveBeenCalledOnce()
  expect(f.events).toEqual([])
  expect(f.input).toEqual([])
})

test('a repeated ready handshake fails the helper and its commands in flight', async () => {
  const f = await readyHelper()
  const { failed } = await inFlight(f, 'Application capture helper repeated its handshake.')
  await f.send(ready)
  await failed
  expect(f.exited).toHaveBeenCalledOnce()
  expect(f.terminate).toHaveBeenCalledOnce()
})

test.each([
  ['malformed JSON', 'not json\n'],
  ['a message outside the protocol', `${JSON.stringify({ event: 'ready', protocol: 2 })}\n`],
])('%s fails the helper and its commands in flight', async (_label, output) => {
  const f = await readyHelper()
  const { failed } = await inFlight(f, 'Application capture helper sent an invalid response.')
  await f.emit(output)
  await failed
  expect(f.exited).toHaveBeenCalledOnce()
})

test('a response that grows past 64 KiB before its line break fails the helper', async () => {
  const f = await readyHelper()
  const { failed } = await inFlight(f, 'Application capture response is too large.')
  const head = '{"id":"'
  await f.emit(head + 'x'.repeat(64 * 1024 - head.length))
  expect(f.exited).not.toHaveBeenCalled()
  await f.emit('x')
  expect(f.exited).toHaveBeenCalledOnce()
  await failed
})

test('a reply to an unknown request fails the helper and its commands in flight', async () => {
  const f = await readyHelper()
  const { failed } = await inFlight(f, 'Application capture helper returned an unknown request.')
  await f.send({ id: 'unknown', ok: true, result: {} })
  await failed
  expect(f.exited).toHaveBeenCalledOnce()
})

test.each([
  ['an output', 'stdout', 'Application capture helper output failed.'],
  ['an input', 'stdin', 'Application capture helper input failed.'],
] as const)('%s pipe error fails the helper and its commands in flight', async (_label, pipe, message) => {
  const f = await readyHelper()
  const { failed } = await inFlight(f, message)
  f[pipe]!.destroy(new Error('Broken pipe'))
  await failed
  expect(f.exited).toHaveBeenCalledOnce()
  expect(f.terminate).toHaveBeenCalledOnce()
})

test('a failed command write fails the helper once, including the input pipe error that follows it', async () => {
  const f = await readyHelper({ writeError: new Error('Broken pipe') })
  const errored = once(f.stdin!, 'error')
  const { failed } = await inFlight(f, 'Application capture command failed.')
  await failed
  await errored
  expect(f.exited).toHaveBeenCalledOnce()
  expect(f.terminate).toHaveBeenCalledOnce()
})

test('a helper exit fails its commands in flight, ignores later output and refuses new commands', async () => {
  const f = await readyHelper()
  const { failed } = await inFlight(f, 'Application capture helper exited.')
  f.exit()
  await failed
  expect(f.exited).toHaveBeenCalledOnce()
  await f.send({ event: 'ended', cast: 'cast-1', reason: 'window-closed' })
  expect(f.events).toEqual([])
  await expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper is closed.'))
  expect(f.input).toHaveLength(1)
  await f.helper.close()
  expect(f.exited).toHaveBeenCalledOnce()
})

test.each([new Error('spawn ENOENT'), 'spawn ENOENT'])('a helper that cannot start fails the commands that wait for its readiness (%s)', async (cause) => {
  const f = spawnHelper()
  const failed = expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper could not start: spawn ENOENT'))
  f.done.reject(cause)
  await failed
  expect(f.exited).toHaveBeenCalledOnce()
  // The failure cleared the readiness deadline.
  expect(vi.getTimerCount()).toBe(0)
})

test('a command without a reply fails the helper at the command deadline', async () => {
  const f = await readyHelper()
  const { failed } = await inFlight(f, 'Application capture command timed out.')
  vi.advanceTimersByTime(timeout - 1)
  expect(f.exited).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(f.exited).toHaveBeenCalledOnce()
  expect(f.terminate).toHaveBeenCalledOnce()
  await failed
})

test('an unresponsive start exhausts both the producer connection budget and the helper response grace', async () => {
  const f = await readyHelper()
  const connectTimeoutMs = 2_147_483_646
  const written = f.written()
  const failed = expect(f.helper.request({ op: 'start', connectTimeoutMs })).rejects.toMatchObject(
    nativeFailure('Application capture command timed out.'))
  await written
  vi.advanceTimersByTime(connectTimeoutMs)
  vi.advanceTimersByTime(timeout - 1)
  expect(f.terminate).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  await failed
  expect(f.terminate).toHaveBeenCalledOnce()
})

test('a helper without an input pipe refuses commands, keeps forwarding notifications and is terminated on close', async () => {
  const f = await readyHelper({ stdin: false })
  await expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper input is unavailable.'))
  const resized = { event: 'resized', cast: 'cast-1', width: 640, height: 480 }
  await f.send(resized)
  expect(f.events).toEqual([resized])
  expect(f.exited).not.toHaveBeenCalled()
  const closed = f.helper.close()
  vi.advanceTimersByTime(timeout)
  expect(f.terminate).toHaveBeenCalledOnce()
  await closed
  expect(f.exited).toHaveBeenCalledOnce()
})

test('close ends the input pipe, settles once the helper exits, and repeated closes share that completion', async () => {
  const f = await readyHelper()
  const closed = f.helper.close()
  expect(f.helper.close()).toBe(closed)
  expect(f.stdin!.writableEnded).toBe(true)
  await closed
  expect(f.exited).toHaveBeenCalledOnce()
  await expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper is closed.'))
  expect(f.input).toEqual([])
})

test('close terminates a helper that outlives its input at the shutdown deadline and refuses commands meanwhile', async () => {
  const f = await readyHelper({ ignoreEnd: true })
  const closed = f.helper.close()
  await expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper is closed.'))
  vi.advanceTimersByTime(timeout - 1)
  expect(f.terminate).not.toHaveBeenCalled()
  expect(f.exited).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(f.terminate).toHaveBeenCalledOnce()
  await closed
  expect(f.exited).toHaveBeenCalledOnce()
  expect(f.input).toEqual([])
})

test('close rejects when the managed range cannot be observed and still refuses later commands', async () => {
  const f = await readyHelper({ ignoreEnd: true })
  const closed = f.helper.close()
  const unobservable = new Error('Managed range is no longer observable')
  f.range.reject(unobservable)
  await expect(closed).rejects.toBe(unobservable)
  expect(f.exited).toHaveBeenCalledOnce()
  await expect(f.helper.request({ op: 'list' })).rejects.toMatchObject(nativeFailure('Application capture helper is closed.'))
})

test('counts UTF-8 bytes per control line when a read coalesces or splits messages', async () => {
  const f = await readyHelper()
  const event = { event: 'resized', cast: 'preview', width: 320, height: 240 }
  const line = JSON.stringify(event) + '\n'
  await f.emit(line.repeat(2048))
  expect(f.events).toHaveLength(2048)
  expect(f.exited).not.toHaveBeenCalled()
  await f.emit(Buffer.from('窗'.repeat(22000)))
  expect(f.terminate).toHaveBeenCalledOnce()
})

test.each(['timeout', 'abort'])('a lookup %s accepts its late reply while sibling commands remain usable', async (cause) => {
  const f = await readyHelper(), controller = new AbortController()
  const sent = f.written()
  const lookup = f.helper.request({ op: 'resolveWindow' }, controller.signal)
  const { id } = await sent
  const failure = expect(lookup).rejects.toThrow(cause === 'abort' ? 'revoked' : 'timed out')
  if (cause === 'abort') controller.abort(new Error('revoked'))
  else await vi.advanceTimersByTimeAsync(timeout)
  await failure
  await f.send({ id, ok: true, result: { windowId: 'old' } })
  const next = f.written()
  const live = f.helper.request({ op: 'stop' })
  await f.send({ id: (await next).id, ok: true, result: {} })
  await expect(live).resolves.toEqual({})
  expect(f.terminate).not.toHaveBeenCalled()
})
