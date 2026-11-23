/** The `cua` action row and its dictionaries register with, and leave with, the owning plugin. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { expect, it } from 'vitest'
import { CuaActionRow } from '../src/client/actions/ActionRow.tsx'
import { NS } from '../src/client/actions/locales.ts'
import { registerCuaActionRows } from '../src/client/actions/register.ts'

it('registers the cua toolview and removes it with the plugin', async () => {
  const ctx = new Context()
  try {
    ctx.provide('locale', new LocaleRuntime(ctx))
    await ctx.plugin(SlotRegistry)
    ctx.slots.register({ name: 'root', children: {
      'tool.call.toolview': { kind: 'keyed', scope: 'session' },
    } } as never, () => null)
    const fiber = ctx.plugin({ inject: ['slots', 'locale'], apply: registerCuaActionRows })
    await fiber
    const entry = ctx.slots.entries('tool.call.toolview').find(candidate => candidate.options.key === 'cua')
    expect(entry?.component).toBe(CuaActionRow)
    expect(entry?.locale).toBe(NS)
    expect(ctx.locale.bind(NS)('action.click')).toBe('Clicked')
    await fiber.dispose()
    expect(ctx.slots.entries('tool.call.toolview')).toHaveLength(0)
    expect(ctx.locale.bind(NS)('action.click')).toBe('action.click')
  } finally { await ctx.fiber.dispose() }
})
