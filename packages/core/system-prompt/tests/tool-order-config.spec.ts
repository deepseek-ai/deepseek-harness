/** The tool order read from volatile configuration at each assembly. */

import { expect, it, onTestFinished, vi } from 'vitest'
import { Context, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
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
  return { ctx, live, order }
}

it('reads the current order at each assembly while the plugin and its registrations stay mounted', async () => {
  const { live, order } = await boot({})
  expect(await order()).toEqual(['alpha', 'beta', 'gamma'])

  await live.update({ toolOrder: ['gamma', TOOL_ORDER_REST] })
  expect(live.transitions).toEqual([])
  expect(await order()).toEqual(['gamma', 'alpha', 'beta'])

  await live.replace({})
  expect(live.transitions).toEqual([])
  expect(await order()).toEqual(['alpha', 'beta', 'gamma'])
})

it.for([
  ['a duplicate tool name', ['gamma', 'gamma', TOOL_ORDER_REST], 'more than once'],
  ['a missing rest entry', ['gamma'], 'rest entry'],
] as const)('keeps the running order and warns once when an update has %s', async ([, toolOrder, reason]) => {
  const { ctx, live, order } = await boot({ toolOrder: ['beta', TOOL_ORDER_REST] })
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  await live.update({ toolOrder })
  expect(live.transitions).toEqual([])
  expect(await order()).toEqual(['beta', 'alpha', 'gamma'])
  expect(await order()).toEqual(['beta', 'alpha', 'gamma'])
  expect(warn.mock.calls).toEqual([[expect.stringContaining(reason)]])

  await live.update({ toolOrder: ['gamma', TOOL_ORDER_REST] })
  expect(await order()).toEqual(['gamma', 'alpha', 'beta'])
})

it('reads a null order as no configured order', async () => {
  const { live, order } = await boot({ toolOrder: ['beta', TOOL_ORDER_REST] })
  await live.update({ toolOrder: null })
  expect(await order()).toEqual(['alpha', 'beta', 'gamma'])
})

it('validates a tool order through a form rebuilt from the serialized Config schema', () => {
  // Settings sends the form as JSON and its client rebuilds the schema from it, which keeps no function of this module.
  const serialized = JSON.parse(JSON.stringify(SystemPrompt.Config.toJSON())) as z
  const rebuilt: z<{ toolOrder: string[] }, { toolOrder: Volatile<string[]> }> = new z(serialized)
  const toolOrder = ['gamma', TOOL_ORDER_REST]
  expect(rebuilt({ toolOrder }).toolOrder.get()).toEqual(toolOrder)
})

it('records the lifecycle states of a remount, which keeps the same Fiber', async () => {
  const { live } = await boot({})
  const fiber = live.fiber
  await fiber.restart()
  await fiber.await()
  expect(live.entry.fiber === fiber).toBe(true)
  expect(live.transitions).not.toEqual([])
})

it('fails the assembly after an update that names an unregistered tool, until the order is corrected', async () => {
  const { live, order } = await boot({})
  await live.update({ toolOrder: ['missing', TOOL_ORDER_REST] })
  await expect(order()).rejects.toThrow('toolOrder lists unregistered tool "missing"')
  await live.update({ toolOrder: ['beta', TOOL_ORDER_REST] })
  expect(await order()).toEqual(['beta', 'alpha', 'gamma'])
})
