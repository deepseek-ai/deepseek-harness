import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, type Session as SessionInterface, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { memoryDataProvider } from './fixtures.ts'

const contexts: Context[] = []
const id = (value: string): SessionId => brandString<SessionId>(value)

afterEach(async () => {
  await Promise.all(contexts.splice(0).reverse().map(ctx => ctx.fiber.dispose()))
})

async function storeContext(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  return ctx
}

async function dataFor(ctx: Context, value: string): Promise<SessionData> {
  const sessionId = id(value)
  return await memoryDataProvider(ctx, 'store construction data').create(buildSessionHeader(sessionId))
}

describe('SessionStore.prepare', () => {
  it('constructs an unentered Session without flushing or taking data ownership', async () => {
    const ctx = await storeContext()
    const data = await dataFor(ctx, 'prepared')
    const flush = vi.spyOn(data, 'flush')
    const close = vi.spyOn(data, 'close')

    const session = ctx.sessions.prepare(data, { mode: 'create' })
    expect(session.id).toBe('prepared')
    expect(ctx.sessions.get(id('prepared'))).toBeUndefined()
    expect(ctx.sessions.list()).toEqual([])
    expect(flush).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()

    const detach = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    const duplicate = await dataFor(ctx, 'prepared')
    const duplicateClose = vi.spyOn(duplicate, 'close')
    expect(() => ctx.sessions.prepare(duplicate, { mode: 'create' }))
      .toThrow('session "prepared" already exists')
    expect(close).not.toHaveBeenCalled()
    expect(duplicateClose).not.toHaveBeenCalled()
    detach()
  })

  it('pairs with enter and announce and uses the store registration as carrier', async () => {
    const ctx = await storeContext()
    const data = await dataFor(ctx, 'prepared-live')
    const created: SessionInterface[] = []
    ctx.on('session/created', session => created.push(session))
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    const detach = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    expect(created).toEqual([session])
    expect(ctx.sessions.get(id('prepared-live'))).toBe(session)
    detach()
    expect(ctx.sessions.list()).toEqual([])
  })
})
