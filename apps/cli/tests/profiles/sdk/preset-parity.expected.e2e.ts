/**
 * Keyless comparison of the first model request of the shipped `sdk-preset` profile with the Desktop Agent of the same
 * agent preset, for every preset the Web bundle declares: the layers and normalization of
 * fixtures/context-parity.ts. The SDK side selects a preset as a launch patch does, through the default of
 * `agent-preset-registry`. Record differences in `presetParityExceptions`; unused exceptions fail. Team, teammate
 * scopes, tool execution and optional runtime payloads are outside this comparison.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { expect, it } from 'vitest'
import { contextDifferences, contextFixture, names, runtimeLayers } from './fixtures/context-parity.ts'
import { presetParityExceptions } from './parity-exceptions.ts'
import { assertParity } from './parity.ts'

const webBundle = fileURLToPath(new URL('../../../../../packages/bundle/web-app/', import.meta.url))
const probe = new URL('./fixtures/parity-probe.mjs', import.meta.url).href

interface PresetPatch { insert?: { config?: { id?: string } }[] }

/** The preset ids the Web bundle declares, in its patch order. */
function declaredPresets(): string[] {
  // The manifest is this repository's own tracked package.json.
  const manifest = JSON.parse(readFileSync(join(webBundle, 'package.json'), 'utf8')) as { dsh: { bundle: { patch: string[] } } }
  return manifest.dsh.bundle.patch.filter(file => file.startsWith('./presets/')).flatMap((file) => {
    const patches = parseEntryYaml(readFileSync(join(webBundle, file), 'utf8')) as PresetPatch[]
    return patches.flatMap(patch => patch.insert ?? []).flatMap(row => row.config?.id ?? [])
  })
}

/** The launch patch that makes `preset` the one new Sessions of an `sdk-preset` process mount. */
function select(preset: string): object {
  return { id: 'agent-preset-registry', config: { default: preset } }
}

const presets = declaredPresets()

it('records accepted differences for exactly the presets the Web bundle declares', () => {
  expect(presets.length).toBeGreaterThan(0)
  expect(Object.keys(presetParityExceptions).sort()).toEqual([...presets].sort())
})

it.for(presets)('compares the %s preset with the Desktop Agent of that preset', async (preset, test) => {
  const collect = await contextFixture(test)
  const sdk = await collect('sdk', [select(preset)], { profile: 'sdk-preset' })
  const desktop = await collect('desktop', [], { preset })
  expect([sdk.hmr, desktop.hmr]).toEqual([true, true])
  assertParity(runtimeLayers, contextDifferences(sdk, desktop), presetParityExceptions[preset])
})

it('mounts Agent Mode without a launch patch and detects a one-sided Host row', async (test) => {
  const collect = await contextFixture(test)
  const desktop = await collect('desktop', [], { preset: 'ptc' })
  const sdk = await collect('sdk', [], { profile: 'sdk-preset' })
  expect(names(sdk)).toEqual(['run_code'])
  expect(sdk.sections.find(section => section.name === 'tools:sdk')?.text).toContain('tools.cordis_inspect')
  assertParity(runtimeLayers, contextDifferences(sdk, desktop), presetParityExceptions.ptc)
  const hostTool = { insert: [{ id: 'parity-probe', name: probe }] }
  const extra = await collect('sdk', [hostTool], { profile: 'sdk-preset' })
  expect(() => { assertParity(runtimeLayers, contextDifferences(extra, desktop), presetParityExceptions.ptc) })
    .toThrow('section tools:sdk (differs)')
  const minimal = await collect('sdk', [select('minimal'), hostTool], { profile: 'sdk-preset' })
  expect(names(minimal)).toContain('parity_probe')
  expect(minimal.requestTexts.join('\n')).toContain('Current working directory:')
  const chat = await collect('sdk', [select('chat'), hostTool], { profile: 'sdk-preset' })
  expect(names(chat)).toEqual(['web_fetch', 'web_search'])
  expect(chat.requestTexts.join('\n')).not.toContain('Current working directory:')
})

it.for(presets)('exposes the selected native Computer use form in the %s preset', async (preset, test) => {
  const collect = await contextFixture(test)
  const provider = new URL('../../../../../snapshots/session/cua-run-code/provider.mjs', import.meta.url).href
  const desktop = await collect('desktop', [{ id: 'ui-cua', config: { enabled: false } }, { insert: [
    { id: 'fixture-computer-use', name: '@deepseek-ai/dsh-computer-use' },
    { id: 'fixture-cua', name: provider },
  ] }], { preset })
  const tools = names(desktop).filter(name => name === 'cua' || name === 'cua_run_code')
  const sdk = desktop.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
  if (preset === 'ptc') {
    expect(tools).toEqual([])
    expect(sdk).toMatch(/\bcua\b/)
    expect(sdk).not.toContain('cua_run_code')
  } else {
    expect(tools).toEqual(preset === 'chat' ? [] : ['cua_run_code'])
  }
  expect(desktop.skills.has('computer-use')).toBe(['standard', 'ptc'].includes(preset))
  if (preset === 'chat') expect(desktop.sections.map(section => section.name)).not.toContain('computer-use:dsh-cua')
})
