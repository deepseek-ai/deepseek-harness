/** Cordis fiber failures retain thrown values and clear on disposal (cordiverse/cordis#400 and #401). */
import { Context, FiberState, formatError } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

function errorLogs(ctx: Context) {
  return ctx.logger.buffer.filter(message => message.type === 'error')
}

describe('Cordis fiber failures', () => {
  it('settles a fiber disposed while its failure unloads', async () => {
    const ctx = root()
    const release = Promise.withResolvers<undefined>()
    const fiber = ctx.use(async (owner) => {
      owner.effect(() => () => release.promise)
      throw new Error('boom')
    })
    await new Promise<void>(resolve => setTimeout(resolve))
    expect(fiber.state).toBe(FiberState.UNLOADING)

    const settled = fiber.settle()
    const disposed = fiber.dispose()
    release.resolve(undefined)
    await disposed
    expect(fiber.state).toBe(FiberState.DISPOSED)
    expect(await settled).toEqual({ state: FiberState.DISPOSED })
  })

  // any value may be thrown, and the fiber fails on each of them
  const thrown = [undefined, null, 0, '', 'plain', { code: 1 }, Symbol('thrown'), Object.create(null)]

  it.each(thrown)('retains the value thrown by a component (%s)', async (value) => {
    const ctx = root()
    const fiber = ctx.use(() => { throw value })
    let resolved = false
    const error: unknown = await fiber.then(() => {
      resolved = true
      return undefined
    }, (reason: unknown) => reason)

    expect(resolved).toBe(false)
    expect(error).toBe(value)
    expect((await fiber.settle()).state).toBe(FiberState.FAILED)
    expect(errorLogs(ctx)).toHaveLength(1)
    expect(errorLogs(ctx)[0]?.args[0]).toBeInstanceOf(Error)
  })

  it('recovers a fiber that failed with a falsy value through update()', async () => {
    const ctx = root()
    let calls = 0
    const fiber = ctx.use(() => {
      if (calls++ === 0) throw undefined
    })
    expect(await fiber.settle()).toEqual({ state: FiberState.FAILED, reason: undefined })

    await fiber.update(undefined)
    expect(fiber.state).toBe(FiberState.ACTIVE)
  })

  it('logs a non-Error disposer failure as an Error', async () => {
    const ctx = root()
    const fiber = ctx.use((owner) => {
      owner.effect(() => () => { throw 'plain dispose failure' })
    })
    await fiber
    await fiber.dispose()

    expect(errorLogs(ctx)).toHaveLength(1)
    const error = errorLogs(ctx)[0]?.args[0] as Error
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe('plain dispose failure')
  })

  it('formats a thrown value for logging only', () => {
    const original = new Error('boom')
    expect(formatError(original, () => [])).toBe(original)

    const wrapped = formatError('plain', () => ['    at test']) as Error
    expect(wrapped).toBeInstanceOf(Error)
    expect(wrapped.message).toBe('plain')
    expect(wrapped.stack).toContain('    at test')
  })

  it('falls back when a thrown value cannot be printed or its stack read', () => {
    const unprintable = { toString() { throw new TypeError('cannot print') } }
    const unreadable = Object.defineProperty({}, 'stack', {
      get() { throw new Error('cannot read') },
    })
    for (const value of [Object.create(null), unprintable, unreadable]) {
      const formatted = formatError(value, () => ['    at test']) as Error
      expect(formatted).toBeInstanceOf(Error)
      expect(formatted.message).toBe('<unprintable thrown value>')
      expect(formatted.stack).toContain('    at test')
    }
  })
})
