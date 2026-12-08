/**
 * The owner share-management Remote is one delegation surface: every method calls the single
 * operations implementation that owns the side effect, and the audit read is one of them.
 *
 * The Gateway decides each call through remote access before a method runs, so this spec covers the
 * mapping rather than the policy.
 */

import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiveshareShares } from '../src/host/share-remote.ts'

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

describe('owner share Remote', () => {
  it('delegates an addition to the operations implementation', async () => {
    const addSessions = vi.fn(async () => ({ shareId: 'share-one', sessionIds: ['session-two'] }))
    ctx = new Context()
    const remote = new LiveshareShares(ctx, { addSessions } as never)

    await expect(remote.addSessions({ shareId: 'share-one', sessionIds: ['session-two'] }))
      .resolves.toEqual({ shareId: 'share-one', sessionIds: ['session-two'] })
    expect(addSessions).toHaveBeenCalledWith({ shareId: 'share-one', sessionIds: ['session-two'] })
  })

  it('delegates removal and primary changes to the operations implementation', async () => {
    const removeSessions = vi.fn(async () => ({ shareId: 'share-one', sessionIds: ['session-two'] }))
    const setPrimarySession = vi.fn(async () => ({ shareId: 'share-one', sessionIds: ['session-two', 'session-one'] }))
    ctx = new Context()
    const remote = new LiveshareShares(ctx, { removeSessions, setPrimarySession } as never)

    await expect(remote.removeSessions({ shareId: 'share-one', sessionIds: ['session-one'] }))
      .resolves.toEqual({ shareId: 'share-one', sessionIds: ['session-two'] })
    await expect(remote.setPrimarySession({ shareId: 'share-one', sessionId: 'session-two' }))
      .resolves.toEqual({ shareId: 'share-one', sessionIds: ['session-two', 'session-one'] })
    expect(removeSessions).toHaveBeenCalledWith({ shareId: 'share-one', sessionIds: ['session-one'] })
    expect(setPrimarySession).toHaveBeenCalledWith({ shareId: 'share-one', sessionId: 'session-two' })
  })

  it('delegates reconnection and preserves a failed registration', async () => {
    const failure = new Error('registration unavailable')
    const reconnect = vi.fn().mockRejectedValue(failure)
    ctx = new Context()
    const remote = new LiveshareShares(ctx, { reconnect } as never)
    await expect(remote.reconnect({ shareId: 'share-one' })).rejects.toBe(failure)
    expect(reconnect).toHaveBeenCalledWith({ shareId: 'share-one' })
  })

  it('reads one share’s Relay audit trail through the operations implementation', async () => {
    const audit = vi.fn(async () => ({ events: [] }))
    ctx = new Context()
    const remote = new LiveshareShares(ctx, { audit } as never)

    await expect(remote.audit({ shareId: 'share-one' })).resolves.toEqual({ events: [] })
    expect(audit).toHaveBeenCalledWith({ shareId: 'share-one' })
  })
})
