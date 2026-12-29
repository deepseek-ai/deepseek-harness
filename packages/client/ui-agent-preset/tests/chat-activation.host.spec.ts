/** Chat visibility follows committed use while the profile has no explicit preference. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentOn, contribution, declare, harness } from '../../../preset/agent-preset-registry/tests/harness.ts'
import { liveConfig, omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'
import * as HostPlugin from '../src/index.ts'

async function mount(ctx: Context) {
  onTestFinished(() => ctx.fiber.dispose())
  const live = await liveConfig(ctx, HostPlugin)
  const entry = live.entry.options.id
  const update = vi.fn(async (_entry: string, patch: Record<string, unknown>, _revision: number) => {
    await live.update(patch)
  })
  ctx.provide('settings', {
    configure: () => () => {},
    describe: () => [{ ns: entry, revision: 7 }],
    update,
  } as never)
  await ctx.fiber.await()
  const enabled = () => (live.fiber.effectiveConfig as HostPlugin.Config).chatEnabled.get()
  return { live, entry, update, enabled }
}

it('keeps its own instance off the generated Settings pages', () => omitsGeneratedPage(ctx => ctx.use(HostPlugin)))

it('retries a failed Chat session preference on the next committed Chat selection', async () => {
  const ctx = await harness()
  const { live, update, entry, enabled } = await mount(ctx)
  await declare(ctx, contribution('standard'))
  await declare(ctx, contribution('chat'))
  const blank = await agentOn(ctx, 'blank')
  await ctx.agentPresets.resolve('chat')
  await ctx.agentPresets.select(blank, 'standard')
  expect(enabled()).toBeUndefined()
  expect(update).not.toHaveBeenCalled()

  const error = new Error('profile is read-only')
  update.mockRejectedValueOnce(error)
  const chat = await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  expect(ctx.agentPresets.presetForSession(chat.agent.session)).toBe('chat')
  await vi.waitFor(() => { expect(live.fiber.ctx.logger.buffer.some(line => line.args.includes(error))).toBe(true) })
  expect(update).toHaveBeenCalledExactlyOnceWith(entry, { chatEnabled: true }, 7)
  expect(enabled()).toBeUndefined()

  await ctx.agentPresets.select(blank, 'chat')
  await vi.waitFor(() => { expect(enabled()).toBe(true) })
  expect(update).toHaveBeenCalledTimes(2)
  expect(ctx.agentPresets.defaultId).toBe('standard')
})

it('shares one import write and keeps an explicit opt-out across later imports and Chat sessions', async () => {
  const ctx = await harness()
  const { live, update, entry, enabled } = await mount(ctx)
  await declare(ctx, contribution('chat'))
  ctx.emit('deepseek-chat-import/first-session')
  ctx.emit('deepseek-chat-import/first-session')
  await vi.waitFor(() => { expect(enabled()).toBe(true) })
  await live.update({ chatEnabled: false })
  ctx.emit('deepseek-chat-import/first-session')
  await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  expect(enabled()).toBe(false)
  expect(update).toHaveBeenCalledExactlyOnceWith(entry, { chatEnabled: true }, 7)
})

it('leaves a named chat override available without saving a built-in preference', async () => {
  const ctx = await harness()
  const { enabled, update } = await mount(ctx)
  await declare(ctx, { ...contribution('chat'), name: 'My mode' })
  await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  expect(enabled()).toBeUndefined()
  expect(update).not.toHaveBeenCalled()
})

it('skips an import when the profile has no editable preference entry', async () => {
  const ctx = new Context()
  const { update } = await mount(ctx)
  vi.spyOn(ctx.settings, 'describe').mockReturnValue([])
  ctx.emit('deepseek-chat-import/first-session')
  expect(update).not.toHaveBeenCalled()
})

it('remembers an import without a preset registry and stops observing imports on unload', async () => {
  const ctx = new Context()
  const { live, update, enabled } = await mount(ctx)
  ctx.emit('deepseek-chat-import/first-session')
  await vi.waitFor(() => { expect(enabled()).toBe(true) })
  await live.replace({})
  await live.fiber.dispose()
  ctx.emit('deepseek-chat-import/first-session')
  expect(update).toHaveBeenCalledOnce()
})
