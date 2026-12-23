/** The identity and runtime-context switches read from volatile configuration at each assembly. */

import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

const IDENTITY = 'You are an AI agent powered by DeepSeek Harness.'

async function boot(config: { includeHarnessIdentity?: boolean; includeRuntimeContext?: boolean }) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const live = await liveConfig(ctx, SystemPrompt, config)
  return { ctx, live }
}

/**
 * Open a Session in its first step.
 * @returns a function that commits the system updates of one assembly and returns the text blocks of each message.
 */
async function admission(ctx: Context, id: string) {
  const session = await createUnpublishedSession(ctx, { id: SessionId(id) })
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  return async () => {
    const updates = (await ctx.systemPrompt.assemble({ session })).systemUpdates(false)
    for (const { message, intent } of updates) session.append('system/message', { turn: 1, step: 1, message }, intent)
    return updates.map(({ message }) => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
  }
}

it('tells a Session that received the identity when the switch turns off, and sends it again when it turns on', async () => {
  const { ctx, live } = await boot({})
  const before = live.fiber
  const admit = await admission(ctx, 'identity')
  expect(await admit()).toEqual([[IDENTITY]])

  await live.update({ includeHarnessIdentity: false })
  expect(live.entry.fiber === before).toBe(true)
  expect(renderPrompt(await ctx.systemPrompt.assemble())).toBe('')
  // The emptied section keeps its own text block; adapters join and trim the blocks of a system message.
  expect(await admit()).toEqual([['The earlier instructions from harness:identity no longer apply.', '']])
  expect(await admit()).toEqual([])

  await live.update({ includeHarnessIdentity: true })
  expect(live.entry.fiber === before).toBe(true)
  expect(await admit()).toEqual([['The following replaces the earlier instructions from harness:identity.', IDENTITY]])
})

it('writes nothing about the identity to a Session that starts while the switch is off', async () => {
  const { ctx } = await boot({ includeHarnessIdentity: false })
  const session = await createUnpublishedSession(ctx, { id: SessionId('no-identity') })
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const updates = (await ctx.systemPrompt.assemble({ session })).systemUpdates(false)
  expect(updates.map(({ message }) => message.source.sections)).toEqual([[]])
})

it('reads the runtime-context switch at each assembly and each refresh while the plugin stays mounted', async () => {
  const { ctx, live } = await boot({})
  const before = live.fiber
  ctx.systemPrompt.context({ name: 'optional', order: 1, text: 'optional fact' })
  ctx.systemPrompt.context({ name: 'required', order: 2, text: 'required fact', required: true })
  const names = async () => (await ctx.systemPrompt.assemble()).contexts.map(context => context.name)
  const accepted = await ctx.systemPrompt.assemble()
  expect(accepted.contexts.map(context => context.name)).toEqual(['optional', 'required'])

  await live.update({ includeRuntimeContext: false })
  expect(live.entry.fiber === before).toBe(true)
  expect(await names()).toEqual(['required'])
  expect(ctx.systemPrompt.refreshContext(accepted).contexts.map(context => context.name)).toEqual(['required'])

  await live.update({ includeRuntimeContext: true })
  expect(live.entry.fiber === before).toBe(true)
  expect(await names()).toEqual(['optional', 'required'])
  expect(ctx.systemPrompt.refreshContext(accepted).contexts.map(context => context.name)).toEqual(['optional', 'required'])
})

it('tells a Session that received the identity in an earlier run when the service starts with the switch off', async () => {
  const { ctx, live } = await boot({})
  const admit = await admission(ctx, 'resumed')
  expect(await admit()).toEqual([[IDENTITY]])

  // A service that starts with another configuration has no memory of the earlier registrations.
  ctx.loader.remove(live.entry.id)
  await ctx.loader.await()
  await liveConfig(ctx, SystemPrompt, { includeHarnessIdentity: false })
  expect(await admit()).toEqual([['The earlier instructions from harness:identity no longer apply.', '']])
})
