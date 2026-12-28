/** Fiber tasks and execution signals (vendor U7, cordiverse/cordis#441). */
import { Context, CordisError, FiberState } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fiberTaskFoo: { value: number }
    fiberTaskBar: { run(): Promise<void> }
  }
}

const event = Symbol('fiber-task')

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

function sleep(ms = 0) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

describe('Cordis fiber tasks', () => {
  it('runs the disposers after the tasks settle', async () => {
    const ctx = root()
    const gate = Promise.withResolvers<undefined>()
    const timeline: string[] = []
    const fiber = ctx.inject(['fiberTaskFoo'], (ctx) => {
      ctx.effect(() => () => timeline.push('disposed'))
    })
    ctx.provide('fiberTaskFoo', { value: 1 })
    await fiber
    const task = fiber.task(async () => {
      await gate.promise
      timeline.push(`task: ${fiber.ctx.fiberTaskFoo.value}`)
    })
    const disposing = fiber.dispose()
    await sleep()
    expect(timeline).toEqual([])
    gate.resolve(undefined)
    await Promise.all([task, disposing])
    expect(timeline).toEqual(['task: 1', 'disposed'])
  })

  it('withdraws a required service after the tasks of a dependent settle', async () => {
    const ctx = root()
    const gate = Promise.withResolvers<undefined>()
    const timeline: string[] = []
    const provider = ctx.plugin((ctx) => {
      ctx.provide('fiberTaskBar', {
        async run() {
          await gate.promise
          timeline.push('run')
        },
      })
      ctx.effect(() => () => timeline.push('provider disposed'))
    })
    await provider
    const consumer = ctx.inject(['fiberTaskBar'], () => {})
    await consumer
    const task = consumer.task(() => consumer.ctx.fiberTaskBar.run())
    const disposing = provider.dispose()
    await sleep()
    expect(timeline).toEqual([])
    gate.resolve(undefined)
    await Promise.all([task, disposing])
    expect(timeline).toEqual(['run', 'provider disposed'])
  })

  it('aborts the signal after the fiber stops running', async () => {
    const ctx = root()
    const timeline: string[] = []
    const fiber = ctx.plugin((ctx) => {
      ctx.effect(() => () => timeline.push('disposed'))
    })
    await fiber
    const signal = fiber.signal
    expect(signal.aborted).toBe(false)
    let state: FiberState | undefined
    let error: unknown
    let called = false
    signal.addEventListener('abort', () => {
      timeline.push('aborted')
      state = fiber.state
      try {
        void fiber.task(() => called = true)
      } catch (reason) {
        error = reason
      }
    })
    await fiber.restart()
    await fiber
    expect(signal.aborted).toBe(true)
    expect(timeline).toEqual(['aborted', 'disposed'])
    expect(state).toBe(FiberState.UNLOADING)
    expect(error).toBeInstanceOf(CordisError)
    expect((error as CordisError).code).toBe('INACTIVE_EFFECT')
    expect(called).toBe(false)
    const next = fiber.signal
    expect(next).not.toBe(signal)
    expect(next.aborted).toBe(false)
  })

  it('allows abort listeners to restart the fiber', async () => {
    const ctx = root()
    let count = 0
    const fiber = ctx.plugin(() => {
      count++
    })
    await fiber
    fiber.signal.addEventListener('abort', () => { void fiber.restart() })
    await fiber.restart()
    await fiber
    expect(fiber.state).toBe(FiberState.ACTIVE)
    expect(count).toBe(2)
  })

  it('allows abort listeners to dispose the fiber', async () => {
    const ctx = root()
    const fiber = ctx.plugin(() => {})
    await fiber
    fiber.signal.addEventListener('abort', () => { void fiber.dispose() })
    await fiber.restart()
    await sleep()
    await fiber
    expect(fiber.state).toBe(FiberState.DISPOSED)
  })

  it('keeps the signal during an in-place update', async () => {
    const ctx = root()
    const fiber = ctx.plugin((ctx, _config: { value: number }) => {
      ctx.on('internal/update', () => {})
    }, { value: 1 })
    await fiber
    const signal = fiber.signal
    await fiber.update({ value: 2 })
    expect(fiber.signal).toBe(signal)
    expect(signal.aborted).toBe(false)
  })

  it('rejects tasks once the fiber stops running', async () => {
    const ctx = root()
    const gate = Promise.withResolvers<undefined>()
    const errors: unknown[] = []
    let called = false
    const fiber = ctx.plugin((ctx) => {
      ctx.on(event as never, () => {
        try {
          void ctx.fiber.task(() => called = true)
        } catch (error) {
          errors.push(error)
        }
      })
    })
    await fiber
    void fiber.task(() => gate.promise)
    const disposing = fiber.dispose()
    // The listener is still registered while unloading waits for the task.
    ctx.emit(event as never)
    expect(errors).toHaveLength(1)
    expect((errors[0] as CordisError).code).toBe('INACTIVE_EFFECT')
    expect(called).toBe(false)
    expect(fiber.signal.aborted).toBe(true)
    gate.resolve(undefined)
    await disposing
    expect(() => fiber.task(() => {})).toThrow(CordisError)
    expect(fiber.signal.aborted).toBe(true)
  })

  it('waits for a task whose callback starts unloading synchronously', async () => {
    const ctx = root()
    const gate = Promise.withResolvers<undefined>()
    const timeline: string[] = []
    const fiber = ctx.plugin((ctx) => {
      ctx.effect(() => () => timeline.push('disposed'))
    })
    await fiber
    let disposing: Promise<void> | undefined
    const task = fiber.task(() => {
      disposing = fiber.dispose()
      return gate.promise
    })
    expect(disposing).toBeDefined()
    await sleep()
    expect(timeline).toEqual([])
    gate.resolve(undefined)
    await task
    await disposing
    expect(timeline).toEqual(['disposed'])
  })

  it('supports the root fiber before its first restart', async () => {
    const ctx = root()
    const gate = Promise.withResolvers<undefined>()
    const timeline: string[] = []
    ctx.effect(() => () => timeline.push('disposed'))
    const signal = ctx.fiber.signal
    const task = ctx.fiber.task(async () => {
      await gate.promise
      timeline.push('task')
    })
    const disposing = ctx.fiber.dispose()
    await sleep()
    expect(signal.aborted).toBe(true)
    expect(timeline).toEqual([])
    gate.resolve(undefined)
    await Promise.all([task, disposing])
    expect(timeline).toEqual(['task', 'disposed'])
    expect(ctx.fiber.signal.aborted).toBe(false)
  })

  it('passes the result and the error of a task to the caller', async () => {
    const ctx = root()
    const fiber = ctx.plugin(() => {})
    await fiber
    await expect(fiber.task(() => 1)).resolves.toBe(1)
    await expect(fiber.task(async () => 2)).resolves.toBe(2)
    expect(() => fiber.task(() => {
      throw new Error('sync')
    })).toThrow('sync')
    const failure = fiber.task(async () => {
      await sleep()
      throw new Error('async')
    })
    const disposing = fiber.dispose()
    await expect(failure).rejects.toThrow('async')
    await disposing
  })
})
