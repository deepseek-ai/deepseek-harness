/** The tool order read from volatile configuration at each assembly. */

import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt, { TOOL_ORDER_REST } from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

async function boot(config: { toolOrder?: string[] }) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const live = await liveConfig(ctx, SystemPrompt, config)
  ctx.systemPrompt.tools(() => ({
    schemas: ['alpha', 'beta', 'gamma'].map(name => ({ name, description: `${name} tool`, parameters: {} })),
  }))
  const order = async () => (await ctx.systemPrompt.assemble()).tools.map(tool => tool.name)
  return { live, order }
}

it('reads the current order at each assembly while the plugin and its registrations stay mounted', async () => {
  const { live, order } = await boot({})
  const before = live.fiber
  expect(await order()).toEqual(['alpha', 'beta', 'gamma'])

  await live.update({ toolOrder: ['gamma', TOOL_ORDER_REST] })
  expect(live.entry.fiber === before).toBe(true)
  expect(await order()).toEqual(['gamma', 'alpha', 'beta'])

  await live.replace({})
  expect(live.entry.fiber === before).toBe(true)
  expect(await order()).toEqual(['alpha', 'beta', 'gamma'])
})

it.for([
  ['a duplicate tool name', ['gamma', 'gamma', TOOL_ORDER_REST]],
  ['a missing rest entry', ['gamma']],
])('keeps the running order when an update has %s', async ([, toolOrder]) => {
  const { live, order } = await boot({ toolOrder: ['beta', TOOL_ORDER_REST] })
  const before = live.fiber
  // The Loader logs a rejected volatile update and leaves the running values as they are.
  await live.entry.update({ config: { toolOrder } })
  expect(live.entry.fiber === before).toBe(true)
  expect(await order()).toEqual(['beta', 'alpha', 'gamma'])
})

it('fails the assembly after an update that names an unregistered tool, until the order is corrected', async () => {
  const { live, order } = await boot({})
  await live.update({ toolOrder: ['missing', TOOL_ORDER_REST] })
  await expect(order()).rejects.toThrow('toolOrder lists unregistered tool "missing"')
  await live.update({ toolOrder: ['beta', TOOL_ORDER_REST] })
  expect(await order()).toEqual(['beta', 'alpha', 'gamma'])
})
