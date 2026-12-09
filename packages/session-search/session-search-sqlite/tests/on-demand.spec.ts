/** Single-Session queries over an attached SQLite store that the background build has not reached. @module */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionSearchMatch } from '@deepseek-ai/dsh-session-search'
import { AttachedStoreSource } from '../src/source-attached.ts'
import { IndexWriter } from '../src/writer.ts'
import { assistant, sessionStore } from './fixtures.ts'

/** Hold every attached-store build slice until the returned function releases them. */
function holdBuild(): () => void {
  const gate = Promise.withResolvers<undefined>()
  const spy = vi.spyOn(AttachedStoreSource.prototype, 'update').mockImplementation(async function (this: AttachedStoreSource, stopped) {
    await gate.promise
    // Releasing restored the original method before it opened the gate.
    return this.update(stopped)
  })
  const release = (): void => {
    spy.mockRestore()
    gate.resolve(undefined)
  }
  // A failed expectation still releases the build, so closing the provider can finish.
  onTestFinished(release)
  return release
}

const seqs = (items: readonly SessionSearchMatch[]): number[] => items.map(item => Number(item.seq)).sort((left, right) => left - right)

describe('single-Session queries during an attached build', () => {
  it('indexes each event once when a single-Session query reaches it before the build', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [{ seq: 0, type: 'assistant/message', data: assistant('meridian') }])
    const search = await store.mount({ queryWaitMs: 0 })
    const within = async () => seqs((await search.searchSession({ sessionId: SessionId('a'), query: 'meridian' })).items)
    let release = holdBuild()
    expect(await within()).toEqual([0])
    release()
    await vi.waitFor(async () => { expect((await search.search({ query: 'meridian' })).complete).toBe(true) })
    expect(await within()).toEqual([0])
    // An appended event is read by the next single-Session query before the build follows the store.
    store.events('a', [{ seq: 1, type: 'assistant/message', data: assistant('meridian again') }])
    release = holdBuild()
    expect(await within()).toEqual([0, 1])
    release()
    await vi.waitFor(async () => { expect((await search.search({ query: 'again' })).items).toHaveLength(1) })
    await vi.waitFor(async () => { expect((await search.search({ query: 'meridian' })).complete).toBe(true) })
    expect(await within()).toEqual([0, 1])
  })

  it('reads only the events of the named Session that the build has not read', async () => {
    const store = await sessionStore()
    store.session({ id: 'a' })
    store.events('a', [0, 1, 2].map(seq => ({ seq, type: 'assistant/message', data: assistant(`meridian ${seq}`) })))
    const search = await store.mount({ queryWaitMs: 0 })
    await vi.waitFor(async () => { expect((await search.search({ query: 'meridian' })).complete).toBe(true) })
    const within = async () => seqs((await search.searchSession({ sessionId: SessionId('a'), query: 'meridian' })).items)
    const reads = vi.spyOn(IndexWriter.prototype, 'hasEvent')
    expect(await within()).toEqual([0, 1, 2])
    expect(reads).not.toHaveBeenCalled()
    store.events('a', [{ seq: 3, type: 'assistant/message', data: assistant('meridian 3') }])
    const release = holdBuild()
    expect(await within()).toEqual([0, 1, 2, 3])
    expect(reads).toHaveBeenCalledTimes(1)
    release()
    reads.mockRestore()
  })

  it('counts only archived gaps below each fork cut', async () => {
    const store = await sessionStore()
    const message = (seq: number) => ({ seq, type: 'assistant/message', data: assistant('meridian') })
    store.session({ id: 'parent' })
    store.events('parent', [message(0)])
    const search = await store.mount()
    const within = (id: string) => search.searchSession({ sessionId: SessionId(id), query: 'meridian' })
    expect((await within('parent')).complete).toBe(true)

    store.events('parent', [message(1), message(2)])
    store.session({ id: 'early', forkOf: { session: 'parent', baseSeq: 1 } })
    store.events('early', [message(1)])
    store.session({ id: 'late', forkOf: { session: 'parent', baseSeq: 2 } })
    store.evict('parent')

    const early = await within('early')
    expect(seqs(early.items)).toEqual([0, 1])
    expect(early.complete).toBe(true)
    expect((await within('late')).complete).toBe(false)
    expect((await within('parent')).complete).toBe(false)
    store.restore('parent', [message(0), message(1), message(2)])
    const late = await within('late')
    expect(seqs(late.items)).toEqual([0, 1])
    expect(late.complete).toBe(true)
  })

  it('reports a single-Session result complete unless archived events of that Session wait to be restored', async () => {
    const store = await sessionStore()
    const coldEvents = [{ seq: 0, type: 'assistant/message', data: assistant('meridian frost') }]
    store.session({ id: 'warm', createdAt: 2000 })
    store.events('warm', [{ seq: 0, type: 'assistant/message', data: assistant('meridian') }])
    store.session({ id: 'cold', createdAt: 1000 })
    store.events('cold', coldEvents)
    store.evict('cold')
    const search = await store.mount({ queryWaitMs: 0 })
    const release = holdBuild()
    // The build has not started, and the named Session is indexed whole.
    expect(await search.searchSession({ sessionId: SessionId('warm'), query: 'meridian' })).toMatchObject({ items: [{ seq: 0 }], complete: true })
    expect(await search.searchSession({ sessionId: SessionId('cold'), query: 'meridian' })).toMatchObject({ items: [], complete: false })
    release()
    store.restore('cold', coldEvents)
    await vi.waitFor(async () => {
      expect(await search.searchSession({ sessionId: SessionId('cold'), query: 'meridian' })).toMatchObject({ items: [{ seq: 0 }], complete: true })
    })
  })
})
