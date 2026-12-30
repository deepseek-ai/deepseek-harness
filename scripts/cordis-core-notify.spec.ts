/** A fiber notifies the dependents of its own provisions when its readiness changes (cordiverse/cordis#277). */
import { Context, FiberState } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fiberNotifyFirst: object
    fiberNotifyOther: object
    fiberNotifySecond: object
  }
}

/**
 * `owner` provides the first and the second service. `other` depends on the first one and registers its own service
 * between them; that service is revoked as soon as `other` starts unloading, while `owner` is still notifying.
 */
async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())

  const owner = ctx.use((ctx) => {
    ctx.provide('fiberNotifyFirst', {})
  }).ctx.fiber
  await owner.await()
  let revoke!: () => void
  const other = ctx.inject(['fiberNotifyFirst'], (ctx) => {
    revoke = ctx.provide('fiberNotifyOther', {})
  }).ctx.fiber
  await other.await()
  owner.ctx.provide('fiberNotifySecond', {})
  const consumer = ctx.inject(['fiberNotifySecond'], () => {}).ctx.fiber
  await consumer.await()

  ctx.on('internal/status', (fiber) => {
    if (fiber === other && fiber.state === FiberState.UNLOADING) revoke()
  })
  return { owner, other, consumer }
}

describe('Cordis service notification', () => {
  it('disposes a fiber when another service is revoked during its notification', async () => {
    const { owner, other, consumer } = await setup()
    await owner.dispose()
    expect(owner.state).toBe(FiberState.DISPOSED)
    expect(other.state).toBe(FiberState.PENDING)
    expect(consumer.state).toBe(FiberState.PENDING)
  })

  it('restarts a fiber when another service is revoked during its notification', async () => {
    const { owner, other, consumer } = await setup()
    await owner.restart()
    await other.await()
    expect(owner.state).toBe(FiberState.ACTIVE)
    expect(other.state).toBe(FiberState.ACTIVE)
    // Only the first service is provided again.
    expect(consumer.state).toBe(FiberState.PENDING)
  })
})
