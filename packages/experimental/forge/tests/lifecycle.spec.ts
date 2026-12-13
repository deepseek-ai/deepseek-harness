import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ChangeRequestUpdate, ForgeProvider, ForgeReadiness, ForgeStatusProvider } from '../src/types.ts'
import ForgeService, { changeRequestKey } from '../src/index.ts'
import { demo, FakeProvider, forgeContext, provide, ref, snapshot } from './fake-provider.ts'

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  vi.useRealTimers()
})

it('cancels and drains a provider fetch before its fiber finishes unloading', async () => {
  vi.useFakeTimers()
  ctx = await forgeContext()
  const provider = new FakeProvider()
  const result = Promise.withResolvers<Awaited<ReturnType<ForgeStatusProvider['fetch']>>>()
  const aborted = Promise.withResolvers<undefined>()
  provider.fetchImpl = (_refs, signal) => {
    signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
    return result.promise
  }
  const fiber = await provide(ctx, provider)
  const updates: ChangeRequestUpdate[] = []
  ctx.forge.status.watch(ref(1), (update) => { updates.push(update) })
  let disposed = false
  try {
    await vi.advanceTimersByTimeAsync(0)
    const disposal = fiber.dispose().then(() => { disposed = true })
    await aborted.promise
    expect(disposed).toBe(false)
    expect(provider.signals[0]?.aborted).toBe(true)
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ failure: { code: 'unavailable' } })

    result.resolve(new Map([[changeRequestKey(ref(1)), snapshot(ref(1), { state: 'closed' })]]))
    await disposal
    await vi.advanceTimersByTimeAsync(0)
    expect(updates).toHaveLength(1)
    expect(ctx.forge.status.latest(ref(1))).toMatchObject({ failure: { code: 'unavailable' } })
  } finally {
    result.resolve(new Map())
  }
})

it.each(['provider', 'service'] as const)('cancels and drains head lookups when the %s stops', async (owner) => {
  ctx = await forgeContext()
  const provider: ForgeProvider = new FakeProvider()
  const result = Promise.withResolvers<Awaited<ReturnType<ForgeProvider['findByHead']>>>()
  const aborted = Promise.withResolvers<undefined>()
  vi.spyOn(provider, 'findByHead').mockImplementation((_repository, _branch, signal) => {
    signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
    return result.promise
  })
  const fiber = await provide(ctx, provider)
  const lookup = ctx.forge.findByHead(demo, 'topic', new AbortController().signal)
  const rejected = expect(lookup).rejects.toThrow(owner === 'provider' ? 'was unregistered' : /disposed|unregistered/)
  let disposed = false
  try {
    const disposal = (owner === 'provider' ? fiber : ctx.fiber).dispose().then(() => { disposed = true })
    await aborted.promise
    expect(disposed).toBe(false)
    result.resolve([ref(3)])
    await rejected
    await disposal
    expect(disposed).toBe(true)
  } finally {
    result.resolve([])
    await rejected
  }
})

it('does not invoke a provider for an already cancelled lookup', async () => {
  ctx = await forgeContext()
  const provider = new FakeProvider()
  const lookup = vi.spyOn(provider, 'findByHead')
  await provide(ctx, provider)
  await expect(ctx.forge.findByHead(demo, 'topic', AbortSignal.abort(new Error('caller stopped')))).rejects.toThrow('caller stopped')
  expect(lookup).not.toHaveBeenCalled()
})

it('contains failed registry observers and still notifies other observers', async () => {
  ctx = await forgeContext()
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const notified = Promise.withResolvers<string>()
  ctx.on('forge/providers-changed', () => { throw new Error('observer failed') })
  ctx.on('forge/providers-changed', (forge) => { notified.resolve(forge) })
  await provide(ctx, new FakeProvider())
  expect(await notified.promise).toBe('fake')
  await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith(expect.stringContaining('provider change listener failed')) })
})

it('immediately polls existing watches only for the provider being registered', async () => {
  vi.useFakeTimers()
  ctx = await forgeContext()
  const updates: ChangeRequestUpdate[] = []
  ctx.forge.status.watch(ref(1), (update) => { updates.push(update) })
  ctx.forge.status.watch(ref(2, { ...demo, forge: 'other' }), () => {})
  await vi.advanceTimersByTimeAsync(0)
  expect(updates.at(-1)).toMatchObject({ failure: { code: 'unavailable' } })
  const provider = new FakeProvider()
  provider.results.set(changeRequestKey(ref(1)), snapshot(ref(1)))
  await provide(ctx, provider)
  await vi.advanceTimersByTimeAsync(0)
  expect(provider.fetches).toEqual([[ref(1)]])
  expect(updates.at(-1)).toMatchObject({ snapshot: snapshot(ref(1)) })
})

it('does not announce provider withdrawal after its registry has stopped', async () => {
  ctx = new Context()
  const service = ctx.plugin(ForgeService)
  await service
  const observer = vi.fn()
  ctx.on('forge/providers-changed', observer)
  const unregister = ctx.forge.register(new FakeProvider())
  await service.dispose()
  await unregister()
  expect(observer).toHaveBeenCalledTimes(1)
})

it('replaces a registered provider in one step and polls its watches at once', async () => {
  vi.useFakeTimers()
  ctx = await forgeContext()
  const first = new FakeProvider()
  first.results.set(changeRequestKey(ref(1)), snapshot(ref(1)))
  const registration = ctx.forge.register(first)
  const titles: string[] = []
  ctx.forge.status.watch(ref(1), (update) => { titles.push('snapshot' in update ? update.snapshot.title : update.failure.code) })
  await vi.advanceTimersByTimeAsync(0)
  const changes: string[] = []
  ctx.on('forge/providers-changed', (forge) => { changes.push(forge) })
  const second = new FakeProvider('fake', ['fake.test', 'second.test'])
  second.results.set(changeRequestKey(ref(1)), snapshot(ref(1), { title: 'Read by the second provider' }))

  registration.replace(second)

  expect(ctx.forge.repositoryFromRemote('fake://second.test/Octo/Demo')).toEqual({ ...demo, host: 'second.test' })
  await vi.advanceTimersByTimeAsync(0)
  expect(first.fetches).toEqual([[ref(1)]])
  expect(second.fetches).toEqual([[ref(1)]])
  expect(titles).toEqual(['Change 1', 'Read by the second provider'])
  expect(changes).toEqual(['fake'])

  await registration()
  expect(ctx.forge.repositoryFromRemote('fake://second.test/Octo/Demo')).toBeUndefined()
})

it('cancels the calls of a replaced provider and waits for them when the registration ends', async () => {
  ctx = await forgeContext()
  const first: ForgeProvider = new FakeProvider()
  const result = Promise.withResolvers<Awaited<ReturnType<ForgeProvider['findByHead']>>>()
  const aborted = Promise.withResolvers<undefined>()
  vi.spyOn(first, 'findByHead').mockImplementation((_repository, _branch, signal) => {
    signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
    return result.promise
  })
  const registration = ctx.forge.register(first)
  const lookup = ctx.forge.findByHead(demo, 'topic', new AbortController().signal)
  const rejected = expect(lookup).rejects.toThrow('forge: provider "fake" was replaced')
  let disposed = false
  try {
    registration.replace(new FakeProvider())
    await aborted.promise
    const disposal = registration().then(() => { disposed = true })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(disposed).toBe(false)
    result.resolve([ref(3)])
    await rejected
    await disposal
    expect(disposed).toBe(true)
  } finally {
    result.resolve([])
    await rejected
  }
})

it('probes the successor when a provider is replaced during its readiness probe', async () => {
  ctx = await forgeContext()
  const first: ForgeProvider = new FakeProvider()
  const entered = Promise.withResolvers<undefined>()
  const held = Promise.withResolvers<ForgeReadiness>()
  vi.spyOn(first, 'readiness').mockImplementation(async () => {
    entered.resolve(undefined)
    return await held.promise
  })
  const second = new FakeProvider()
  second.readinessResult = { state: 'unauthenticated', message: 'run fake auth login', signIn: { command: 'fake auth login' } }
  const registration = ctx.forge.register(first)
  const probed = ctx.forge.readiness(demo, new AbortController().signal)
  await entered.promise

  registration.replace(second)
  held.resolve({ state: 'ready', message: null, signIn: null })

  await expect(probed).resolves.toEqual(second.readinessResult)
})

it('rejects a readiness probe its caller cancelled while the provider was replaced', async () => {
  ctx = await forgeContext()
  const first: ForgeProvider = new FakeProvider()
  const entered = Promise.withResolvers<undefined>()
  vi.spyOn(first, 'readiness').mockImplementation(async (_host, signal) => {
    entered.resolve(undefined)
    return await new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true }) })
  })
  const registration = ctx.forge.register(first)
  const caller = new AbortController()
  const probed = expect(ctx.forge.readiness(demo, caller.signal)).rejects.toThrow('cancelled by the caller')
  await entered.promise

  caller.abort(new Error('cancelled by the caller'))
  registration.replace(new FakeProvider())

  await probed
})

it('forgets a replaced provider\'s call once it finishes', async () => {
  ctx = await forgeContext()
  const first: ForgeProvider = new FakeProvider()
  const result = Promise.withResolvers<Awaited<ReturnType<ForgeProvider['findByHead']>>>()
  vi.spyOn(first, 'findByHead').mockReturnValue(result.promise)
  const registration = ctx.forge.register(first)
  const rejected = expect(ctx.forge.findByHead(demo, 'topic', new AbortController().signal)).rejects.toThrow('was replaced')
  registration.replace(new FakeProvider())

  result.resolve([])
  await rejected

  await expect(registration()).resolves.toBeUndefined()
})

it('keeps the registered provider when its replacement is refused', async () => {
  ctx = await forgeContext()
  ctx.forge.register(new FakeProvider('other', ['other.test']))
  const registration = ctx.forge.register(new FakeProvider())
  const observer = vi.fn()
  ctx.on('forge/providers-changed', observer)

  expect(() => { registration.replace(new FakeProvider('other', ['third.test'])) })
    .toThrow('forge: the registration of "fake" cannot serve "other"')
  expect(() => { registration.replace(new FakeProvider('fake', ['fake.test', 'OTHER.test'])) })
    .toThrow('forge: host "OTHER.test" is already served by the "other" provider')

  expect(ctx.forge.repositoryFromRemote('fake://fake.test/Octo/Demo')).toEqual(demo)
  expect(ctx.forge.repositoryFromRemote('fake://other.test/Octo/Demo')).toMatchObject({ forge: 'other' })
  await Promise.resolve()
  expect(observer).not.toHaveBeenCalled()
})

it('refuses to replace the provider of a withdrawn registration', async () => {
  ctx = await forgeContext()
  const registration = ctx.forge.register(new FakeProvider())
  await registration()

  expect(() => { registration.replace(new FakeProvider()) }).toThrow('forge: the withdrawn registration of "fake" cannot replace its provider')
  expect(ctx.forge.repositoryFromRemote('fake://fake.test/Octo/Demo')).toBeUndefined()
})

it.each(['readiness', 'markReady', 'merge', 'diff', 'fileText', 'submitReview', 'fetchChecks', 'commits', 'compare'] as const)(
  'cancels and drains %s when its provider stops', async (method) => {
    ctx = await forgeContext()
    const provider = new FakeProvider()
    const entered = Promise.withResolvers<undefined>()
    const aborted = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const hold = async (signal: AbortSignal): Promise<void> => {
      signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
      entered.resolve(undefined)
      await release.promise
    }
    vi.spyOn(provider, 'readiness').mockImplementation(async (_host, signal) => {
      await hold(signal); return { state: 'ready', message: null, signIn: null }
    })
    vi.spyOn(provider.actions, 'markReady').mockImplementation(async (_ref, signal) => { await hold(signal); return undefined })
    vi.spyOn(provider.actions, 'merge').mockImplementation(async (_ref, _request, signal) => { await hold(signal); return undefined })
    vi.spyOn(provider.code, 'diff').mockImplementation(async (_ref, _headSha, signal) => { await hold(signal); return 'diff' })
    vi.spyOn(provider.code, 'fileText').mockImplementation(async (_ref, _commit, _path, signal) => { await hold(signal); return 'file' })
    provider.review = {
      submitReview: async (_ref, _request, signal) => { await hold(signal); return { ok: true, url: 'https://fake.test/review' } },
    }
    provider.status.fetchChecks = async (target, signal) => { await hold(signal); return snapshot(target) }
    provider.code.history = {
      commits: async (_ref, signal) => { await hold(signal); return { headSha: 'a'.repeat(40), commits: [], truncated: false } },
      compare: async (_ref, _base, _head, signal) => { await hold(signal); return 'diff' },
    }
    const fiber = await provide(ctx, provider)
    const service = ctx.forge
    const signal = new AbortController().signal
    const calls = {
      fetchChecks: () => service.status.fetchChecks(ref(1), signal),
      submitReview: () => service.review.submitReview(ref(1), { kind: 'review', headSha: 'a'.repeat(40), event: 'approve', body: '', comments: [] }, signal),
      readiness: () => service.readiness(demo, signal),
      markReady: () => service.actions.markReady(ref(1), signal),
      merge: () => service.actions.merge(ref(1), { method: 'squash', headSha: 'a'.repeat(40) }, signal),
      diff: () => service.code.diff(ref(1), 'a'.repeat(40), signal),
      fileText: () => service.code.fileText(ref(1), 'a'.repeat(40), 'file.txt', signal),
      commits: () => service.code.commits(ref(1), signal),
      compare: () => service.code.compare(ref(1), 'a'.repeat(40), 'b'.repeat(40), signal),
    }
    const rejected = expect(calls[method]()).rejects.toThrow('was unregistered')
    let disposed = false
    try {
      await entered.promise
      const disposal = fiber.dispose().then(() => { disposed = true })
      await aborted.promise
      expect(disposed).toBe(false)
      release.resolve(undefined)
      await rejected
      await disposal
    } finally {
      release.resolve(undefined)
      await rejected
    }
  },
)

it('a check-detail deadline does not replace successfully polled snapshots', async () => {
  vi.useFakeTimers()
  ctx = await forgeContext({ fetchTimeoutMs: 30 })
  const provider = new FakeProvider()
  const a = snapshot(ref(1))
  const b = snapshot(ref(2))
  vi.spyOn(provider.status, 'fetch').mockResolvedValue(new Map([[changeRequestKey(ref(1)), a], [changeRequestKey(ref(2)), b]]))
  provider.status.fetchChecks = (_target, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new Error(String(signal.reason))) }, { once: true })
  })
  await provide(ctx, provider)
  const first: ChangeRequestUpdate[] = []
  const second: ChangeRequestUpdate[] = []
  ctx.forge.status.watch(ref(1), (update) => { first.push(update) })
  ctx.forge.status.watch(ref(2), (update) => { second.push(update) })
  await vi.advanceTimersByTimeAsync(0)
  expect(first.at(-1)).toMatchObject({ snapshot: a })
  expect(second.at(-1)).toMatchObject({ snapshot: b })
  const beforeRefresh = second.length
  const rejected = expect(ctx.forge.status.fetchChecks(ref(1), new AbortController().signal)).rejects.toThrow('FORGE_FETCH_TIMEOUT')
  ctx.forge.status.refresh(ref(2))
  await vi.advanceTimersByTimeAsync(0)
  expect(second.length).toBe(beforeRefresh + 1)
  const initialCounts = [first.length, second.length]
  await vi.advanceTimersByTimeAsync(30)
  await rejected
  expect([first.length, second.length]).toEqual(initialCounts)
  expect(ctx.forge.status.latest(ref(2))).toMatchObject({ snapshot: b })
})
