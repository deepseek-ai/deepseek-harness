/** Shared route selection through live Loader configuration. */
import z from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import AuxiliaryModel, { type AuxiliarySlot } from '../src/index.ts'
import * as Slot from '../src/slot.ts'
import { liveConfig, omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'

class CatalogAdapter extends LlmAdapter {
  constructor(private readonly models: readonly string[]) { super() }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return this.models.map(id => ({ provider, id, name: id }))
  }

  override async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function fixture(config: object = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  const live = await liveConfig(ctx, AuxiliaryModel, config)
  function register(provider: string, models: readonly string[]) {
    const adapter = new CatalogAdapter(models)
    const release = ctx.llm.registerAdapter([provider], adapter)
    onTestFinished(release)
    return adapter
  }
  const slot = AuxiliaryModel.bindSlot(ctx, task)
  await ctx.fiber.await()
  return { ctx, live, register, slot }
}

function row(ctx: Context, taskId: string, config: object = {}) {
  return liveConfig(ctx, { ...Slot, name: 'auxiliary-model-' + taskId }, config)
}

const task = { id: 'summary', label: 'Summary', defaultModel: 'auxiliary', defaultEffort: 'inherit' } as const
const chat = { provider: 'chat-provider', model: 'chat-model' }
const summaryTask = { ...task, settingsNs: 'auxiliary-model-summary' }

describe('auxiliary model selection', () => {
  it('prefers advertised account Flash regardless of provider registration order', async () => {
    const { slot, register } = await fixture()
    const official = register('deepseek-official', ['deepseek-flash'])
    register('deepseek-account', ['deepseek-flash'])
    const listing = vi.spyOn(official, 'listModels')
    expect((await slot.resolve(chat)).route).toMatchObject({ provider: 'deepseek-account', model: 'deepseek-flash' })
    expect(listing).not.toHaveBeenCalled()
  })

  it('uses API-key Flash when the account has no advertised Flash alias', async () => {
    const { slot, register } = await fixture()
    register('deepseek-account', ['deepseek-v4-flash', 'deepseek-v4-pro'])
    register('deepseek-official', ['deepseek-flash'])
    expect((await slot.resolve(chat)).route).toMatchObject({ provider: 'deepseek-official', model: 'deepseek-flash' })
  })

  it('uses the supplied chat route when official catalogs contain no Flash alias', async () => {
    const { slot, register } = await fixture()
    register('deepseek-account', [])
    register('deepseek-official', ['deepseek-v4-flash'])
    register(chat.provider, [chat.model])
    expect((await slot.resolve(chat)).route).toMatchObject({ provider: chat.provider, model: chat.model })
  })

  it('returns only the route and leaves capability preparation to the caller', async () => {
    const { slot, register } = await fixture()
    const adapter = register(chat.provider, [chat.model])
    const lookup = vi.spyOn(adapter, 'resolveModel')
    const fallback = { ...chat, maxTokens: 8 }
    expect((await slot.resolve(fallback)).route).toEqual(chat)
    expect(lookup).not.toHaveBeenCalled()
  })

  it('reports missing configuration when neither an official candidate nor a chat route exists', async () => {
    const { slot } = await fixture()
    await expect(slot.resolve()).rejects.toMatchObject({ name: 'AuxiliaryModelError', code: 'AUXILIARY_MODEL_UNAVAILABLE' })
  })

  it('reads conversation history only for a route that needs it', async () => {
    const { slot, register, live } = await fixture({ model: chat })
    const read = vi.fn(async () => chat)
    expect((await slot.resolve(read)).route).toEqual(chat)
    await live.replace({})
    expect(read).not.toHaveBeenCalled()
    expect((await slot.resolve(read)).route).toEqual(chat)
    register('deepseek-account', ['deepseek-flash'])
    expect((await slot.resolve(read)).route.model).toBe('deepseek-flash')
    expect(read).toHaveBeenCalledOnce()
    await live.fiber.dispose()
    expect((await slot.resolve(read)).route).toEqual(chat)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('shares a pending Flash lookup without reusing a settled listing', async () => {
    const { ctx, slot } = await fixture()
    const listing = vi.spyOn(ctx.llm, 'isModelInCatalog').mockResolvedValue(true)
    const caller = new AbortController()
    const first = slot.resolve(chat, caller.signal)
    const second = slot.resolve(chat)
    caller.abort(new Error('stop one task'))
    await expect(first).rejects.toBe(caller.signal.reason)
    expect((await second).route.provider).toBe('deepseek-account')
    expect(listing).toHaveBeenCalledOnce()
    await slot.resolve(chat)
    expect(listing).toHaveBeenCalledTimes(2)
  })

  it('starts a new discovery after an adapter change while earlier callers finish', async () => {
    const { ctx, slot, register } = await fixture()
    const first = Promise.withResolvers<boolean>()
    onTestFinished(() => { first.resolve(true) })
    const lookup = vi.spyOn(ctx.llm, 'isModelInCatalog').mockReturnValueOnce(first.promise).mockResolvedValue(true)
    const pending = slot.resolve(chat)
    register('deepseek-account', ['deepseek-flash'])
    const second = slot.resolve(chat)
    expect(lookup).toHaveBeenCalledTimes(2)
    first.resolve(true)
    await Promise.all([pending, second])
  })

  it('propagates discovery errors without trying the API-key or chat route', async () => {
    const { slot, register } = await fixture()
    const account = register('deepseek-account', ['deepseek-flash'])
    const official = register('deepseek-official', ['deepseek-flash'])
    vi.spyOn(account, 'listModels').mockRejectedValue(new LlmError('catalog unavailable', 'SERVER'))
    const listing = vi.spyOn(official, 'listModels')
    await expect(slot.resolve(chat)).rejects.toMatchObject({ code: 'SERVER' })
    expect(listing).not.toHaveBeenCalled()
  })

  it('keeps explicit routes unchanged and leaves unavailable-provider errors to request preparation', async () => {
    const { ctx, slot, register, live } = await fixture({ model: chat })
    const account = register('deepseek-account', ['deepseek-flash'])
    register(chat.provider, [])
    const listing = vi.spyOn(account, 'listModels')
    expect((await slot.resolve()).route).toMatchObject({ provider: chat.provider, model: chat.model })
    expect(listing).not.toHaveBeenCalled()
    await live.replace({ model: { provider: 'missing', model: 'model' } })
    const { route } = await slot.resolve(chat)
    expect(route).toEqual({ provider: 'missing', model: 'model' })
    await expect(ctx.llm.prepareCall(route)).rejects.toMatchObject({ code: 'NO_ADAPTER' })
  })

  it('keeps an in-flight selection stable and applies live changes to the next call', async () => {
    const { slot, register, live } = await fixture()
    const account = register('deepseek-account', [])
    register(chat.provider, [chat.model])
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<readonly LlmModelInfo[]>()
    vi.spyOn(account, 'listModels').mockImplementationOnce(() => {
      entered.resolve(undefined)
      return release.promise
    })
    const fallback = { ...chat }
    const pending = slot.resolve(fallback)
    onTestFinished(async () => {
      release.resolve([])
      await pending
    })
    await entered.promise
    fallback.model = 'changed'
    await live.replace({ model: { provider: chat.provider, model: 'next-model' } })
    release.resolve([])
    expect((await pending).route).toMatchObject({ provider: chat.provider, model: chat.model })
    expect((await slot.resolve()).route).toMatchObject({ provider: chat.provider, model: 'next-model' })
    expect(live.entry.fiber).toBe(live.fiber)
  })

  it('honors cancellation before and during discovery', async () => {
    const { slot, register } = await fixture()
    const account = register('deepseek-account', ['deepseek-flash'])
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    const listing = vi.spyOn(account, 'listModels')
    await expect(slot.resolve(chat, controller.signal)).rejects.toThrow('cancelled')
    expect(listing).not.toHaveBeenCalled()
    const during = new AbortController()
    listing.mockImplementationOnce(async () => {
      during.abort(new Error('cancelled during discovery'))
      return []
    })
    await expect(slot.resolve(chat, during.signal)).rejects.toThrow('cancelled during discovery')
  })

  it('never starts a second catalog read after the caller cancels at account lookup completion', async () => {
    const { ctx, slot } = await fixture()
    const account = Promise.withResolvers<boolean>()
    const controller = new AbortController()
    const lookup = vi.spyOn(ctx.llm, 'isModelInCatalog').mockReturnValueOnce(account.promise).mockResolvedValue(false)
    const result = slot.resolve(chat, controller.signal)
    // Cancel between settlement of the catalog wait and the selector resuming.
    account.resolve(false)
    await account.promise
    await Promise.resolve()
    controller.abort(new Error('stop before API-key discovery'))
    await expect(result).rejects.toBe(controller.signal.reason)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('ends cancellation promptly while retaining ownership of a pending catalog read', async () => {
    const { slot, register, live } = await fixture()
    const account = register('deepseek-account', [])
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<readonly LlmModelInfo[]>()
    onTestFinished(() => { release.resolve([]) })
    vi.spyOn(account, 'listModels').mockImplementationOnce(() => { entered.resolve(undefined); return release.promise })
    const caller = new AbortController(), reason = new Error('caller stopped discovery')
    const selected = slot.resolve(chat, caller.signal)
    const outcome = expect(selected).rejects.toBe(reason)
    await entered.promise
    caller.abort(reason)
    await outcome
    let disposed = false
    const disposal = live.fiber.dispose().then(() => { disposed = true })
    await Promise.resolve()
    expect(disposed).toBe(false)
    release.resolve([])
    await disposal
    expect(disposed).toBe(true)
  })

  it('shares effort only with tasks following the auxiliary model, with local effort first', async () => {
    const { ctx, register, slot } = await fixture({ model: chat, reasoningEffort: 'high' })
    const adapter = register(chat.provider, [chat.model])
    vi.spyOn(adapter, 'resolveModel').mockResolvedValue({
      provider: chat.provider, id: chat.model, name: 'Chat',
      reasoning: { efforts: ['off', 'high'].map(name => ({ name, id: ReasoningEffortId(name) })) },
    })
    const info = await adapter.resolveModel(chat.provider, chat.model)
    const review = AuxiliaryModel.bindSlot(ctx, { id: 'review', label: 'Review', defaultModel: 'primary', defaultEffort: 'inherit' })
    expect((await review.resolve(chat)).configure({}, info).reasoningEffort).toBeUndefined()
    expect((await slot.resolve()).configure({}, info).reasoningEffort).toBe('high')
    const summary = await row(ctx, 'summary', { reasoningEffort: 'off' })
    const reviewRow = await row(ctx, 'review', { model: 'auxiliary' })
    expect((await slot.resolve()).configure({}, info).reasoningEffort).toBe('off')
    expect((await review.resolve()).configure({}, info).reasoningEffort).toBe('high')
    await summary.replace({ model: 'primary' })
    expect((await review.resolve()).configure({}, info).reasoningEffort).toBe('high')
    expect(reviewRow.entry.fiber).toBe(reviewRow.fiber)
    await expect(slot.resolve()).rejects.toMatchObject({ code: 'AUXILIARY_MODEL_UNAVAILABLE' })
  })

  it('uses the lowest available effort before shared effort and preserves caller controls', async () => {
    const { ctx, register } = await fixture({ model: chat, reasoningEffort: 'high' })
    const adapter = register(chat.provider, [chat.model])
    const low = AuxiliaryModel.bindSlot(ctx, { ...task, id: 'title', defaultEffort: 'lowest' })
    const selected = await low.resolve()
    expect(selected.requestedEffort).toBeUndefined()
    expect(selected.configure({ temperature: 0 }, await adapter.resolveModel(chat.provider, chat.model)))
      .toEqual({ temperature: 0 })
    const info = { provider: chat.provider, id: chat.model, name: 'Chat',
      reasoning: { efforts: ['off', 'high'].map(name => ({ name, id: ReasoningEffortId(name) })) } }
    expect(selected.configure({ maxTokens: 42 }, info)).toEqual({ maxTokens: 42, reasoningEffort: 'off' })
    await row(ctx, 'title', { reasoningEffort: 'high' })
    const override = await low.resolve()
    expect(override.requestedEffort).toBe('high')
    expect(override.configure({ maxTokens: 42 }, info)).toEqual({ maxTokens: 42, reasoningEffort: 'high' })
  })

  it.each(['primary', 'auxiliary', chat])('refuses an unsupported explicit level on %j', async (model) => {
    const { ctx, slot, register } = await fixture({ model: chat })
    await row(ctx, 'summary', { model, reasoningEffort: 'high' })
    const adapter = register(chat.provider, [chat.model])
    const lookup = vi.spyOn(adapter, 'resolveModel')
    const selection = await slot.resolve(chat)
    expect(lookup).not.toHaveBeenCalled()
    await expect(ctx.llm.prepareCall(selection.route, undefined, selection.configure))
      .rejects.toMatchObject({ name: 'LlmError', code: 'UNSUPPORTED_REASONING_EFFORT' })
  })

  it('warns once and leaves the adapter default when an inherited effort is unsupported', async () => {
    const { ctx, slot, register } = await fixture({ model: chat, reasoningEffort: 'high' })
    const info = await register(chat.provider, [chat.model]).resolveModel(chat.provider, chat.model)
    const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warning.mockRestore() })
    for (const temperature of [0, 1]) {
      const selection = await slot.resolve(chat)
      expect(selection.configure({ temperature }, info)).toEqual({ temperature })
    }
    expect(warning).toHaveBeenCalledOnce()
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('high'))
  })

  it('previews the same automatic choices as live discovery and stops on a failed candidate', async () => {
    const { ctx, slot, register } = await fixture({ candidates: [{ provider: 'first', model: 'preferred' }, chat] })
    const preview = () => ctx.auxiliaryModel.previewAutomatic(listings)
    const listings = new Map<string, { id: string }[] | null>()
    expect(preview()).toBe('primary')
    listings.set(chat.provider, [{ id: chat.model }])
    listings.set('first', [{ id: 'other' }])
    register('first', ['other'])
    register(chat.provider, [chat.model])
    expect(preview()).toEqual((await slot.resolve()).route)
    listings.set('first', null)
    expect(preview()).toBeNull()
  })

  it('uses the configured automatic order, including different models on the same provider', async () => {
    const { slot, register } = await fixture({ candidates: [
      { provider: chat.provider, model: 'absent' }, chat,
    ] })
    register(chat.provider, [chat.model])
    register('deepseek-account', ['deepseek-flash'])
    expect((await slot.resolve()).route).toEqual(chat)
  })

  it('identifies the expected settings row for a configured plugin with no matching preference', async () => {
    const { ctx } = await fixture({ model: chat })
    let slot!: AuxiliarySlot
    const warning = vi.fn()
    await liveConfig(ctx, {
      name: 'custom-plugin',
      apply(owner: Context) {
        const logger = vi.spyOn(owner.logger, 'warn').mockImplementation(warning)
        owner.effect(() => () => { logger.mockRestore() })
        slot = AuxiliaryModel.bindSlot(owner, { ...task, id: 'custom' }, 'builtin')
      },
    })
    await row(ctx, 'custmo')
    expect((await slot.resolve()).route).toEqual(chat)
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('auxiliary-model-custom'))
  })

  it('keeps the remaining owner’s page when matching declarations have different Loader rows', async () => {
    const { ctx } = await fixture()
    const report = { ...task, id: 'report' }
    const plugin = (name: string) => liveConfig(ctx, {
      name, apply(owner: Context) { AuxiliaryModel.bindSlot(owner, report) },
    })
    const first = await plugin('reports')
    const second = await plugin('scoped-reports')
    await ctx.fiber.await()
    const descriptor = () => ctx.auxiliaryModel.list().find(item => item.id === 'report')
    expect(descriptor()?.rowId).toBe('reports')
    await first.fiber.dispose()
    expect(descriptor()).toEqual({ ...report, rowId: 'scoped-reports', settingsNs: 'auxiliary-model-report' })
    await second.fiber.dispose()
    expect(descriptor()).toBeUndefined()
  })

  it('associates bundle tasks with the live Loader row and keeps built-in tasks independent', async () => {
    const { ctx } = await fixture()
    const { fiber, entry } = await liveConfig(ctx, {
      name: 'reports',
      apply(owner: Context) {
        AuxiliaryModel.bindSlot(owner, { ...task, id: 'report' })
        AuxiliaryModel.bindSlot(owner, { ...task, id: 'title' }, 'builtin')
      },
    })
    await ctx.fiber.await()
    expect(ctx.auxiliaryModel.list()).toEqual([
      summaryTask,
      { ...task, id: 'report', rowId: entry.options.id, settingsNs: 'auxiliary-model-report' },
      { ...task, id: 'title', settingsNs: 'auxiliary-model-title' },
    ])
    await fiber.dispose()
    expect(ctx.auxiliaryModel.list()).toEqual([summaryTask])
  })

  it('publishes active tasks and retains their settings across plugin disposal and remount', async () => {
    const { ctx } = await fixture()
    await row(ctx, 'review', { model: chat })
    const changed = vi.fn()
    ctx.on('auxiliary-model/changed', changed)
    const descriptor = { id: 'review', label: 'Review', defaultModel: 'primary', defaultEffort: 'inherit' } as const
    const plugin = (owner: Context) => { AuxiliaryModel.bindSlot(owner, descriptor) }
    const caller = await ctx.plugin(plugin)
    await ctx.fiber.await()
    expect(ctx.auxiliaryModel.list()).toEqual([summaryTask, { ...descriptor, settingsNs: 'auxiliary-model-review' }])
    await caller.dispose()
    expect(ctx.auxiliaryModel.list()).toEqual([summaryTask])
    const restored = AuxiliaryModel.bindSlot(ctx, descriptor)
    await ctx.fiber.await()
    expect(changed).toHaveBeenCalledTimes(3)
    expect((await restored.resolve()).route).toEqual(chat)
  })

  it('keeps a scoped task visible when its first owner leaves and rejects conflicting policies', async () => {
    const { ctx } = await fixture()
    const change = vi.fn()
    ctx.on('auxiliary-model/changed', change)
    const spec = { ...task, id: 'scoped', label: { en: 'Report' } }
    const first = await ctx.plugin((owner: Context) => { AuxiliaryModel.bindSlot(owner, spec) })
    const second = await ctx.plugin((owner: Context) => { AuxiliaryModel.bindSlot(owner, { ...spec, label: { en: 'Report' } }) })
    await ctx.fiber.await()
    expect(ctx.auxiliaryModel.list().map(item => item.id)).toEqual(['summary', 'scoped'])
    await first.dispose()
    expect(ctx.auxiliaryModel.list().map(item => item.id)).toEqual(['summary', 'scoped'])
    expect(() => AuxiliaryModel.bindSlot(ctx, { ...spec, defaultModel: 'primary', defaultEffort: 'inherit' }))
      .toThrow(expect.objectContaining({ code: 'AUXILIARY_TASK_CONFLICT' }))
    await second.dispose()
    expect(ctx.auxiliaryModel.list().map(item => item.id)).toEqual(['summary'])
    expect(change).toHaveBeenCalledTimes(2)
  })

  it('rejects the conflicting handle when the service loads after its consumers', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LlmRuntime)
    AuxiliaryModel.bindSlot(ctx, task)
    const other = AuxiliaryModel.bindSlot(ctx, { ...task, label: 'Different label' })
    await ctx.plugin(AuxiliaryModel)
    await ctx.fiber.await()
    await expect(other.resolve(chat)).rejects.toMatchObject({ code: 'AUXILIARY_TASK_CONFLICT' })
  })

  it('isolates failed observers and keeps the original declaration on duplicate registration', async () => {
    const { ctx } = await fixture()
    const observed = vi.fn()
    ctx.on('auxiliary-model/changed', () => { throw new Error('event listener failed') })
    ctx.on('auxiliary-model/changed', vi.fn().mockRejectedValue(new Error('async listener failed')))
    ctx.on('auxiliary-model/changed', observed)
    expect(() => AuxiliaryModel.bindSlot(ctx, { ...task, label: 'Duplicate' })).toThrow(/Conflicting declarations/)
    const second = { ...task, id: 'analysis' }
    AuxiliaryModel.bindSlot(ctx, second)
    await ctx.fiber.await()
    expect(ctx.auxiliaryModel.list()).toEqual([summaryTask, { ...second, settingsNs: 'auxiliary-model-analysis' }])
    expect(observed).toHaveBeenCalledOnce()
  })

  it('uses the primary model without the optional service and follows later installation', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const slot = AuxiliaryModel.bindSlot(ctx, task)
    expect((await slot.resolve(chat)).route).toEqual(chat)
    await ctx.plugin(LlmRuntime)
    const live = await liveConfig(ctx, AuxiliaryModel, { model: chat })
    await ctx.fiber.await()
    expect(ctx.auxiliaryModel.list()).toEqual([summaryTask])
    expect((await slot.resolve()).route).toEqual(chat)
    await live.fiber.dispose()
    await expect(slot.resolve()).rejects.toMatchObject({ code: 'AUXILIARY_MODEL_UNAVAILABLE' })
  })

  it('falls back to the declared task policy after its row is removed', async () => {
    const { ctx, slot } = await fixture({ model: chat })
    const live = await row(ctx, 'summary')
    expect((await slot.resolve()).route).toEqual(chat)
    const pinned = { provider: 'other', model: 'pinned' }
    await live.update({ model: pinned })
    expect(live.entry.fiber).toBe(live.fiber)
    expect((await slot.resolve()).route).toEqual(pinned)
    expect(() => ctx.auxiliaryModel.registerPreference('summary', () => ({}))).toThrow(/Duplicate preferences/)
    await live.fiber.dispose()
    expect((await slot.resolve()).route).toEqual(chat)
  })

  it('rejects a task row missing its task name', async () => {
    const { ctx } = await fixture()
    const absent = { get: () => undefined }
    expect(() => { Slot.apply(ctx, { model: absent, reasoningEffort: absent }) }).toThrow(/auxiliary-model-<task>/)
  })

  it('withdraws the task row’s generated-page suppression on disposal', async () => {
    await omitsGeneratedPage(async (ctx) => {
      ctx.provide('auxiliaryModel', { registerPreference: () => () => {} } as never)
      return (await row(ctx, 'summary')).fiber
    })
  })

  it('follows the primary model on each call without inheriting other request controls', async () => {
    const { ctx, slot, register } = await fixture()
    await row(ctx, 'summary', { model: 'primary' })
    const advertised = register('deepseek-account', ['deepseek-flash'])
    const discover = vi.spyOn(advertised, 'listModels')
    expect((await slot.resolve(chat)).route).toEqual(chat)
    const next = { provider: 'local', model: 'fast' }
    const switched = { ...next, temperature: 0.5 }
    expect((await slot.resolve(switched)).route).toEqual(next)
    expect(discover).not.toHaveBeenCalled()
  })

  it('rejects slot references and incomplete model pairs in configuration', () => {
    for (const model of ['summary', 'automatic', 'conversation', { provider: 'p' }, { model: 'm' }, { provider: '', model: 'm' }]) {
      expect(() => z.resolve({ model }, Slot.Config, {})).toThrow()
    }
    expect(() => z.resolve({ model: 'auxiliary' }, AuxiliaryModel.Config, {})).toThrow()
  })

  it('withdraws its generated-page suppression on disposal', async () => {
    await omitsGeneratedPage(async (ctx) => {
      await ctx.plugin(LlmRuntime)
      return ctx.plugin(AuxiliaryModel)
    })
  })
})
