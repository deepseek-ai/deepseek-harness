import { memoryContext } from './context.ts'
import { fixtureSession } from './fixtures.ts'
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SessionPreparation } from '@deepseek-ai/dsh-session-store'
import { brandString } from '@deepseek-ai/dsh-brand'

describe('SessionPreparation', () => {
  it('retains the exact Session and releases provider state only once', async () => {
    const ctx = await memoryContext()
    const session = (await fixtureSession(ctx, brandString<SessionId>('prepared')))
    const release = vi.fn()
    {
      using preparation = SessionPreparation.create(session, { release })
      expect(preparation.session).toBe(session)
      preparation[Symbol.dispose]()
      expect(release).toHaveBeenCalledOnce()
    }
    expect(release).toHaveBeenCalledOnce()
  })

  it('disposes a preparation without provider state', async () => {
    const ctx = await memoryContext()
    using preparation = SessionPreparation.create((await fixtureSession(ctx, brandString<SessionId>('unretained'))))
    expect(() => { preparation[Symbol.dispose]() }).not.toThrow()
  })
})
