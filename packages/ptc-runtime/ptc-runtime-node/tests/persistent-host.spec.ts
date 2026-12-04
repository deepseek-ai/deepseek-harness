import { PROGRAM_PROTOCOL_VERSION } from '../src/protocol.ts'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { PtcBindingFunction, PtcRunRequest } from '@deepseek-ai/dsh-ptc-runtime'
import type { Config } from '../src/index.ts'
import { mountRuntime } from './setup.ts'
import { fakeChild, NO_INITIAL_FRAME } from './fake-child.ts'
import { encodePtcJsonWire } from '../src/json-wire.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

const request: PtcRunRequest = { program: '1', bindings: [], stateOwner: {} }
/** Both retained REPL evaluators: Node's REPL and the scoped REPL. */
const repls = [
  { executionMode: 'persistent-in-memory', replScoped: false },
  { executionMode: 'persistent-in-memory', replScoped: true },
] as const satisfies Config[]
const modes = [{ executionMode: 'per-call' }, ...repls] as const satisfies Config[]

async function mount(config: Config) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const { runtime, fiber } = await mountRuntime(ctx, config)
  return { ctx, fiber, runtime, ...fakeChild(ctx, runtime, request) }
}

function call(id = 1, args: unknown = encodePtcJsonWire(null)) { return { t: 'q', i: String(id), m: 'invoke', a: ['tools', 'test', args] } }
const bound: PtcRunRequest = { ...request, bindings: [{ global: 'tools', functions: { test: async () => 42 } }] }

it.each(modes)('cancels a $executionMode call when its Session policy changes before process launch with scoped REPL $replScoped', async (config) => {
  const { executionMode } = config
  const h = await mount(config)
  const session = await createLiveSession(h.ctx, { id: brandString<SessionId>('policy-admission') })
  const policy = h.ctx.sandboxPolicy.resolve({ session })
  expect(policy.mode).toBe('danger-full-access')
  h.receive((message) => {
    if (typeof message !== 'object' || message === null || !('t' in message)) return
    const done = { value: encodePtcJsonWire(1) }
    if ('m' in message && message.m === 'run') h.complete(done)
  })

  const pending = h.start({
    program: executionMode === 'per-call' ? 'return 1' : '1',
    bindings: [],
    stateOwner: {},
    sandboxPolicy: policy,
  })
  setSandboxMode(session, 'read-only')

  const result = await pending
  expect(h.ctx.sandboxPolicy.resolve({ session }).mode).toBe('read-only')
  expect(result).toMatchObject({ error: { kind: 'abort' } })
  expect(h.spawn).not.toHaveBeenCalled()
})

it.each(modes)('keeps an approved wider $executionMode call when the standing mode is unchanged with scoped REPL $replScoped', async (config) => {
  const { executionMode } = config
  const h = await mount(config)
  const session = await createLiveSession(h.ctx, { id: brandString<SessionId>('temporary-admission') })
  setSandboxMode(session, 'read-only')
  const standing = h.ctx.sandboxPolicy.resolve({ session })
  h.receive((message) => {
    if (typeof message !== 'object' || message === null || !('t' in message)) return
    const done = { value: encodePtcJsonWire(1) }
    if ('m' in message && message.m === 'run') h.complete(done)
  })
  const pending = h.start({
    program: executionMode === 'per-call' ? 'return 1' : '1',
    bindings: [],
    sandboxPolicy: { ...standing, mode: 'danger-full-access' },
  })
  setSandboxMode(session, 'read-only')
  expect(await pending).toMatchObject({ value: 1, sandbox: { mode: 'danger-full-access' } })
  expect(h.spawn).toHaveBeenCalledOnce()
  expect(h.ctx.sandboxPolicy.resolve({ session }).mode).toBe('read-only')
})

it.each(modes)('keeps a $executionMode call canceled when policy changes back during earlier cleanup with scoped REPL $replScoped', async (config) => {
  const h = await mount(config)
  const session = await createLiveSession(h.ctx, { id: brandString<SessionId>('waiting-admission') })
  const booted = Promise.withResolvers<undefined>()
  const cleaning = Promise.withResolvers<undefined>()
  const cleanup = Promise.withResolvers<boolean>()
  h.receive((message) => {
    if (typeof message === 'object' && message !== null && 'm' in message
      && message.m === 'run') booted.resolve(undefined)
  })
  h.waitForExit.mockImplementation(() => { cleaning.resolve(undefined); return cleanup.promise })
  const first = h.start({ ...request, sandboxPolicy: h.ctx.sandboxPolicy.resolve({ session }) })
  let waiting: ReturnType<typeof h.start> | undefined
  try {
    await booted.promise
    setSandboxMode(session, 'read-only')
    await cleaning.promise
    waiting = h.start({ ...request, stateOwner: {}, sandboxPolicy: h.ctx.sandboxPolicy.resolve({ session }) }, NO_INITIAL_FRAME)
    setSandboxMode(session, 'danger-full-access')
    setSandboxMode(session, 'read-only')
    expect(h.spawn).toHaveBeenCalledOnce()
    cleanup.resolve(true)
    expect((await first).error?.kind).toBe('abort')
    expect((await waiting).error?.kind).toBe('abort')
    expect(h.spawn).toHaveBeenCalledOnce()
  } finally {
    cleanup.resolve(true)
    await first
    await waiting
  }
})

it.each(modes)('rejects admission when $executionMode with scoped REPL $replScoped unloads during earlier policy cleanup', async (config) => {
  const { executionMode } = config
  const h = await mount(config)
  const session = await createLiveSession(h.ctx, { id: brandString<SessionId>('unloading-admission') })
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  h.onBoot(() => {
    if (executionMode === 'persistent-in-memory') h.complete({})
    entered.resolve()
  })
  const first = h.start({ ...request, sandboxPolicy: h.ctx.sandboxPolicy.resolve({ session }) })
  await entered.promise
  if (executionMode === 'persistent-in-memory') await first
  const cleaning = Promise.withResolvers<undefined>()
  const cleanup = Promise.withResolvers<boolean>()
  h.waitForExit.mockImplementation(() => { cleaning.resolve(undefined); return cleanup.promise })
  setSandboxMode(session, 'read-only')
  await cleaning.promise
  const pending = h.runtime.run(h.runtime.resolve({
    ...request, stateOwner: {}, sandboxPolicy: h.ctx.sandboxPolicy.resolve({ session }),
  }))
  const prefix = executionMode === 'per-call' ? 'ptc-runtime-node' : 'persistent PTC'
  const rejected = expect(pending).rejects.toThrow(`${prefix}: run after disposal`)
  const closing = h.fiber.dispose()
  try {
    await vi.waitFor(() => {
      expect(() => h.runtime.resolve(request)).toThrow(`${prefix}: resolve after disposal`)
    })
    expect(h.spawn).toHaveBeenCalledOnce()
    cleanup.resolve(true)
    await rejected
    await closing
    expect(h.ctx.get('ptcRuntime')).toBeUndefined()
    expect(h.spawn).toHaveBeenCalledOnce()
  } finally {
    cleanup.resolve(true)
    await Promise.allSettled([first, pending, rejected, closing])
  }
})

describe.each(repls)('retained REPL with scoped REPL $replScoped', (repl) => {
  const setup = (config: Config = {}) => mount({ ...repl, ...config })

  it('requires Host acceptance before a newly initialized environment can succeed', async () => {
    const h = await setup()
    onTestFinished(h.runtime.registerEnvironmentInitializer(''))
    h.onBoot(() => { h.complete({ value: encodePtcJsonWire(42) }) })
    const result = await h.start()
    expect(result.error?.kind).toBe('protocol')
    expect(result.error?.message).toContain('without Host acceptance')
    expect(h.terminate).toHaveBeenCalledOnce()
    expect(h.waitForExit).toHaveBeenCalledOnce()
  })

  it.each([false, true])('rejects unsolicited initialization acceptance with readiness %s', async (ready) => {
    const h = await setup()
    const acknowledgement = { t: 'q', i: 'initialized', m: 'initialized', a: [] }
    h.onBoot(() => { h.emit(acknowledgement) })
    const result = ready ? await h.start() : await h.start(request, acknowledgement)
    expect(result.error?.kind).toBe('protocol')
    expect(result.error?.message).toContain('unexpected environment initialization')
  })

  it('keeps failed initializer removal closed until cleanup is retried', async () => {
    const h = await setup()
    const remove = h.runtime.registerEnvironmentInitializer('')
    onTestFinished(remove)
    h.receive((message) => {
      if (typeof message !== 'object' || message === null) return
      if ('m' in message && message.m === 'run') h.emit({ t: 'q', i: 'initialized', m: 'initialized', a: [] })
      else if ('t' in message && message.t === 's' && 'i' in message && message.i === 'initialized') h.complete({})
    })
    expect((await h.start()).error).toBeUndefined()
    const failure = new Error('initializer cleanup failed')
    h.waitForExit.mockRejectedValue(failure)
    try {
      await expect(remove()).rejects.toBe(failure)
      await expect(h.runtime.run(h.runtime.resolve(request))).rejects.toThrow('cleanup is incomplete')
      h.waitForExit.mockResolvedValue(true)
      await remove()
      await remove()
      expect(h.waitForExit).toHaveBeenCalledTimes(2)
    } finally { h.waitForExit.mockResolvedValue(true); await remove() }
  })

  it('rejects registration once a run is admitted, before process readiness', async () => {
    const h = await setup()
    h.onBoot(() => { h.complete({}) })
    const pending = h.start()
    expect(() => h.runtime.registerEnvironmentInitializer('')).toThrow('before the first run')
    expect((await pending).error).toBeUndefined()
  })

  it('waits for canceled startup when an initializer is removed', async () => {
    const h = await setup()
    const remove = h.runtime.registerEnvironmentInitializer('')
    onTestFinished(remove)
    const entered: PromiseWithResolvers<void> = Promise.withResolvers()
    const lookup = Promise.withResolvers<string>()
    h.resolveExecutable.mockImplementation(() => { entered.resolve(); return lookup.promise })
    const pending = h.start(request, NO_INITIAL_FRAME)
    await entered.promise
    let removed = false
    const closing = remove().then(() => { removed = true })
    try {
      await setImmediate()
      expect(removed).toBe(false)
      expect(h.spawn).not.toHaveBeenCalled()
      lookup.resolve(process.execPath)
      await closing
      expect((await pending).error?.kind).toBe('abort')
      expect(h.spawn).not.toHaveBeenCalled()
    } finally { lookup.resolve(process.execPath); await closing; await pending }
  })

  describe('persistent PTC host protocol', () => {
    it.each([
      null,
      { t: 'q', m: 'log', a: [1] },
      call(1, 'not a wire value'),
    ])('rejects invalid process traffic %j', async (raw) => {
      const h = await setup()
      h.onBoot(() => { h.emit(raw) })
      expect((await h.start(bound)).error?.kind).toBe('protocol')
      expect(h.terminate).toHaveBeenCalledTimes(1)
      expect(h.waitForExit).toHaveBeenCalledTimes(1)
    })

    it.each([{ outputTruncated: 'yes' }, { error: { kind: 'other', message: '' } }, { error: { kind: 'exception', message: 1 } }])('rejects malformed results %j', async (raw) => {
      const h = await setup()
      h.onBoot(() => { h.complete(raw) })
      expect((await h.start()).error?.kind).toBe('protocol')
    })

    it('requires the readiness handshake and all requested pipes', async () => {
      const h = await setup()
      expect((await h.start(request, null)).error?.kind).toBe('protocol')
      const missing = await setup()
      missing.spawn.mockReturnValue({ ...missing.handle, control: undefined })
      expect((await missing.start(request, NO_INITIAL_FRAME)).error?.message).toContain('did not supply')
    })

    it.each(['exception', 'invalid-output', 'output-limit'])('accepts a terminal %s failure', async (kind) => {
      const h = await setup()
      h.onBoot(() => { h.complete({ error: { kind, message: 'example' } }) })
      expect((await h.start()).error?.kind).toBe(kind)
    })

    it('rejects lossy terminal values and bounds complete results', async () => {
      const h = await setup()
      h.onBoot(() => { h.complete({ value: 'bad' }) })
      expect((await h.start()).error?.kind).toBe('invalid-output')
      const limited = await setup({ maxOutputBytes: 30 })
      limited.onBoot(() => { limited.emit({ t: 'q', m: 'log', a: ['x'.repeat(100)] }); limited.complete({ value: encodePtcJsonWire(42) }) })
      expect(await limited.start()).toMatchObject({ value: 42, outputTruncated: true })
    })

    it.each([undefined, encodePtcJsonWire(42), 'invalid wire'])('preserves a reported truncation flag with completion %j', async (value) => {
      const h = await setup()
      h.onBoot(() => { h.complete({ value, outputTruncated: true }) })
      const result = await h.start()
      expect(result.outputTruncated).toBe(true)
      expect(result.error?.kind).toBe(value === 'invalid wire' ? 'invalid-output' : undefined)
      expect(result.value).toBe(Array.isArray(value) ? 42 : undefined)
    })

    it('returns current binding successes, exceptions and unavailable bindings', async () => {
      const cases: Record<string, PtcBindingFunction>[] = [
        { test: async () => 42 }, { test: async () => { throw new Error('denied') } },
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Host bindings may reject with a non-Error value.
        { test: () => Promise.reject('denied') }, {},
      ]
      for (const functions of cases) {
        const h = await setup()
        h.receive((raw) => {
          const message = raw as Record<string, unknown>
          if (message.m === 'run') h.emit(call())
          else if (message.t === 's') h.complete({ value: encodePtcJsonWire(message.e === undefined) })
        })
        const result = await h.start({ ...request, bindings: [{ global: 'tools', functions }] })
        expect(result.error).toBeUndefined()
        const reply = h.messages.find(raw => (raw as { t: string }).t === 's') as { e?: { message: string } }
        expect(result.value).toBe(reply.e === undefined)
        if (reply.e) expect(reply.e.message).toMatch(/denied|unavailable/)
      }
    })

    it('bounds outstanding binding calls and drops replies after a run ends', async () => {
      const h = await setup({ maxPendingCalls: 1 })
      const pending = Promise.withResolvers<null>()
      h.onBoot(() => { h.emit(call()); h.emit(call(2)) })
      try {
        expect((await h.start({ ...request, bindings: [{ global: 'tools', functions: { test: () => pending.promise } }] })).error?.kind).toBe('protocol')
      } finally { pending.resolve(null) }
      await setImmediate()
      expect(h.messages.some(raw => (raw as { t: string }).t === 's')).toBe(false)
    })

    it('cleans up after launch failure and cancellation during executable resolution', async () => {
      const h = await setup()
      h.resolveExecutable.mockRejectedValue('missing executable')
      expect((await h.start(request, NO_INITIAL_FRAME)).error?.message).toContain('missing executable')
      const waiting = await setup()
      const ready = Promise.withResolvers<string>()
      waiting.resolveExecutable.mockImplementation(() => ready.promise)
      const controller = new AbortController()
      const result = waiting.start({ ...request, signal: controller.signal }, NO_INITIAL_FRAME)
      controller.abort()
      ready.resolve(process.execPath)
      expect((await result).error?.kind).toBe('abort')
      expect(waiting.spawn).not.toHaveBeenCalled()
    })

    it('captures active native output and ignores output while idle', async () => {
      const h = await setup()
      h.onBoot(() => {
        h.stdout.write('stdout')
        h.stderr.write('stderr')
        h.complete({})
      })
      expect(await h.start()).toMatchObject({ output: [{ type: 'text', text: 'stdout' }, { type: 'text', text: 'stderr' }] })
      h.stdout.write('idle stdout')
      h.stderr.write('idle stderr')
      h.onBoot(() => { h.complete({}) })
      expect(await h.start(request, NO_INITIAL_FRAME)).toMatchObject({ output: [] })
      expect(h.terminate).not.toHaveBeenCalled()
    })

    it('preserves retained resources and the failure kind when a diagnostic is truncated', async () => {
      const h = await setup({ maxOutputBytes: 100 })
      h.onBoot(() => { h.complete({ error: { kind: 'exception', message: 'x'.repeat(1000) } }) })
      const result = await h.start()
      expect(result.error?.kind).toBe('exception')
      expect(result.outputTruncated).toBe(true)
      expect(result.error?.message).toBe('x'.repeat(96))
      expect(h.terminate).not.toHaveBeenCalled()
    })

    it('keeps the completion when tagged output overflows beside a terminal frame', async () => {
      const h = await setup({ maxOutputBytes: 100 })
      h.onBoot(() => {
        h.complete({ value: encodePtcJsonWire(42) })
        queueMicrotask(() => { h.emit({ t: 'q', m: 'log', a: ['x'.repeat(1000)] }) })
      })
      expect(await h.start()).toMatchObject({ value: 42, outputTruncated: true })
      await setImmediate()
      expect(h.terminate).not.toHaveBeenCalled()
    })

    it('reports the exit result when the control pipe ends beside process completion', async () => {
      const h = await setup()
      h.onBoot(() => {
        h.stdout.end()
        h.stderr.end('fatal output')
        h.direct.resolve({ exitCode: 7, signal: null })
        h.control.push(null)
      })
      const result = await h.start()
      expect(result.error?.kind).toBe('worker-exit')
      expect(result.error?.message).toContain('7')
      expect(result.error?.message).toContain('fatal output')
    })

    it.each(['resolve', 'reject'] as const)('suppresses a late binding %s during the next evaluation', async (outcome) => {
      const h = await setup({ maxMessageBytes: 1024 })
      const release = Promise.withResolvers<string>()
      onTestFinished(() => { release.resolve('') })
      const slow = { ...request, bindings: [{ global: 'tools', functions: { test: () => release.promise } }] }
      h.onBoot(() => { h.emit(call()); h.complete({}) })
      expect((await h.start(slow)).error).toBeUndefined()
      const booted = Promise.withResolvers<undefined>()
      h.onBoot(() => { booted.resolve(undefined) })
      const next = h.start(slow, NO_INITIAL_FRAME)
      await booted.promise
      if (outcome === 'resolve') release.resolve('x'.repeat(2000))
      else release.reject(new Error('x'.repeat(2000)))
      await setImmediate()
      h.complete({ value: encodePtcJsonWire(2) })
      expect(await next).toMatchObject({ value: 2 })
      expect(h.messages).toContainEqual({ t: 's', i: '1', e: { message: 'PTC evaluation ended before the binding completed' } })
    })

    it('terminates the process when the control pipe fails during an evaluation', async () => {
      const h = await setup()
      h.onBoot(() => { h.control.emit('error', new Error('control transport failed')) })
      expect((await h.start()).error?.kind).toBe('worker-exit')
      expect(h.terminate).toHaveBeenCalled()
    })

    it('terminates when a binding result exceeds the control write budget', async () => {
      const h = await setup({ maxMessageBytes: 1024 })
      h.onBoot(() => { h.emit(call()) })
      const result = await h.start({ ...request, bindings: [{ global: 'tools', functions: { test: async () => 'x'.repeat(2000) } }] })
      expect(result.error?.kind).toBe('protocol')
      expect(result.error?.message).toContain('control output exceeds')
      expect(h.terminate).toHaveBeenCalledTimes(1)
    })

    it.each(['exit', 'abort', 'cleanup'] as const)('does not dispatch to an exited idle process during %s handling', async (outcome) => {
      const h = await setup()
      h.onBoot(() => { h.complete({}) })
      await h.start()
      h.onBoot(() => { h.stdout.end(); h.stderr.end() })
      h.direct.resolve({ exitCode: 9, signal: null })
      await Promise.resolve()
      const controller = new AbortController()
      if (outcome === 'abort') controller.abort()
      if (outcome === 'cleanup') h.waitForExit.mockRejectedValue(new Error('exit cleanup failed'))
      const result = await h.runtime.run(h.runtime.resolve({ ...request, program: '2', signal: controller.signal }))
      expect(result.error?.kind).toBe(outcome === 'abort' ? 'abort' : 'worker-exit')
      expect(result.error?.message).toContain(outcome === 'abort' ? 'execution canceled' : outcome === 'cleanup' ? 'exit cleanup failed' : 'exited (9, signal null)')
      expect(h.messages).toHaveLength(1)
      expect(h.messages[0]).toMatchObject({ t: 'q', m: 'run' })
      expect(h.spawn).toHaveBeenCalledTimes(1)
      expect(h.terminate).toHaveBeenCalledTimes(1)
      expect(h.waitForExit).toHaveBeenCalledTimes(1)
    })

    it('reports stream errors and process failures without retaining state', async () => {
      for (const action of ['stream', 'exit', 'rejection'] as const) {
        const h = await setup()
        h.onBoot(() => {
          if (action === 'stream') h.stderr.emit('error', new Error('pipe failed'))
          else if (action === 'exit') { h.stdout.end(); h.stderr.end(); h.direct.resolve({ exitCode: 7, signal: null }) }
          else h.direct.reject(new Error('process failed'))
        })
        const result = await h.start()
        expect(result.error?.kind).toBe('worker-exit')
        expect(result.output.filter(block => block.type === 'text').map(block => block.text)).toEqual([])
      }
    })

    it('reports failed managed cleanup and waits for both exit and pipe drain', async () => {
      const h = await setup()
      h.waitForExit.mockRejectedValue(new Error('cleanup failed'))
      h.onBoot(() => { h.emit({ t: 'q', m: 'log', a: [42] }) })
      expect((await h.start()).error?.message).toContain('cleanup failed')
    })

    it.each([38, 4])('preserves the exception kind when parse diagnostics exceed %s bytes', async (maxOutputBytes) => {
      const h = await setup({ maxOutputBytes })
      h.onBoot(() => { h.complete({}) })
      await h.start()
      const result = await h.runtime.run(h.runtime.resolve({ ...request, program: 'return 1' }))
      expect(result.error?.kind).toBe('exception')
      expect(result.outputTruncated).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(result.error?.message)) + 2).toBeLessThanOrEqual(maxOutputBytes)
      expect(h.terminate).not.toHaveBeenCalled()
      expect(h.waitForExit).not.toHaveBeenCalled()
    })

    it('rejects invalid resolved inputs and deployment bounds', async () => {
      const h = await setup()
      expect(h.runtime.executionInstructions).toContain('Variables, functions, and imported modules remain in memory')
      await expect(h.runtime.run({ ...request, cwd: '.', timeoutMs: null })).rejects.toThrow('resolved sandbox policy')
      await expect(h.runtime.run({ ...h.runtime.resolve(request), timeoutMs: Infinity })).rejects.toThrow('resolved cwd and timeout')
      for (const config of [
        { timeoutMs: 0 }, { maxMessageBytes: 1.5 }, { maxOutputBytes: 3 }, { graceMs: 2_147_483_648 },
        { launch: { kind: 'node-script', executable: '' } },
        { launch: { kind: 'node-script', executable: process.execPath, bootstrapPath: 'relative' } },
      ] satisfies Config[]) {
        await expect(setup(config)).rejects.toThrow('ptc-runtime-node')
      }
    })

    it('waits for another environment to stop before reporting a failed cleanup', async () => {
      const h = await setup()
      h.onBoot(() => { h.complete({}) })
      await h.start()
      const entered: PromiseWithResolvers<void> = Promise.withResolvers()
      const release: PromiseWithResolvers<string> = Promise.withResolvers()
      h.resolveExecutable.mockImplementationOnce(() => { entered.resolve(); return release.promise })
      const pending = h.runtime.run(h.runtime.resolve({ ...request, stateOwner: {} }))
      await entered.promise
      const failure = new Error('first environment cleanup failed')
      h.waitForExit.mockRejectedValue(failure)
      const reported = vi.spyOn(h.fiber.ctx.logger, 'error').mockImplementation(() => {})
      let closed = false
      const closing = h.fiber.dispose().then(() => { closed = true })
      try {
        await setImmediate()
        expect(closed).toBe(false)
        expect(reported).not.toHaveBeenCalled()
        release.resolve(process.execPath)
        expect((await pending).error?.kind).toBe('abort')
        await closing
        expect(closed).toBe(true)
        expect(reported).toHaveBeenCalledWith(failure)
        expect(h.spawn).toHaveBeenCalledTimes(1)
      } finally {
        release.resolve(process.execPath)
        await Promise.allSettled([pending, closing])
        reported.mockRestore()
      }
    })
  })

  it('rejects corrupt framed traffic before it reaches the evaluator', async () => {
    const h = await setup()
    h.onBoot(() => { h.control.emit('data', Buffer.from([255, 10])) })
    expect((await h.start()).error?.kind).toBe('protocol')
  })

  it.each([
    { t: 'q', m: 'log', a: ['late'] },
    { t: 'q', m: 'outputLimit', a: [] },
    call(),
  ])('discards unsolicited idle traffic %j and awaits the retained process exit', async (raw) => {
    const h = await setup()
    h.onBoot(() => { h.complete({}) })
    expect((await h.start()).error).toBeUndefined()
    h.emit(raw)
    await h.direct.promise
    expect(h.terminate).toHaveBeenCalledTimes(1)
  })

  it.each(['owner release', 'provider unload'])('keeps idle-crash cleanup tracked through %s', async (action) => {
    const h = await setup()
    const cleanup = Promise.withResolvers<true>()
    const stopped = Promise.withResolvers<boolean>()
    h.waitForExit.mockImplementation(async () => { cleanup.resolve(true); return stopped.promise })
    h.onBoot(() => { h.complete({}) })
    let closing: Promise<void> | undefined
    try {
      await h.start()
      h.stdout.end()
      h.stderr.end()
      h.direct.resolve({ exitCode: 9, signal: null })
      await cleanup.promise
      await expect(h.runtime.run(h.runtime.resolve(request))).rejects.toThrow('cleanup is incomplete')
      expect(h.spawn).toHaveBeenCalledTimes(1)
      let disposed = false
      closing = (action === 'owner release' ? Promise.all([h.runtime.release(request.stateOwner!), h.runtime.release(request.stateOwner!)]) : h.fiber.dispose()).then(() => { disposed = true })
      await setImmediate()
      expect(disposed).toBe(false)
      if (action === 'owner release') await expect(h.runtime.run(h.runtime.resolve(request))).rejects.toThrow('cleanup is incomplete')
      stopped.resolve(true)
      await closing
      expect(disposed).toBe(true)
    } finally { stopped.resolve(true); await closing }
  })

  it('logs unexpected idle readiness and its failed cleanup', async () => {
    const h = await setup()
    const reported = vi.spyOn(h.fiber.ctx.logger, 'warn').mockImplementation(() => {})
    try {
      h.onBoot(() => { h.complete({}) })
      await h.start()
      h.waitForExit.mockRejectedValueOnce(new Error('idle cleanup failed'))
      h.emit({ t: 'q', m: 'ready', a: [PROGRAM_PROTOCOL_VERSION] })
      await vi.waitFor(() => { expect(reported).toHaveBeenCalledTimes(2) })
      expect(reported.mock.calls).toEqual([['duplicate program readiness'], ['idle cleanup failed']])
    } finally { reported.mockRestore() }
  })

  it('does not log a launch failure after cancellation closed the environment', async () => {
    const h = await setup()
    const entered = Promise.withResolvers<undefined>()
    const lookup = Promise.withResolvers<string>()
    h.resolveExecutable.mockImplementation(() => { entered.resolve(undefined); return lookup.promise })
    const reported = vi.spyOn(h.fiber.ctx.logger, 'warn').mockImplementation(() => {})
    try {
      const controller = new AbortController()
      const result = h.start({ ...request, signal: controller.signal }, NO_INITIAL_FRAME)
      await entered.promise
      controller.abort()
      lookup.reject(new Error('lookup aborted'))
      expect((await result).error?.kind).toBe('abort')
      expect(reported).not.toHaveBeenCalled()
    } finally { reported.mockRestore() }
  })

  it('ignores late output-stream errors after owner release', async () => {
    const h = await setup()
    const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
    try {
      h.onBoot(() => { h.complete({}) })
      await h.start()
      await h.runtime.release(request.stateOwner!)
      h.stderr.emit('error', new Error('pipe closed after release'))
      expect(warn).not.toHaveBeenCalled()
      expect(h.terminate).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })

  it('reports the lost owner and logs the bounded stderr tail after an idle process failure', async () => {
    const h = await setup({ maxOutputBytes: 100 })
    const lost = vi.fn()
    h.ctx.on('ptc-runtime/state-lost', ({ owner }) => { lost(owner) })
    const reported = vi.spyOn(h.fiber.ctx.logger, 'warn').mockImplementation(() => {})
    try {
      h.onBoot(() => { h.complete({}) })
      await h.start()
      h.stdout.end()
      h.stderr.end('x'.repeat(200) + 'idle fatal diagnostic')
      h.direct.resolve({ exitCode: 9, signal: null })
      await vi.waitFor(() => { expect(reported).toHaveBeenCalledOnce() })
      expect(reported).toHaveBeenCalledWith(`Node process exited (9, signal null): ${'x'.repeat(79)}idle fatal diagnostic`)
      await h.runtime.release(request.stateOwner!)
      expect(lost).toHaveBeenCalledExactlyOnceWith(request.stateOwner)
    } finally { reported.mockRestore() }
  })

  it('retries process observation before releasing an owner after cleanup fails', async () => {
    const h = await setup()
    const lost = vi.fn()
    h.ctx.on('ptc-runtime/state-lost', ({ owner }) => { lost(owner) })
    h.onBoot(() => { h.complete({}) })
    await h.start()
    const failure = new Error('release cleanup failed')
    h.waitForExit.mockRejectedValue(failure)
    await expect(h.runtime.release(request.stateOwner!)).rejects.toBe(failure)
    const reported = vi.spyOn(h.fiber.ctx.logger, 'error').mockImplementation(() => {})
    try {
      await expect(h.runtime.run(h.runtime.resolve(request))).rejects.toThrow('cleanup is incomplete')
      h.waitForExit.mockResolvedValue(true)
      await h.runtime.release(request.stateOwner!)
      await h.fiber.dispose()
      expect(reported).not.toHaveBeenCalled()
      expect(lost).toHaveBeenCalledExactlyOnceWith(request.stateOwner)
      expect(h.waitForExit).toHaveBeenCalledTimes(2)
    } finally { reported.mockRestore() }
  })

  it.each([true, false])('classifies confined process spawn failure with runner evidence %s', async (runnerFailure) => {
    const h = await setup()
    const runner = '/missing-ptc-sandbox-runner'
    const confine = vi.spyOn(h.ctx.sandbox, 'confine').mockResolvedValue({
      argv: [runner], enforcement: 'partial', denialSignatures: [], runnerFailureRules: [],
    })
    h.spawn.mockImplementation(() => {
      throw Object.assign(new Error('spawn failed'), { code: 'ENOENT', path: runnerFailure ? runner : '/other', syscall: `spawn ${runner}` })
    })
    try {
      const result = await h.start({ ...request, sandboxPolicy: { mode: 'read-only', workspaceRoot: process.cwd() } }, NO_INITIAL_FRAME)
      expect(result.error?.kind).toBe(runnerFailure ? 'sandbox-unavailable' : 'worker-exit')
      expect(result.sandbox?.enforcement).toBe('partial')
    } finally { confine.mockRestore() }
  })

  it('reports a sandbox runner refusal before the REPL is ready', async () => {
    const h = await setup()
    const confine = vi.spyOn(h.ctx.sandbox, 'confine').mockResolvedValue({
      argv: ['sandbox-runner'], enforcement: 'full', denialSignatures: [],
      runnerFailureRules: [{ allowedExitCodes: [127], fatalSignatures: ['sandbox runner rejected'] }],
    })
    const pending = h.start({ ...request, sandboxPolicy: { mode: 'read-only', workspaceRoot: process.cwd() } }, NO_INITIAL_FRAME)
    try {
      await vi.waitFor(() => { expect(h.spawn).toHaveBeenCalledOnce() })
      h.stdout.end()
      h.stderr.end('sandbox runner rejected the file policy')
      h.direct.resolve({ exitCode: 127, signal: null })
      const result = await pending
      expect(result.error?.kind).toBe('sandbox-unavailable')
      expect(result.sandbox).toEqual({ mode: 'read-only', denied: false, enforcement: 'full' })
    } finally { h.direct.resolve({ exitCode: 127, signal: null }); await pending; confine.mockRestore() }
  })

  it('releases a confirmed exited process even when its output pipe did not drain', async () => {
    const h = await setup()
    h.onBoot(() => { h.complete({}) })
    await h.start()
    h.stdout.destroy()
    const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
    try {
      await expect(h.runtime.release(request.stateOwner!)).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith('Node process exited but its output did not drain cleanly')
      await expect(h.runtime.release(request.stateOwner!)).resolves.toBeUndefined()
    } finally { warn.mockRestore() }
  })

  it('preserves logs in a result-level failure when temporary process pipes do not drain', async () => {
    const h = await setup()
    h.onBoot(() => {
      h.emit({ t: 'q', m: 'log', a: ['captured before cleanup'] })
      h.complete({ value: encodePtcJsonWire(42) })
      h.stdout.destroy()
    })
    const result = await h.start({ program: '1', bindings: [] })
    expect(result.output.filter(block => block.type === 'text').map(block => block.text)).toEqual(['captured before cleanup'])
    expect(result.error).toEqual({ kind: 'worker-exit', message: 'managed process exited but its output did not drain cleanly' })
  })
})
