/** A query answers from the part of the index built so far instead of waiting for the whole build. @module */
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionSearchStreamFrame } from '@deepseek-ai/dsh-session-search'
import { assistant, jsonlStore, sessionStore, turns } from './fixtures.ts'

describe('index responsiveness', () => {
  it('answers a query while the build is unfinished and reports the partial result', async () => {
    const store = await sessionStore()
    // 40 Sessions, one per creation second, so the build order is observable.
    for (let index = 0; index < 40; index += 1) {
      store.session({ id: `s${index}`, createdAt: 1000 + index })
      store.events(`s${index}`, [{ seq: 0, time: 1000 + index, type: 'assistant/message', data: assistant('sextant') }])
    }
    const search = await store.mount({
      indexBatchEvents: 2, buildSessions: 4, queryWaitMs: 0, candidateWindow: 4, candidateLimit: 8, candidateDepth: 8,
    })
    const first = await search.search({ query: 'sextant', limit: 5 })
    expect(first.complete).toBe(false)
    // The build indexes the newest Sessions first, so the partial answer is recent history, not the oldest.
    const partial = first.items.map(hit => hit.sessionId)
    expect(partial.length).toBeGreaterThan(0)
    expect(partial.every(id => ['s36', 's37', 's38', 's39'].includes(id))).toBe(true)
    // Later queries see more as the background build advances.
    // The background build finishes on its own schedule; poll until a search covers every stored Session.
    await vi.waitFor(async () => { expect((await search.search({ query: 'sextant' })).complete).toBe(true) }, { timeout: 30_000, interval: 20 })
    // The candidate bound still applies: only the newest matching texts are verified.
    const whole = await search.search({ query: 'sextant' })
    expect(whole.items.map(hit => hit.sessionId)).toEqual(['s39', 's38', 's37', 's36', 's35', 's34', 's33', 's32'])
  })

  it('reports completeness on a done frame and after the build finishes', async () => {
    const store = await sessionStore()
    store.session({ id: 'one' })
    store.events('one', [{ seq: 0, type: 'assistant/message', data: assistant('meridian') }])
    const search = await store.mount({ queryWaitMs: 10_000 })
    const frames: SessionSearchStreamFrame[] = []
    for await (const frame of search.stream({ query: 'meridian' })) frames.push(frame)
    expect(frames).toEqual([
      { type: 'matches', items: [expect.objectContaining({ sessionId: 'one' })] },
      { type: 'done', hasMore: false, complete: true },
    ])
  })

  it('indexes one Session on demand so a single-Session query reads its whole history', async () => {
    const store = await sessionStore()
    for (let index = 0; index < 12; index += 1) {
      store.session({ id: `s${index}`, createdAt: 1000 + index })
      store.events(`s${index}`, [{ seq: 0, type: 'assistant/message', data: assistant('meridian') }])
    }
    const search = await store.mount({ indexBatchEvents: 1, buildSessions: 4, queryWaitMs: 0 })
    await search.search({ query: 'meridian' })
    const oldest = await search.searchSession({ sessionId: SessionId('s0'), query: 'meridian' })
    expect(oldest.items.map(item => item.seq)).toEqual([0])
  })

  it('answers from the newest Sessions of a JSONL store that the build has not finished', async () => {
    const store = await jsonlStore()
    for (let index = 0; index < 12; index += 1) {
      await store.store(`s${index}`, turns(0, 'sextant'))
    }
    const search = await store.mount({ buildSessions: 2, queryWaitMs: 0 })
    // The first query answers before the build covers the store; the benchmark measures how fast.
    const first = await search.search({ query: 'sextant', limit: 3 })
    expect(first.complete).toBe(false)
    // The background build finishes on its own schedule; poll until a search covers every stored Session.
    await vi.waitFor(async () => { expect((await search.search({ query: 'sextant' })).complete).toBe(true) }, { timeout: 30_000, interval: 20 })
    expect((await search.search({ query: 'sextant', limit: 100 })).items).toHaveLength(12)
  })
})
