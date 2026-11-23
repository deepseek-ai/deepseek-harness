/** The `cua` action row and its dictionaries register with, and leave with, the owning plugin. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PluginEntryId } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, vi } from 'vitest'
import { CuaActionRow, type CuaActionRowFace } from '../src/client/actions/ActionRow.tsx'
import { NS } from '../src/client/actions/locales.ts'
import { registerCuaActionRows } from '../src/client/actions/register.ts'

async function fixture(): Promise<Context> {
  const ctx = new Context()
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
  }
  new Remote()
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'tool.call.toolview': { kind: 'keyed', scope: 'session' },
  } } as never, () => null)
  return ctx
}

function faceOf(value: Record<string, unknown>): asserts value is Record<string, unknown> & CuaActionRowFace {
  assert(typeof value.hooks === 'object' && value.hooks !== null && 'cuaHost' in value.hooks)
}

const hostOf = (ctx: Context) => {
  const face = ctx.slots.entries('tool.call.toolview').find(candidate => candidate.options.key === 'cua')!.inject!()
  faceOf(face)
  return face.hooks.cuaHost
}

const provider = (name: 'macos' | 'windows' | 'mcp', enabled: boolean) => ({
  moduleName: `@deepseek-ai/dsh-cua-${name}`, enabled, fiberPhase: 'active' as const, entryId: brandString<PluginEntryId>(`cua-${name}`),
})

it('registers the cua toolview and removes it with the plugin', async () => {
  const ctx = await fixture()
  try {
    const fiber = ctx.plugin({ inject: ['remote', 'slots', 'locale'], apply: registerCuaActionRows })
    await fiber
    const entry = ctx.slots.entries('tool.call.toolview').find(candidate => candidate.options.key === 'cua')
    expect(entry?.component).toBe(CuaActionRow)
    expect(entry?.locale).toBe(NS)
    expect(ctx.locale.bind(NS)('action.click')).toBe('Click')
    expect(hostOf(ctx).getSnapshot()).toEqual({ platform: null })
    await fiber.dispose()
    expect(ctx.slots.entries('tool.call.toolview')).toHaveLength(0)
    expect(ctx.locale.bind(NS)('action.click')).toBe('action.click')
  } finally { await ctx.fiber.dispose() }
})

it('follows the enabled native provider for the keyboard notation and keeps the last answer when a read fails', async () => {
  const ctx = await fixture()
  try {
    const list = vi.fn<Context['remote']['pluginInventory']['list']>()
      .mockResolvedValue({ ok: true, value: { entries: [provider('mcp', true), provider('windows', false), provider('macos', true)] } })
    await ctx.plugin((scope) => { scope.provide('remote.pluginInventory', { list }) })
    const fiber = ctx.plugin({ inject: ['remote', 'slots', 'locale'], apply: registerCuaActionRows })
    await fiber
    const host = hostOf(ctx)
    await vi.waitFor(() => { expect(host.getSnapshot().platform).toBe('macos') })

    list.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'inventory unavailable', {}) })
    ctx.emit('connection/reset')
    list.mockRejectedValueOnce(new Error('connection closed'))
    ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(list).toHaveBeenCalledTimes(3) })
    expect(host.getSnapshot().platform).toBe('macos')

    list.mockResolvedValue({ ok: true, value: { entries: [provider('windows', true)] } })
    ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(host.getSnapshot().platform).toBe('windows') })

    let answer!: (value: Awaited<ReturnType<typeof list>>) => void
    list.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    ctx.emit('connection/reset')
    await fiber.dispose()
    answer({ ok: true, value: { entries: [] } })
    await Promise.resolve()
    expect(host.getSnapshot().platform).toBe('windows')
  } finally { await ctx.fiber.dispose() }
})

it('uses plain key names when no native provider is enabled', async () => {
  const ctx = await fixture()
  try {
    const list = vi.fn<Context['remote']['pluginInventory']['list']>()
      .mockResolvedValue({ ok: true, value: { entries: [provider('mcp', true), provider('macos', false)] } })
    await ctx.plugin((scope) => { scope.provide('remote.pluginInventory', { list }) })
    await ctx.plugin({ inject: ['remote', 'slots', 'locale'], apply: registerCuaActionRows })
    await vi.waitFor(() => { expect(list).toHaveBeenCalledOnce() })
    await Promise.resolve()
    expect(hostOf(ctx).getSnapshot()).toEqual({ platform: null })
  } finally { await ctx.fiber.dispose() }
})
