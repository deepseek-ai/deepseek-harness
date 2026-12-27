/** Fiber liveness, readiness and runtime membership (cordiverse/cordis#419, #470, #480). */
import { once } from 'node:events'
import { Context, CordisError, FiberState } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fiberLivenessDependency: number
  }
}

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

function expectInactive(ctx: Context) {
  const setup = vi.fn(() => () => {})
  const register = vi.fn(() => ctx.effect(setup))
  expect(register).toThrow(CordisError)
  expect(register.mock.results[0]?.value).toMatchObject({ code: 'INACTIVE_EFFECT' })
  expect(setup).not.toHaveBeenCalled()
}

describe('Cordis fiber liveness', () => {
  it('accepts effects and tasks after synchronous disposal starts during loading', async () => {
    const ctx = root()
    const fiber = ctx.plugin(() => {})
    const { id, signal } = fiber
    const fibers = fiber.runtime!.fibers
    expect(fibers).toBeInstanceOf(Set)
    expect(fibers.has(fiber.ctx.fiber)).toBe(true)
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility getter.
    expect(fiber.ctx.fiber.uid).toBe(id)
    const disposing = fiber.dispose()
    expect(fibers.has(fiber.ctx.fiber)).toBe(false)
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility getter.
    expect(fiber.ctx.fiber.uid).toBeNull()
    expect(fiber).toMatchObject({ id, state: FiberState.LOADING, isDisposed: true, isLive: true, isReady: false })
    expect(fiber.signal).toBe(signal)
    expect(signal.aborted).toBe(false)

    const timeline: string[] = []
    const gate = Promise.withResolvers<undefined>()
    fiber.ctx.effect(() => () => timeline.push('disposed'))
    const task = fiber.task(async () => {
      await gate.promise
      timeline.push('task')
    })
    try {
      await once(signal, 'abort')
      expect(fiber).toMatchObject({ state: FiberState.UNLOADING, isLive: false, isReady: false })
      expect(timeline).toEqual([])
    } finally {
      gate.resolve(undefined)
      await Promise.all([task, disposing])
    }
    expect(timeline).toEqual(['task', 'disposed'])
    expect(fiber).toMatchObject({ id, state: FiberState.DISPOSED, isDisposed: true, isLive: false, isReady: false })
    expectInactive(fiber.ctx)
  })

  it('rejects effects while pending or restarting without losing the fiber identity', async () => {
    const ctx = root()
    const fiber = ctx.inject(['fiberLivenessDependency'], () => {})
    const { id } = fiber
    expect(id).toBeGreaterThan(0)
    expect(fiber).toMatchObject({ state: FiberState.PENDING, isDisposed: false, isLive: false, isReady: false })
    expectInactive(fiber.ctx)
    ctx.provide('fiberLivenessDependency', 1)
    await fiber
    expect(fiber).toMatchObject({ state: FiberState.ACTIVE, isLive: true, isReady: true })

    const restarting = fiber.restart()
    expect(fiber.runtime!.fibers.has(fiber.ctx.fiber)).toBe(true)
    expect(fiber).toMatchObject({ state: FiberState.UNLOADING, isDisposed: false, isLive: false, isReady: false })
    expectInactive(fiber.ctx)
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility getter.
    expect(fiber.ctx.fiber.uid).toBe(id)
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility alias.
    expect(() => { fiber.ctx.fiber.assertActive() }).toThrow(CordisError)
    await restarting
    expect(fiber).toMatchObject({ id, state: FiberState.ACTIVE, isLive: true, isReady: true })
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility alias.
    expect(() => { fiber.ctx.fiber.assertActive() }).not.toThrow()
  })
})
