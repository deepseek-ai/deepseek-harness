/** The review page's list and count streams, which read the forge registry only while some reader streams them. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ChangeRequestSummary, ForgeFailure, ForgeViewerFilter, ForgeViewerList, ForgeViewerQuery, ForgeViewerSource,
} from '@deepseek-ai/dsh-experimental-forge/types'
import type { ForgeReviewCountFrame, ForgeReviewFrame, ForgeReviewQuery } from '../src/types.ts'
import { Reader, ViewerLists, type ViewerListSources, type ViewerListTiming } from '../src/viewer-lists.ts'

const ALL: ReadonlySet<ForgeViewerFilter> = new Set(['review-requested', 'authored', 'involved'])

const timing: ViewerListTiming = { listIntervalMs: 1_000, countIntervalMs: 2_000, maxBackoffMs: 5_000, pageSize: 20 }

function summary(number: number, repository = 'demo'): ChangeRequestSummary {
  return {
    ref: { repository: { forge: 'github', host: 'github.com', owner: 'octo', name: repository }, number },
    state: 'open',
    url: `https://github.com/octo/${repository}/pull/${number}`,
    title: `Change ${number}`,
    draft: false,
    author: null,
    headSha: 'a'.repeat(40),
    checksRollup: 'none',
    reviewDecision: 'none',
    viewerReview: null,
    viewerRequest: null,
    updatedAt: '2026-11-10T09:00:00Z',
    createdAt: '2026-11-01T09:00:00Z',
  }
}

/** The lists as the page first reads them: the open change requests of every author in every repository. */
const EVERY: ForgeReviewQuery = { repository: null, states: ['open'], order: 'updated', author: null }

/** The page fields of every read of {@link EVERY}. */
const OPEN = { state: 'open', order: 'updated', author: null } as const

/** A registry fake whose list and count answers each test sets; every call is recorded. */
interface RegistryFake extends ViewerListSources {
  readonly calls: ForgeViewerQuery[]
  readonly counts: string[]
  readonly signIns: string[]
  readonly reported: unknown[]
  answer: (query: ForgeViewerQuery, signal: AbortSignal) => Promise<ForgeViewerList | ForgeFailure>
  answerCount: (host: string, signal: AbortSignal) => Promise<ReadonlyMap<ForgeViewerFilter, number> | ForgeFailure>
  answerSignIn: (host: string, signal: AbortSignal) => Promise<string | null>
  sourcesNow: ForgeViewerSource[]
}

function registry(sources: ForgeViewerSource[]): RegistryFake {
  const fake: RegistryFake = {
    calls: [],
    counts: [],
    signIns: [],
    reported: [],
    sourcesNow: sources,
    answer: async (query: ForgeViewerQuery): Promise<ForgeViewerList | ForgeFailure> =>
      await Promise.resolve({ viewer: 'octo', items: [summary(query.filter === 'authored' ? 2 : 1)], total: 3 }),
    answerCount: async (): Promise<ReadonlyMap<ForgeViewerFilter, number> | ForgeFailure> =>
      await Promise.resolve(new Map([['review-requested', 7]])),
    answerSignIn: async host => await Promise.resolve(`gh auth login --hostname ${host}`),
    sources: () => fake.sourcesNow,
    list: async (_forge: string, query: ForgeViewerQuery, signal: AbortSignal) => {
      fake.calls.push(query)
      return await fake.answer(query, signal)
    },
    count: async (_forge: string, host: string, signal: AbortSignal) => {
      fake.counts.push(host)
      return await fake.answerCount(host, signal)
    },
    signIn: async (_forge: string, host: string, signal: AbortSignal) => {
      fake.signIns.push(host)
      return await fake.answerSignIn(host, signal)
    },
    report: (error: unknown) => { fake.reported.push(error) },
  }
  return fake
}

const github: ForgeViewerSource = { forge: 'github', hosts: ['github.com'], filters: ALL, maxItems: 50 }

const gitlab: ForgeViewerSource = { forge: 'gitlab', hosts: ['gitlab.example'], filters: ALL, maxItems: 10 }

const refused = async (): Promise<ForgeFailure> => await Promise.resolve({ code: 'unauthenticated', message: 'sign in' })

/** A read that settles only when its signal aborts, as a provider's read does. */
const pending = async (_host: string, signal: AbortSignal): Promise<never> =>
  await new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true }) })

const hubs: ViewerLists[] = []

afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.dispose()
  vi.useRealTimers()
})

function hub(sources: ViewerListSources, settings: ViewerListTiming = timing): ViewerLists {
  const created = new ViewerLists(sources, settings)
  hubs.push(created)
  return created
}

/** Read frames of a stream in the background; `next` waits for the frame after those already taken. */
interface Followed<T> {
  readonly frames: T[]
  readonly next: (count?: number) => Promise<T>
  readonly done: Promise<void>
}

function follow<T>(stream: AsyncIterable<T>): Followed<T> {
  const frames: T[] = []
  const waiters: (() => void)[] = []
  const done = (async () => {
    for await (const frame of stream) {
      frames.push(frame)
      for (const waiter of waiters.splice(0)) waiter()
    }
  })()
  const next = async (count = frames.length + 1): Promise<T> => {
    while (frames.length < count) await new Promise<void>((resolve) => { waiters.push(resolve) })
    return frames[count - 1] as T
  }
  return { frames, next, done }
}

/** Wait until the predicate holds for the latest frame. */
async function until<T>(read: Followed<T>, predicate: (frame: T) => boolean): Promise<T> {
  for (;;) {
    const latest = read.frames.at(-1)
    if (latest !== undefined && predicate(latest)) return latest
    await read.next()
  }
}

describe('ViewerLists', () => {
  it('starts with empty lists, then reads every list of every host and reports each read', async () => {
    const fake = registry([github, { forge: 'gitlab', hosts: ['gitlab.example'], filters: new Set(['authored']), maxItems: 10 }])
    const controller = new AbortController()
    const read = follow(hub(fake).lists(EVERY, controller.signal))
    const first = await read.next(1)
    expect(first.hosts.map(host => [host.forge, host.host, Object.keys(host.lists)])).toEqual([
      ['github', 'github.com', ['review-requested', 'authored', 'involved']],
      ['gitlab', 'gitlab.example', ['authored']],
    ])
    expect(first.hosts[0]?.lists['review-requested']).toEqual({ items: null, total: 0, fetchedAt: null, failure: null })
    const settled = await until(read, frame => !frame.reading && frame.hosts.every(host => host.viewer !== null))
    expect(settled.hosts[0]?.lists.authored).toEqual(expect.objectContaining({ items: [summary(2)], total: 3, failure: null }))
    expect(fake.calls).toEqual([
      { host: 'github.com', filter: 'review-requested', repository: null, limit: 20, ...OPEN },
      { host: 'gitlab.example', filter: 'authored', repository: null, limit: 10, ...OPEN },
      { host: 'github.com', filter: 'authored', repository: null, limit: 20, ...OPEN },
      { host: 'github.com', filter: 'involved', repository: null, limit: 20, ...OPEN },
    ])
    controller.abort()
    await read.done
  })

  it('keeps the previous items when a read fails and reads no further lists of a host that refuses the viewer', async () => {
    const fake = registry([github])
    const lists = hub(fake, { ...timing, listIntervalMs: 60_000 })
    const controller = new AbortController()
    const read = follow(lists.lists({ ...EVERY, repository: { host: 'github.com', owner: 'octo', name: 'demo' } }, controller.signal))
    await until(read, frame => !frame.reading && frame.hosts[0]?.lists.involved?.items !== null)
    fake.answer = refused
    fake.calls.length = 0
    lists.refresh()
    const failed = await until(read, frame => (frame.hosts[0]?.lists.involved?.failure ?? null) !== null)
    expect(fake.calls).toEqual([{ host: 'github.com', filter: 'review-requested', repository: { owner: 'octo', name: 'demo' }, limit: 20, ...OPEN }])
    expect(failed.hosts[0]?.lists.involved).toEqual(expect.objectContaining({ items: [summary(1)], failure: { code: 'unauthenticated', message: 'sign in' } }))
    controller.abort()
    await read.done
  })

  it('turns a rejected read into an unavailable failure and reports it', async () => {
    const fake = registry([github])
    fake.answer = async () => await Promise.reject(new Error('boom'))
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists(EVERY, controller.signal))
    const failed = await until(read, frame => frame.hosts[0]?.lists['review-requested']?.failure !== null)
    expect(failed.hosts[0]?.lists['review-requested']?.failure).toEqual({ code: 'unavailable', message: 'boom' })
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- a provider's read may reject with a value that is not an Error
    fake.answer = async () => await Promise.reject('text')
    lists.refresh()
    await until(read, frame => frame.hosts[0]?.lists['review-requested']?.failure?.message === 'text')
    expect(fake.reported).toEqual([new Error('boom'), 'text'])
    controller.abort()
    await read.done
  })

  it('reports no read that rejects once the last stream of its scope ended', async () => {
    const fake = registry([github])
    fake.answer = async (_query, signal) => {
      await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
      throw new Error('read aborted')
    }
    const controller = new AbortController()
    const read = follow(hub(fake).lists(EVERY, controller.signal))
    await vi.waitFor(() => { expect(fake.calls).toHaveLength(1) })
    controller.abort()
    await read.done
    expect(fake.reported).toEqual([])
  })

  it('adds a list that a provider starts offering on a host it already lists', async () => {
    const fake = registry([{ ...github, filters: new Set(['authored']) }])
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists(EVERY, controller.signal))
    const first = await until(read, frame => !frame.reading && frame.hosts[0]?.viewer !== null)
    expect(Object.keys(first.hosts[0]?.lists ?? {})).toEqual(['authored'])
    fake.sourcesNow = [github]
    lists.sourcesChanged()
    const grown = await until(read, frame => !frame.reading && (frame.hosts[0]?.lists.involved?.items ?? null) !== null)
    expect(grown.hosts[0]?.lists['review-requested']).toEqual(expect.objectContaining({ items: [summary(1)], total: 3, failure: null }))
    controller.abort()
    await read.done
  })

  it('shares one reader per repository scope, reads a failing host again later each time, and stops with its last stream', async () => {
    vi.useFakeTimers()
    const fake = registry([github])
    fake.answer = async () => await Promise.resolve({ code: 'not-found', message: 'gone' })
    const lists = hub(fake)
    const first = new AbortController()
    const second = new AbortController()
    const one = follow(lists.lists(EVERY, first.signal))
    const two = follow(lists.lists(EVERY, second.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.calls).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(fake.calls).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(fake.calls).toHaveLength(6)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(fake.calls).toHaveLength(9)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fake.calls).toHaveLength(12)
    first.abort()
    await one.done
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fake.calls).toHaveLength(15)
    second.abort()
    await two.done
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.calls).toHaveLength(15)
  })

  it('gives the lists of a query to its next stream after the last one ended, and reads a host again only once it is due', async () => {
    vi.useFakeTimers()
    const fake = registry([github])
    const lists = hub(fake)
    const first = new AbortController()
    const one = follow(lists.lists(EVERY, first.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.calls).toHaveLength(3)
    first.abort()
    await one.done
    // Before the host is due: the next stream starts with what was read, announces no read, and reads nothing.
    await vi.advanceTimersByTimeAsync(400)
    const second = new AbortController()
    const two = follow(lists.lists(EVERY, second.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(two.frames).toHaveLength(1)
    expect(two.frames[0]).toEqual(expect.objectContaining({ reading: false }))
    expect(two.frames[0]?.hosts[0]?.lists.authored).toEqual(expect.objectContaining({ items: [summary(2)], total: 3 }))
    expect(fake.calls).toHaveLength(3)
    // The stream then reads the host when it is due, one interval after the round that read it.
    await vi.advanceTimersByTimeAsync(600)
    expect(fake.calls).toHaveLength(6)
    second.abort()
    await two.done
    // After the host is due: the next stream starts with what was read and says that a read is under way.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fake.calls).toHaveLength(6)
    const third = new AbortController()
    const three = follow(lists.lists(EVERY, third.signal))
    const started = await three.next(1)
    expect(started.reading).toBe(true)
    expect(started.hosts[0]?.lists['review-requested']).toEqual(expect.objectContaining({ items: [summary(1)], total: 3 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.calls).toHaveLength(9)
    expect(three.frames.at(-1)?.reading).toBe(false)
    third.abort()
    await three.done
  })

  it('starts a query anew after a refresh while no stream read it, and keeps the lists of the eight queries left last', async () => {
    vi.useFakeTimers()
    const fake = registry([github])
    const lists = hub(fake)
    const visit = async (query: ForgeReviewQuery): Promise<ForgeReviewFrame | undefined> => {
      const controller = new AbortController()
      const read = follow(lists.lists(query, controller.signal))
      await vi.advanceTimersByTimeAsync(0)
      controller.abort()
      await read.done
      return read.frames[0]
    }
    await visit(EVERY)
    expect((await visit(EVERY))?.hosts[0]?.lists.authored?.items).toEqual([summary(2)])
    lists.refresh()
    expect((await visit(EVERY))?.hosts[0]?.lists.authored?.items).toBeNull()
    // Eight more queries leave after it, so the hub holds it no longer; the query left after it is still held.
    const authors = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    for (const author of authors) await visit({ ...EVERY, author })
    expect((await visit(EVERY))?.hosts[0]?.lists.authored?.items).toBeNull()
    expect((await visit({ ...EVERY, author: 'b' }))?.hosts[0]?.lists.authored?.items).toEqual([summary(2)])
  })

  it('leaves the reading state to the next stream when a read outlives the stream that started it', async () => {
    const fake = registry([github])
    let release: (() => void) | undefined
    fake.answer = async () => await new Promise<ForgeViewerList>((resolve) => {
      release = () => { resolve({ viewer: 'octo', items: [summary(1)], total: 1 }) }
    })
    const lists = hub(fake)
    const first = new AbortController()
    const one = follow(lists.lists(EVERY, first.signal))
    await vi.waitFor(() => { expect(fake.calls).toHaveLength(1) })
    const held = release
    first.abort()
    // The first stream has left its scope once its cleanup ran, while its read is still in flight.
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    const second = new AbortController()
    const two = follow(lists.lists(EVERY, second.signal))
    await vi.waitFor(() => { expect(fake.calls).toHaveLength(2) })
    // The first stream's read settles now; the second stream's read is still under way.
    held?.()
    await one.done
    expect(two.frames.at(-1)?.reading).toBe(true)
    expect(two.frames.at(-1)?.hosts[0]?.lists['review-requested']?.items).toBeNull()
    second.abort()
    release?.()
    await two.done
  })

  it('keeps the cadence of the other hosts while it reads a failing host again later each time, and reads every host on a refresh', async () => {
    vi.useFakeTimers()
    const fake = registry([github, { ...gitlab, filters: new Set(['authored']) }])
    fake.answer = async query => await Promise.resolve(query.host === 'gitlab.example'
      ? { code: 'unavailable', message: 'down' } : { viewer: 'octo', items: [], total: 0 })
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists(EVERY, controller.signal))
    const reads = (): number[] => ['github.com', 'gitlab.example'].map(host => fake.calls.filter(call => call.host === host).length)

    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toEqual([3, 1])
    // github.com is read every second; gitlab.example after two seconds, then four, then the largest delay of five.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads()).toEqual([6, 1])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads()).toEqual([9, 2])
    await vi.advanceTimersByTimeAsync(3_999)
    expect(reads()).toEqual([18, 2])
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toEqual([21, 3])
    lists.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toEqual([24, 4])
    controller.abort()
    await read.done
  })

  it('reads a repository scope only on the host the repository is on, whatever case names it', async () => {
    vi.useFakeTimers()
    const fake = registry([github, gitlab])
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists({ ...EVERY, repository: { host: 'GitLab.Example', owner: 'group/sub', name: 'app' } }, controller.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(read.frames.at(-1)?.hosts.map(host => host.host)).toEqual(['gitlab.example'])
    expect(fake.calls.map(call => [call.host, call.filter, call.repository])).toEqual([
      ['gitlab.example', 'review-requested', { owner: 'group/sub', name: 'app' }],
      ['gitlab.example', 'authored', { owner: 'group/sub', name: 'app' }],
      ['gitlab.example', 'involved', { owner: 'group/sub', name: 'app' }],
    ])
    controller.abort()
    await read.done
  })

  it('keeps the sign-in command of a host that refuses the viewer, without asking for it again, until a read succeeds', async () => {
    vi.useFakeTimers()
    const fake = registry([github])
    const accepted = fake.answer
    fake.answer = refused
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists(EVERY, controller.signal))

    await vi.advanceTimersByTimeAsync(0)
    expect(read.frames.at(-1)?.hosts[0]).toEqual(expect.objectContaining({ signIn: 'gh auth login --hostname github.com', viewer: null }))
    lists.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.signIns).toEqual(['github.com'])
    fake.answer = accepted
    lists.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(read.frames.at(-1)?.hosts[0]).toEqual(expect.objectContaining({ signIn: null, viewer: 'octo' }))
    controller.abort()
    await read.done
  })

  it('lists a refused host without a sign-in command when its provider names none or cannot be asked', async () => {
    vi.useFakeTimers()
    const fake = registry([github])
    fake.answer = refused
    fake.answerSignIn = async () => await Promise.resolve(null)
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists(EVERY, controller.signal))

    await vi.advanceTimersByTimeAsync(0)
    expect(read.frames.at(-1)?.hosts[0]?.signIn).toBeNull()
    fake.answerSignIn = async () => await Promise.reject(new Error('no provider'))
    lists.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(read.frames.at(-1)?.hosts[0]?.signIn).toBeNull()
    expect(fake.signIns).toEqual(['github.com', 'github.com'])
    expect(fake.reported).toEqual([new Error('no provider')])
    controller.abort()
    await read.done
  })

  it('ends a stream whose sign-in command or count is still being read, without recording or reporting that read', async () => {
    vi.useFakeTimers()
    const fake = registry([github])
    fake.answer = refused
    fake.answerSignIn = pending
    fake.answerCount = pending
    const lists = hub(fake)
    const listing = new AbortController()
    const counting = new AbortController()
    const read = follow(lists.lists(EVERY, listing.signal))
    const counts = follow<ForgeReviewCountFrame>(lists.count(counting.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.signIns).toEqual(['github.com'])
    expect(fake.counts).toEqual(['github.com'])
    listing.abort()
    counting.abort()
    await Promise.all([read.done, counts.done])
    expect(read.frames.at(-1)?.hosts[0]?.signIn).toBeNull()
    expect(counts.frames).toEqual([{ reviewRequested: null }])
    expect(fake.reported).toEqual([])
  })

  it('lists a host whose provider offers no list with no lists and reads nothing on it', async () => {
    vi.useFakeTimers()
    const fake = registry([{ ...gitlab, filters: new Set() }])
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists(EVERY, controller.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(read.frames.at(-1)).toEqual({ hosts: [{ forge: 'gitlab', host: 'gitlab.example', viewer: null, signIn: null, lists: {} }], reading: false })
    expect(fake.calls).toEqual([])
    controller.abort()
    await read.done
  })

  it('reads the count of a failing host again later each time while the other hosts keep their cadence', async () => {
    vi.useFakeTimers()
    const fake = registry([github, gitlab])
    fake.answerCount = async host => await Promise.resolve(host === 'gitlab.example'
      ? { code: 'unavailable', message: 'down' } : new Map<ForgeViewerFilter, number>([['review-requested', 7]]))
    const lists = hub(fake)
    const controller = new AbortController()
    const counts = follow<ForgeReviewCountFrame>(lists.count(controller.signal))

    await vi.advanceTimersByTimeAsync(0)
    expect(fake.counts).toEqual(['github.com', 'gitlab.example'])
    expect(counts.frames.at(-1)).toEqual({ reviewRequested: 7 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fake.counts).toEqual(['github.com', 'gitlab.example', 'github.com'])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fake.counts).toEqual(['github.com', 'gitlab.example', 'github.com', 'github.com', 'gitlab.example'])
    lists.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.counts).toHaveLength(7)
    controller.abort()
    await counts.done
  })

  it('counts review requests from its own reads and from lists of every repository', async () => {
    vi.useFakeTimers()
    const fake = registry([github, { forge: 'other', hosts: ['other.example'], filters: new Set(['authored']), maxItems: 5 }])
    const lists = hub(fake)
    const controller = new AbortController()
    const counts = follow<ForgeReviewCountFrame>(lists.count(controller.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(counts.frames).toEqual([{ reviewRequested: null }, { reviewRequested: 7 }])
    expect(fake.counts).toEqual(['github.com'])
    const listing = new AbortController()
    const read = follow<ForgeReviewFrame>(lists.lists(EVERY, listing.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(counts.frames.at(-1)).toEqual({ reviewRequested: 3 })
    fake.answerCount = async () => await Promise.resolve({ code: 'unavailable', message: 'down' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fake.counts).toEqual(['github.com', 'github.com'])
    await vi.advanceTimersByTimeAsync(3_999)
    expect(fake.counts).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(fake.counts).toHaveLength(3)
    listing.abort()
    controller.abort()
    await Promise.all([read.done, counts.done])
  })

  it('keeps reading the count while another count stream lasts, and counts a host without review requests as zero', async () => {
    vi.useFakeTimers()
    const fake = registry([github])
    fake.answerCount = async () => await Promise.resolve(new Map<ForgeViewerFilter, number>([['authored', 2]]))
    const lists = hub(fake)
    const first = new AbortController()
    const second = new AbortController()
    const one = follow<ForgeReviewCountFrame>(lists.count(first.signal))
    const two = follow<ForgeReviewCountFrame>(lists.count(second.signal))
    await vi.advanceTimersByTimeAsync(0)
    expect(two.frames.at(-1)).toEqual({ reviewRequested: 0 })
    first.abort()
    await one.done
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fake.counts).toEqual(['github.com', 'github.com'])
    second.abort()
    await two.done
  })

  it('forgets hosts whose provider left, publishes that, and reads the hosts that remain', async () => {
    const fake = registry([github, gitlab])
    const lists = hub(fake)
    const controller = new AbortController()
    const read = follow(lists.lists(EVERY, controller.signal))
    const counting = new AbortController()
    const counts = follow(lists.count(counting.signal))
    await until(read, frame => !frame.reading && frame.hosts.every(host => host.viewer !== null))
    await until(counts, frame => frame.reviewRequested === 6)
    fake.sourcesNow = [github]
    lists.sourcesChanged()
    const changed = await until(read, frame => frame.hosts.length === 1)
    expect(changed.hosts[0]?.host).toBe('github.com')
    await until(counts, frame => frame.reviewRequested === 3)
    controller.abort()
    counting.abort()
    await Promise.all([read.done, counts.done])
  })

  it('ends every stream when disposed and opens none afterwards', async () => {
    const lists = new ViewerLists(registry([github]), timing)
    const read = follow(lists.lists(EVERY, new AbortController().signal))
    const counts = follow(lists.count(new AbortController().signal))
    await read.next(1)
    await lists.dispose()
    await Promise.all([read.done, counts.done])
    const after = follow(lists.lists(EVERY, new AbortController().signal))
    const afterCounts = follow(lists.count(new AbortController().signal))
    await Promise.all([after.done, afterCounts.done])
    expect([after.frames, afterCounts.frames]).toEqual([[], []])
  })

  it('refuses a stream whose signal already aborted', async () => {
    const lists = hub(registry([github]))
    const signal = AbortSignal.abort(new Error('closed'))
    await expect(follow(lists.lists(EVERY, signal)).done).rejects.toThrow('closed')
    await expect(follow(lists.count(signal)).done).rejects.toThrow('closed')
  })
})

describe('Reader', () => {
  it('keeps only the latest frame the reader has not taken and ends on abort', async () => {
    const controller = new AbortController()
    const reader = new Reader<number>(controller.signal)
    reader.push(1)
    reader.push(2)
    const iterator = reader.frames()[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 2 })
    const pending = iterator.next()
    controller.abort()
    await expect(pending).resolves.toEqual({ done: true, value: undefined })
    reader.push(3)
    reader.dispose()
  })
})

describe('review list states, order, and author', () => {
  const wait = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }

  it('reads the chosen states of a list at the same time and joins their change requests and sizes in list order', async () => {
    vi.useFakeTimers()
    const fake = registry([{ forge: 'github', hosts: ['github.com'], filters: new Set(['authored']), maxItems: 50 }])
    const gate = Promise.withResolvers<undefined>()
    fake.answer = async (query) => {
      await gate.promise
      return { viewer: 'octo', items: [{ ...summary(query.state === 'merged' ? 2 : 1), state: query.state }], total: query.state === 'merged' ? 40 : 3 }
    }
    const lists = hub(fake)
    const controller = new AbortController()
    // The states arrive in another order and with a repeat; the list holds open before merged.
    const read = follow(lists.lists({ repository: null, states: ['merged', 'open', 'merged'], order: 'oldest', author: 'turtle' }, controller.signal))
    await wait()
    // Both states are asked for before either answers.
    expect(fake.calls).toEqual([
      { host: 'github.com', filter: 'authored', repository: null, limit: 20, order: 'oldest', author: 'turtle', state: 'open' },
      { host: 'github.com', filter: 'authored', repository: null, limit: 20, order: 'oldest', author: 'turtle', state: 'merged' },
    ])
    gate.resolve(undefined)
    await wait()
    const list = read.frames.at(-1)?.hosts[0]?.lists.authored
    expect([list?.total, list?.items?.map(item => [item.ref.number, item.state])]).toEqual([43, [[1, 'open'], [2, 'merged']]])
    controller.abort()
    await read.done.catch(() => {})
  })

  it('fails a list whose second state fails, and reads no state at all for an empty choice', async () => {
    vi.useFakeTimers()
    const fake = registry([{ forge: 'github', hosts: ['github.com'], filters: new Set(['authored']), maxItems: 50 }])
    fake.answer = async query => await Promise.resolve(query.state === 'closed'
      ? { code: 'not-found', message: 'gone' } : { viewer: 'octo', items: [summary(1)], total: 1 })
    const lists = hub(fake)
    const controller = new AbortController()
    const failed = follow(lists.lists({ ...EVERY, states: ['open', 'closed'] }, controller.signal))
    await wait()
    expect(failed.frames.at(-1)?.hosts[0]?.lists.authored).toMatchObject({ items: null, failure: { code: 'not-found', message: 'gone' } })

    const before = fake.calls.length
    const none = follow(lists.lists({ ...EVERY, states: [] }, controller.signal))
    await wait()
    expect(fake.calls).toHaveLength(before)
    expect(none.frames.at(-1)?.hosts[0]).toMatchObject({ viewer: null, lists: { authored: { items: [], total: 0, failure: null } } })
    controller.abort()
    await Promise.all([failed.done.catch(() => {}), none.done.catch(() => {})])
  })

  it('shares one reader between streams of the same choice and counts review requests only from the open lists of every author', async () => {
    vi.useFakeTimers()
    const fake = registry([{ forge: 'github', hosts: ['github.com'], filters: new Set(['review-requested']), maxItems: 50 }])
    fake.answer = async query => await Promise.resolve({ viewer: 'octo', items: [], total: query.state === 'open' ? 5 : 100 })
    const lists = hub(fake)
    const controller = new AbortController()
    const count = follow(lists.count(controller.signal))
    const merged: ForgeReviewQuery = { ...EVERY, states: ['open', 'merged'] }
    const one = follow(lists.lists(merged, controller.signal))
    const two = follow(lists.lists({ ...merged, states: ['merged', 'open'] }, controller.signal))
    const mine = follow(lists.lists({ ...EVERY, author: 'octo' }, controller.signal))
    await wait()
    // Two streams of one choice read once; the author's stream reads apart, at the same time.
    expect(fake.calls.map(call => `${call.state} ${call.author}`).sort()).toEqual(['merged null', 'open null', 'open octo'])
    expect(one.frames.at(-1)?.hosts[0]?.lists['review-requested']?.total).toBe(105)
    expect(two.frames.at(-1)).toEqual(one.frames.at(-1))
    // Neither list is the open requests of every author, so the count stays the count read's 7.
    expect(count.frames.at(-1)).toEqual({ reviewRequested: 7 })
    controller.abort()
    await Promise.all([count, one, two, mine].map(async (read) => { await read.done.catch(() => {}) }))
  })
})
