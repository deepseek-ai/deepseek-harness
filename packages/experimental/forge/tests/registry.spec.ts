import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ForgeService, { changeRequestKey } from '../src/index.ts'
import type { ForgeReviewData, ForgeReviewWrite, ForgeThreadId } from '../src/types.ts'
import { demo, FakeProvider, forgeContext, provide, ref, snapshot } from './fake-provider.ts'

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

describe('forge registry', () => {
  it('reports an unsupported review provider and forwards a supported review unchanged', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal
    const request = { kind: 'review' as const, headSha: 'a'.repeat(40), event: 'comment' as const, body: 'Check the guard', comments: [] }
    await expect(ctx.forge.review.submitReview(ref(3), request, signal)).resolves.toMatchObject({ ok: false, code: 'unsupported' })
    const submitReview = vi.fn(async () => ({ ok: true as const, url: 'https://fake.test/Octo/Demo/change/3#review' }))
    Object.assign(provider, { submitReview })
    await expect(ctx.forge.review.submitReview(ref(3), request, signal)).resolves.toMatchObject({ ok: true })
    expect(submitReview).toHaveBeenCalledWith(ref(3), request, expect.any(AbortSignal))
  })

  it('rejects a backoff cap shorter than the active poll interval', async () => {
    ctx = new Context()
    await expect(ctx.plugin(ForgeService, { activeIntervalMs: 30_000, maxBackoffMs: 1_000 }))
      .rejects.toThrow('maxBackoffMs must be greater than or equal to activeIntervalMs')
  })

  it.each([1_000, 2_000])('accepts backoff cap %s at or above the active interval', async (maxBackoffMs) => {
    ctx = new Context()
    await ctx.plugin(ForgeService, { activeIntervalMs: 1_000, maxBackoffMs })
    expect(ctx.forge).toBeDefined()
  })

  it('resolves remotes and change request URLs through the provider that serves their host', async () => {
    ctx = await forgeContext()
    await provide(ctx, new FakeProvider('fake'))
    await provide(ctx, new FakeProvider('other'))

    expect(ctx.forge.repositoryFromRemote('fake://fake.test/Octo/Demo')).toEqual({ forge: 'fake', host: 'fake.test', owner: 'Octo', name: 'Demo' })
    expect(ctx.forge.changeRequestFromUrl('https://fake.test/Octo/Demo/change/7')).toEqual(ref(7))
    expect(ctx.forge.repositoryFromRemote('https://unknown.test/a/b')).toBeUndefined()
    expect(ctx.forge.changeRequestFromUrl('https://unknown.test/a/b/pull/1')).toBeUndefined()
    expect(ctx.forge.changeRequestFromUrl('https://other.test/a/b/change/2')).toEqual({ repository: { forge: 'other', host: 'other.test', owner: 'a', name: 'b' }, number: 2 })
  })

  it('refuses a provider that lists a host another provider serves, compared without case', async () => {
    ctx = await forgeContext()
    await provide(ctx, new FakeProvider('fake', ['fake.test', 'shared.test']))

    await expect(provide(ctx, new FakeProvider('other', ['other.test', 'Shared.TEST'])))
      .rejects.toThrow('forge: host "Shared.TEST" is already served by the "fake" provider')
    expect(ctx.forge.describe('other')).toBeUndefined()
  })

  it('describes the family of each registered provider', async () => {
    ctx = await forgeContext()
    await provide(ctx, new FakeProvider())

    expect(ctx.forge.describe('fake')).toEqual({ forge: 'fake', label: 'Fake', changeRequestNoun: 'pull-request' })
    expect(ctx.forge.describe('missing')).toBeUndefined()
  })

  it('delegates repository operations to the provider of their forge', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    provider.heads.set('Octo/Demo:topic', [ref(3)])
    provider.readinessResult = { state: 'unauthenticated', message: 'run gh auth login', signIn: { command: 'gh auth login' } }
    await provide(ctx, provider)
    const signal = new AbortController().signal

    expect(ctx.forge.changeRequestUrl(ref(3))).toBe('https://fake.test/Octo/Demo/change/3')
    await expect(ctx.forge.findByHead(demo, 'topic', signal)).resolves.toEqual([ref(3)])
    await expect(ctx.forge.readiness(demo, signal)).resolves.toEqual({ state: 'unauthenticated', message: 'run gh auth login', signIn: { command: 'gh auth login' } })
  })

  it('rejects operations for a forge without a provider', async () => {
    ctx = await forgeContext()
    const elsewhere = { ...demo, forge: 'missing' }
    const signal = new AbortController().signal

    expect(() => ctx!.forge.changeRequestUrl(ref(1, elsewhere))).toThrow('forge: no provider is registered for "missing"')
    await expect(ctx.forge.findByHead(elsewhere, 'topic', signal)).rejects.toThrow('forge: no provider is registered for "missing"')
    await expect(ctx.forge.readiness(elsewhere, signal)).rejects.toThrow('forge: no provider is registered for "missing"')
    await expect(ctx.forge.actions.markReady(ref(1, elsewhere), signal)).rejects.toThrow('forge: no provider is registered for "missing"')
    await expect(ctx.forge.actions.merge(ref(1, elsewhere), { method: 'squash', headSha: 'a'.repeat(40) }, signal))
      .rejects.toThrow('forge: no provider is registered for "missing"')
    await expect(ctx.forge.code.diff(ref(1, elsewhere), 'a'.repeat(40), signal)).rejects.toThrow('forge: no provider is registered for "missing"')
    await expect(ctx.forge.code.fileText(ref(1, elsewhere), 'a'.repeat(40), 'x', signal)).rejects.toThrow('forge: no provider is registered for "missing"')
    expect(() => ctx!.forge.code.fileUrl(ref(1, elsewhere), 'a'.repeat(40), 'x')).toThrow('forge: no provider is registered for "missing"')
  })

  it('reads complete check details when supported without changing polling state', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal
    await expect(ctx.forge.status.fetchChecks(ref(3), signal)).resolves.toMatchObject({ code: 'unavailable' })
    const result = snapshot(ref(3))
    const fetchChecks = vi.fn(async () => result)
    Object.assign(provider, { fetchChecks })
    await expect(ctx.forge.status.fetchChecks(ref(3), signal)).resolves.toEqual(result)
    expect(fetchChecks).toHaveBeenCalledWith(ref(3), expect.any(AbortSignal))
    expect(provider.fetches).toEqual([])
  })

  it('delegates change request reads to the provider of their forge', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    provider.readResult = 'diff --git a/x b/x'
    await provide(ctx, provider)
    const signal = new AbortController().signal

    await expect(ctx.forge.code.diff(ref(3), 'a'.repeat(40), signal)).resolves.toBe('diff --git a/x b/x')
    provider.readResult = { code: 'not-found', message: 'gone' }
    await expect(ctx.forge.code.fileText(ref(3), 'b'.repeat(40), 'src/a.ts', signal)).resolves.toEqual({ code: 'not-found', message: 'gone' })
    expect(ctx.forge.code.fileUrl(ref(3), 'b'.repeat(40), 'src/a.ts')).toBe(`https://fake.test/Octo/Demo/file/${'b'.repeat(40)}/src/a.ts`)
    expect(provider.actions).toEqual([`diff 3 ${'a'.repeat(40)}`, `text 3 ${'b'.repeat(40)} src/a.ts`])
  })

  it('reads commits and commit ranges only from a provider that implements both', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal
    const list = { headSha: 'b'.repeat(40), truncated: false, commits: [] }

    await expect(ctx.forge.code.commits(ref(3), signal)).resolves.toBeUndefined()
    await expect(ctx.forge.code.compare(ref(3), 'a'.repeat(40), 'b'.repeat(40), signal))
      .resolves.toEqual({ code: 'unavailable', message: 'This provider does not read commits' })
    const commits = vi.fn(async () => list)
    Object.assign(provider, { commits })
    await expect(ctx.forge.code.commits(ref(3), signal)).resolves.toBeUndefined()
    const compare = vi.fn(async () => 'diff --git a/x b/x')
    Object.assign(provider, { compare })
    await expect(ctx.forge.code.commits(ref(3), signal)).resolves.toBe(list)
    await expect(ctx.forge.code.compare(ref(3), 'a'.repeat(40), 'b'.repeat(40), signal)).resolves.toBe('diff --git a/x b/x')
    expect(commits).toHaveBeenCalledWith(ref(3), expect.any(AbortSignal))
    expect(compare).toHaveBeenCalledWith(ref(3), 'a'.repeat(40), 'b'.repeat(40), expect.any(AbortSignal))
  })

  it('delegates review reads to the provider of their forge and reports a provider without them as unsupported', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal

    await expect(ctx.forge.review.readReview(ref(3), 'a'.repeat(40), signal))
      .resolves.toEqual({ code: 'unsupported', message: 'This provider does not support review reads' })
    const review: ForgeReviewData = {
      headSha: 'a'.repeat(40), viewer: 'octo', threads: [], truncated: false, pendingReview: null, viewerCanReview: false, reviewEvents: [],
    }
    const readReview = vi.fn(async () => review)
    Object.assign(provider, { readReview })
    await expect(ctx.forge.review.readReview(ref(3), 'a'.repeat(40), signal)).resolves.toBe(review)
    expect(readReview).toHaveBeenCalledWith(ref(3), 'a'.repeat(40), expect.any(AbortSignal))
  })

  it('delegates review writes to the provider of their forge and reports a provider without them as unsupported', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal
    const write: ForgeReviewWrite = { kind: 'resolve', headSha: 'a'.repeat(40), thread: 'thread-1' as ForgeThreadId, resolved: true }

    await expect(ctx.forge.review.writeReview(ref(3), write, signal))
      .resolves.toEqual({ ok: false, code: 'unsupported', message: 'This provider does not support review writes' })
    const writeReview = vi.fn(async () => ({ ok: true as const }))
    Object.assign(provider, { writeReview })
    await expect(ctx.forge.review.writeReview(ref(3), write, signal)).resolves.toEqual({ ok: true })
    expect(writeReview).toHaveBeenCalledWith(ref(3), write, expect.any(AbortSignal))
  })

  it('reads and saves viewed marks only through a provider that implements both', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal
    const marks = { headSha: 'a'.repeat(40), files: { 'src/a.ts': 'viewed' as const }, truncated: false }
    const request = { path: 'src/a.ts', viewed: true, headSha: 'a'.repeat(40) }

    await expect(ctx.forge.review.viewedFiles(ref(3), 'a'.repeat(40), signal)).resolves.toBeUndefined()
    await expect(ctx.forge.review.setViewed(ref(3), request, signal)).resolves.toEqual({ code: 'failed', message: 'This provider keeps no viewed marks' })
    const viewedFiles = vi.fn(async () => marks)
    Object.assign(provider, { viewedFiles })
    await expect(ctx.forge.review.viewedFiles(ref(3), 'a'.repeat(40), signal)).resolves.toBeUndefined()
    const setViewed = vi.fn(async () => undefined)
    Object.assign(provider, { setViewed })
    await expect(ctx.forge.review.viewedFiles(ref(3), 'a'.repeat(40), signal)).resolves.toBe(marks)
    await expect(ctx.forge.review.setViewed(ref(3), request, signal)).resolves.toBeUndefined()
    expect(viewedFiles).toHaveBeenCalledWith(ref(3), 'a'.repeat(40), expect.any(AbortSignal))
    expect(setViewed).toHaveBeenCalledWith(ref(3), request, expect.any(AbortSignal))
  })

  it('fails the overview actions of a provider without them and forwards them to one with them', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal
    const rerun = { headSha: 'a'.repeat(40) }
    const reviewers = { reviewers: [{ kind: 'user' as const, login: 'mona' }] }
    const update = { method: 'rebase' as const, headSha: 'a'.repeat(40) }

    await expect(ctx.forge.actions.rerunChecks(ref(3), rerun, signal)).resolves.toEqual({ code: 'failed', message: 'This provider reruns no checks' })
    await expect(ctx.forge.actions.requestReviews(ref(3), reviewers, signal)).resolves.toEqual({ code: 'failed', message: 'This provider requests no reviews' })
    await expect(ctx.forge.actions.reviewerCandidates(ref(3), 'mo', signal))
      .resolves.toEqual({ code: 'unsupported', message: 'This provider requests no reviews' })
    await expect(ctx.forge.actions.updateBranch(ref(3), update, signal)).resolves.toEqual({ code: 'failed', message: 'This provider updates no branches' })
    const auto = { enabled: true as const, method: 'squash' as const, headSha: 'a'.repeat(40) }
    await expect(ctx.forge.actions.setAutoMerge(ref(3), auto, signal)).resolves.toEqual({ code: 'failed', message: 'This provider sets no automatic merge' })
    await expect(ctx.forge.actions.changeState(ref(3), 'close', signal)).resolves.toEqual({ code: 'failed', message: 'This provider changes no state' })
    // Requests need both halves of the review request capability.
    const requestReviews = vi.fn(async () => undefined)
    Object.assign(provider, { requestReviews })
    await expect(ctx.forge.actions.requestReviews(ref(3), reviewers, signal)).resolves.toMatchObject({ code: 'failed' })
    await expect(ctx.forge.actions.reviewerCandidates(ref(3), 'mo', signal)).resolves.toMatchObject({ code: 'unsupported' })

    const candidates = [{ login: 'mona', name: 'Mona', avatarUrl: null, suggested: true }]
    const reviewerCandidates = vi.fn(async () => candidates)
    const rerunChecks = vi.fn(async () => undefined)
    const updateBranch = vi.fn(async () => ({ code: 'stale' as const, message: 'moved' }))
    const setAutoMerge = vi.fn(async () => undefined)
    const changeState = vi.fn(async () => undefined)
    Object.assign(provider, { reviewerCandidates, rerunChecks, updateBranch, setAutoMerge, changeState })
    await expect(ctx.forge.actions.changeState(ref(3), 'reopen', signal)).resolves.toBeUndefined()
    expect(changeState).toHaveBeenCalledWith(ref(3), 'reopen', expect.any(AbortSignal))
    await expect(ctx.forge.actions.setAutoMerge(ref(3), auto, signal)).resolves.toBeUndefined()
    await expect(ctx.forge.actions.setAutoMerge(ref(3), { enabled: false }, signal)).resolves.toBeUndefined()
    expect(setAutoMerge.mock.calls)
      .toEqual([[ref(3), auto, expect.any(AbortSignal)], [ref(3), { enabled: false }, expect.any(AbortSignal)]])
    await expect(ctx.forge.actions.rerunChecks(ref(3), rerun, signal)).resolves.toBeUndefined()
    await expect(ctx.forge.actions.requestReviews(ref(3), reviewers, signal)).resolves.toBeUndefined()
    await expect(ctx.forge.actions.reviewerCandidates(ref(3), 'mo', signal)).resolves.toBe(candidates)
    await expect(ctx.forge.actions.updateBranch(ref(3), update, signal)).resolves.toEqual({ code: 'stale', message: 'moved' })
    expect(rerunChecks).toHaveBeenCalledWith(ref(3), rerun, expect.any(AbortSignal))
    expect(requestReviews).toHaveBeenCalledWith(ref(3), reviewers, expect.any(AbortSignal))
    expect(reviewerCandidates).toHaveBeenCalledWith(ref(3), 'mo', expect.any(AbortSignal))
    expect(updateBranch).toHaveBeenCalledWith(ref(3), update, expect.any(AbortSignal))
  })

  it('delegates change request actions to the provider of their forge and returns its outcome', async () => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    await provide(ctx, provider)
    const signal = new AbortController().signal

    await expect(ctx.forge.actions.markReady(ref(3), signal)).resolves.toBeUndefined()
    provider.actionResult = { code: 'stale', message: 'Head branch was modified' }
    await expect(ctx.forge.actions.merge(ref(3), { method: 'rebase', headSha: 'b'.repeat(40) }, signal))
      .resolves.toEqual({ code: 'stale', message: 'Head branch was modified' })
    expect(provider.actions).toEqual(['ready 3', `merge 3 rebase ${'b'.repeat(40)}`])
  })

  it('refuses a second provider for the same forge', async () => {
    ctx = await forgeContext()
    await provide(ctx, new FakeProvider())

    await expect(provide(ctx, new FakeProvider())).rejects.toThrow('forge: a provider for "fake" is already registered')
  })

  it('removes a provider when its contributing fiber is disposed', async () => {
    ctx = await forgeContext()
    const fiber = await provide(ctx, new FakeProvider())
    expect(ctx.forge.changeRequestFromUrl('https://fake.test/Octo/Demo/change/1')).toBeDefined()

    await fiber.dispose()

    expect(ctx.forge.changeRequestFromUrl('https://fake.test/Octo/Demo/change/1')).toBeUndefined()
    expect(ctx.forge.repositoryFromRemote('fake://fake.test/Octo/Demo')).toBeUndefined()
  })

  it('removes a provider through the disposer that register returns', async () => {
    ctx = await forgeContext()
    const unregister = ctx.forge.register(new FakeProvider())
    expect(ctx.forge.repositoryFromRemote('fake://fake.test/Octo/Demo')).toBeDefined()

    await unregister()

    expect(ctx.forge.repositoryFromRemote('fake://fake.test/Octo/Demo')).toBeUndefined()
  })

  it('builds case-insensitive keys from forge, host, owner, name, and number', () => {
    const upper = changeRequestKey(ref(9, { forge: 'fake', host: 'FAKE.test', owner: 'OCTO', name: 'DEMO' }))

    expect(upper).toBe('fake:fake.test/octo/demo#9')
    expect(changeRequestKey(ref(9))).toBe(upper)
  })

  it.each([
    ['activeIntervalMs', 0],
    ['idleIntervalMs', -1],
    ['maxBackoffMs', 1.5],
    ['fetchTimeoutMs', 2_147_483_648],
  ])('rejects %s = %s at load', async (key, value) => {
    ctx = new Context()

    await expect(ctx.plugin(ForgeService, { [key]: value })).rejects.toThrow(`forge: ${key} must be a positive integer no greater than 2147483647`)
  })
})
