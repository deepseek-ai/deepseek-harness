/** Cordis context-proxy access errors (vendor U3, cordiverse/cordis#280). */
import { types } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    accessErrorService: { value: number }
    accessErrorUnprovided: number
  }
}

function capture(callback: () => void): Error {
  try {
    callback()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected an access error')
}

function getUninjected(ctx: Context) {
  return ctx.accessErrorService
}

function setUnprovided(ctx: Context) {
  ctx.accessErrorUnprovided = 0
}

describe('Cordis access errors', () => {
  it('captures no stack for an access that succeeds', async () => {
    const root = new Context()
    onTestFinished(() => root.fiber.dispose())
    await root.use((ctx: Context) => { ctx.provide('accessErrorService', { value: 1 }) })
    const carriers: Error[] = []
    root.on('internal/get', (_ctx, _name, error, next) => {
      carriers.push(error)
      const value: unknown = next()
      return value
    })
    await root.inject(['accessErrorService'], (ctx) => {
      expect(ctx.accessErrorService.value).toBe(1)
    })
    expect(carriers.length).toBeGreaterThan(0)
    for (const error of carriers) {
      expect(error).toBeInstanceOf(Error)
      expect(types.isNativeError(error)).toBe(false)
      expect(Object.hasOwn(error, 'stack')).toBe(false)
    }
  })

  it('throws native errors whose stack starts at the failing caller', async () => {
    const root = new Context()
    onTestFinished(() => root.fiber.dispose())
    // A sibling provides the service; the root fiber's own provisions are readable without inject.
    await root.use((ctx: Context) => { ctx.provide('accessErrorService', { value: 1 }) })

    const results: { name: string; message: string; native: boolean; frame: string | undefined }[] = []
    await root.use((ctx: Context) => {
      for (const [name, callback] of [['getUninjected', getUninjected], ['setUnprovided', setUnprovided]] as const) {
        const error = capture(() => callback(ctx))
        results.push({ name, message: error.message, native: types.isNativeError(error), frame: error.stack?.split('\n')[1] })
      }
    })
    expect(results.map(({ name, message, native }) => ({ name, message, native }))).toEqual([
      { name: 'getUninjected', message: 'cannot get property "accessErrorService" without inject', native: true },
      { name: 'setUnprovided', message: 'cannot set property "accessErrorUnprovided" without provide', native: true },
    ])
    for (const { name, frame } of results) expect(frame).toMatch(new RegExp(`^\\s+at ${name} `))

    const fiber = root.inject(['accessErrorService'], (ctx) => {
      expect(ctx.accessErrorService.value).toBe(1)
    })
    await fiber
    await fiber.dispose()
    function getInactive() {
      return fiber.ctx.accessErrorService
    }
    const error = capture(getInactive)
    expect(types.isNativeError(error)).toBe(true)
    expect(error.message).toBe('cannot get required service "accessErrorService" in inactive context')
    expect(error.stack!.split('\n')[1]).toMatch(/^\s+at getInactive /)
  })
})
