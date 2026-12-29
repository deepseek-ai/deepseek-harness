/** Chat visibility follows committed use while the profile has no explicit preference. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { type Agent, agentEvents } from '@deepseek-ai/dsh-agent'
import type { AssistantMessage } from '@deepseek-ai/dsh-session'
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

function appendUnansweredImport(agent: Agent) {
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('turn/end', {
    turn: 1, reason: { kind: 'error', error: { code: 'DEEPSEEK_EXPORT_NO_REPLY', message: 'No reply' } },
  })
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

it('offers an imported conversation on resume only and remembers an explicit opt-out', async () => {
  const ctx = await harness()
  const { live, update, enabled } = await mount(ctx)
  const { agent } = await ctx.agents.create()
  const events = agentEvents(ctx, agent)
  await events.serial('agent/created', { source: 'resume' })
  appendUnansweredImport(agent)
  await events.serial('agent/created', { source: 'startup' })
  expect(update).not.toHaveBeenCalled()
  await events.serial('agent/created', { source: 'resume' })
  await vi.waitFor(() => { expect(enabled()).toBe(true) })
  expect(ctx.agentPresets.presetForSession(agent.session)).toBeNull()

  await live.update({ chatEnabled: false })
  await events.serial('agent/created', { source: 'resume' })
  await declare(ctx, contribution('chat'))
  await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  expect(enabled()).toBe(false)
  expect(update).toHaveBeenCalledTimes(1)
})

it('ignores a turn blocked before any request, even when its session has no preset', async () => {
  const ctx = await harness()
  const { update } = await mount(ctx)
  const { agent } = await ctx.agents.create()
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('turn/end', {
    turn: 1, reason: { kind: 'error', error: { code: 'HOOK_BLOCKED', message: 'Blocked before submission' } },
  })
  expect(ctx.agentPresets.presetForSession(agent.session)).toBeNull()
  await agentEvents(ctx, agent).serial('agent/created', { source: 'resume' })
  expect(update).not.toHaveBeenCalled()
})

it.each([
  ['deepseek-chat-export', 'deepseek-chat-export', true],
  ['deepseek-chat-export', 'other', false],
  ['deepseek-official', 'deepseek-chat-export', false],
  ['deepseek-official', 'other', false],
] as const)('checks a historical %s/%s reply on resume', async (provider, model, imported) => {
  const ctx = await harness()
  const { agent } = await ctx.agents.create()
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('step/start', { turn: 1, step: 1 })
  agent.session.append('assistant/message', {
    turn: 1, step: 1, stream: [],
    message: {
      id: brandString<AssistantMessage['id']>('reply'), role: 'assistant', content: [{ type: 'text', text: 'Hello' }],
      source: { kind: 'model', provider, model },
    },
  }, { surfaceOp: 'append' })
  agent.session.append('step/end', { turn: 1, step: 1 })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const { update, enabled } = await mount(ctx)
  expect(update).not.toHaveBeenCalled()
  await agentEvents(ctx, agent).serial('agent/created', { source: 'resume' })
  if (imported) await vi.waitFor(() => { expect(enabled()).toBe(true) })
  else expect(update).not.toHaveBeenCalled()
})

it('leaves a resumed SDK request and a recorded non-Chat session alone', async () => {
  const ctx = await harness()
  const { update } = await mount(ctx)
  const sdk = await ctx.agents.create()
  sdk.agent.session.append('turn/start', { turn: 1 })
  sdk.agent.session.append('request/header', {
    reason: 'initial', header: { config: { provider: 'fixture', model: 'fixture' } },
  })
  await agentEvents(ctx, sdk.agent).serial('agent/created', { source: 'resume' })
  const other = await ctx.agents.create({ meta: { agentPreset: 'standard' } })
  other.agent.session.append('turn/start', { turn: 1 })
  await agentEvents(ctx, other.agent).serial('agent/created', { source: 'resume' })
  expect(update).not.toHaveBeenCalled()
})

it('leaves a named chat override available without saving a built-in preference', async () => {
  const ctx = await harness()
  const { enabled, update } = await mount(ctx)
  await declare(ctx, { ...contribution('chat'), name: 'My mode' })
  await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  const { agent } = await ctx.agents.create()
  await ctx.agentPresets.select(agent, 'chat')
  expect(enabled()).toBeUndefined()
  expect(update).not.toHaveBeenCalled()
})

it('skips a missing settings entry and stops observing Chat after unload', async () => {
  const ctx = await harness()
  const { live, update } = await mount(ctx)
  await declare(ctx, contribution('chat'))
  vi.spyOn(ctx.settings, 'describe').mockReturnValueOnce([])
  await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  expect(update).not.toHaveBeenCalled()
  await live.fiber.dispose()
  await ctx.agents.create({ meta: { agentPreset: 'chat' } })
  expect(update).not.toHaveBeenCalled()
})

it.each(['ready', 'failed', 'disposed', 'aborted', 'selected', 'unreadable'])('handles a resume during registration (%s)', async (outcome) => {
  const ctx = await harness()
  const { agent } = await ctx.agents.create()
  appendUnansweredImport(agent)
  const registered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const register = ctx.sessionProjections.register.bind(ctx.sessionProjections)
  const spy = vi.spyOn(ctx.sessionProjections, 'register').mockImplementationOnce(async (definition) => {
    const reader = await register(definition)
    registered.resolve(undefined)
    await release.promise
    if (outcome === 'unreadable') vi.spyOn(reader, 'stateOf').mockImplementation(() => { throw new Error('Unreadable projection') })
    return reader
  })
  onTestFinished(() => {
    release.resolve(undefined)
    spy.mockRestore()
  })
  const { live, update, enabled } = await mount(ctx)
  await registered.promise
  const controller = new AbortController()
  const resuming = agentEvents(ctx, agent).serial('agent/created', { source: 'resume', signal: controller.signal })
  if (outcome === 'aborted') controller.abort()
  if (outcome === 'selected') agent.session.append('agent-preset/selected', { agentPreset: 'standard' })
  const disposal = outcome === 'disposed' ? live.fiber.dispose() : undefined
  if (outcome === 'failed') release.reject(new Error('Registration failed'))
  else release.resolve(undefined)
  await expect(resuming).resolves.toBeUndefined()
  await disposal
  if (outcome === 'ready') await vi.waitFor(() => { expect(enabled()).toBe(true) })
  else expect(update).not.toHaveBeenCalled()
})
