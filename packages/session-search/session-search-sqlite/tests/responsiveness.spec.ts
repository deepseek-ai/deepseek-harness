/** A query answers from the part of the index built so far instead of waiting for the whole build. @module */
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionSearchStreamFrame } from '@deepseek-ai/dsh-session-search'
import { jsonlStore, turns } from './fixtures.ts'

describe('index responsiveness', () => {
  it('answers a query while the build is unfinished and reports the partial result', async () => {
    const store = await jsonlStore()
    // 40 Sessions, one per creation second, so the build order is observable.
    for (let index = 0; index < 40; index += 1) {
      await store.store(`s${index}`, turns(0, 'sextant').map(event => ({ ...event, time: 1000 + index })), { createdAt: 1000 + index })
    }
    // The query waits for one build slice of four Sessions and answers before the rest.
    const search = await store.mount({ buildSessions: 4, queryWaitMs: 10_000, candidateWindow: 4, candidateLimit: 8, candidateDepth: 8 })
    const first = await search.search({ query: 'sextant', limit: 5 })
    expect(first.complete).toBe(false)
    // The build indexes the newest Sessions first, so the partial answer is recent history, not the oldest.
    const partial = first.items.map(hit => hit.sessionId)
    expect(partial.length).toBeGreaterThan(0)
    expect(partial.every(id => ['s36', 's37', 's38', 's39'].includes(id))).toBe(true)
    // The background build finishes on its own schedule; poll until a search covers every stored Session.
    await vi.waitFor(async () => { expect((await search.search({ query: 'sextant' })).complete).toBe(true) }, { timeout: 30_000, interval: 20 })
    // The candidate bound still applies: only the newest matching texts are verified.
    const whole = await search.search({ query: 'sextant' })
    expect(whole.items.map(hit => hit.sessionId)).toEqual(['s39', 's38', 's37', 's36', 's35', 's34', 's33', 's32'])
  })

  it('reports completeness on a done frame and after the build finishes', async () => {
    const store = await jsonlStore()
    await store.store('one', turns(0, 'meridian'))
    const search = await store.mount({ queryWaitMs: 10_000 })
    const frames: SessionSearchStreamFrame[] = []
    for await (const frame of search.stream({ query: 'meridian' })) frames.push(frame)
    expect(frames).toEqual([
      { type: 'matches', items: [expect.objectContaining({ sessionId: 'one' })] },
      { type: 'done', hasMore: false, complete: true },
    ])
  })

  it('indexes one Session on demand so a single-Session query reads its whole history', async () => {
    const store = await jsonlStore()
    for (let index = 0; index < 12; index += 1) await store.store(`s${index}`, turns(0, 'meridian'), { createdAt: 1000 + index })
    const search = await store.mount({ buildSessions: 4, queryWaitMs: 0 })
    await search.search({ query: 'meridian' })
    const oldest = await search.searchSession({ sessionId: SessionId('s0'), query: 'meridian' })
    expect(oldest.items.map(item => item.seq)).toEqual([3])
  })
})
