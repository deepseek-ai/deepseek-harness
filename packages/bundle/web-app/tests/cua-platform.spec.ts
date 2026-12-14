/** Explicit patch overlays bypass bundle admission and must not import an absent native provider. */
import { readFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import Loader, { interpolate, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { expect, it, vi } from 'vitest'
import ComputerUseGroup from '../../../computer-use/cua/src/runtime-group.ts'

it.each(['darwin', 'win32', 'linux'])('loads the exported patch directly on %s and selects its native provider', async (platform) => {
  const patch = parseEntryYaml(await readFile(new URL('../cua.patch.yml', import.meta.url), 'utf8')) as { insert: EntryOptions[] }[]
  const rows = patch[0]!.insert.find(entry => entry.id === 'cua-runtime')!.config as EntryOptions[]
  for (const id of ['cua-macos', 'cua-windows']) {
    const row = rows.find(entry => entry.id === id)
    expect(row?.name).toBe(`@deepseek-ai/dsh-${id}`)
    // The bundle sets no `offerSkill`, so the `computer-use` skill keeps its default, off, until a later patch layer sets it.
    expect(row?.config).toEqual({ agentPreset: 'ptc' })
  }
  const ctx = new Context()
  await ctx.plugin(Loader)
  if (!ctx.loader.internal) throw new Error('Loader module importer is unavailable')
  const imported = vi.spyOn(ctx.loader.internal, 'import').mockImplementation(async (name: string) => {
    if (platform !== 'darwin' && name === '@deepseek-ai/dsh-cua-macos') {
      throw new Error('native provider is absent from this installation')
    }
    if (name === '@deepseek-ai/dsh-cua/runtime-group') return { default: ComputerUseGroup }
    return { name, apply: () => {} }
  })
  try {
    const selected = rows.map(row => ({ ...row, disabled: Boolean(interpolate({ process: { platform } }, row.disabled)) }))
    for (const row of patch[0]!.insert) {
      await ctx.loader.create(row.group ? { ...row, config: selected } : {
        ...row, disabled: Boolean(interpolate({ process: { platform } }, row.disabled)),
      })
    }
    await ctx.loader.await()
    expect(imported.mock.calls.map(call => call[0])).not.toContain('@deepseek-ai/dsh-computer-use')
    const disable = platform === 'linux' ? undefined : ctx.provide('cuaEnabled', true)
    await ctx.loader.await()
    const imports = imported.mock.calls.map(call => call[0])
    expect(imports.includes('@deepseek-ai/dsh-cua')).toBe(platform !== 'linux')
    expect(imports.includes('@deepseek-ai/dsh-computer-use')).toBe(platform !== 'linux')
    expect(imports.includes('@deepseek-ai/dsh-cua-macos')).toBe(platform === 'darwin')
    expect(imports.includes('@deepseek-ai/dsh-cua-windows')).toBe(platform === 'win32')
    if (platform === 'darwin') {
      await Promise.resolve(disable?.())
      await ctx.loader.await()
      expect([...ctx.loader.entries()].some(entry => entry.options.id === 'cua-macos')).toBe(false)
    }
  } finally {
    await ctx.fiber.dispose()
    imported.mockRestore()
  }
})
