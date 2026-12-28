/** Assembly recipes replayed against the Include plugin's own composition of the shipped profiles. */

import { globSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { OPTIONAL_BUNDLES, PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import {
  buildAssemblyRecipe, readAssemblyLoader, readBundleDefinition, replayAssembly,
  type AssemblyLayer, type AssemblyRecipe, type AssemblyResult,
} from '../src/assembly.ts'

const root = resolve(import.meta.dirname, '../../../..')
const INSPECTOR = '@deepseek-ai/dsh-experimental-inspector-profile'
const INSPECTOR_FILE = `${INSPECTOR}/cordis.patch.yml`
const MISSING = 'patch: entry "experimental-inspector" not found'
const dirs = new Map(globSync('packages/*/*/package.json', { cwd: root }).map((path) => {
  const manifest = JSON.parse(readFileSync(resolve(root, path), 'utf8')) as { name: string }
  return [manifest.name, dirname(resolve(root, path))]
}))
const web = PROFILE_TEMPLATES.web.bundles
const profiles = Object.entries(PROFILE_TEMPLATES).map(([name, { bundles }]) => ({ name, bundles, layers: [] }))
const names = new Set([...profiles.flatMap(profile => profile.bundles), ...OPTIONAL_BUNDLES])
const definitions = [...names].map(name => readBundleDefinition(dirs.get(name) ?? name))
const overlayPath = 'apps/web/tests/inspector-without-trace-skill.overlay.yml'
const overlay: AssemblyLayer<unknown> = { label: overlayPath, patches: parseEntryYaml(readFileSync(resolve(root, overlayPath), 'utf8')) }
const reader = readAssemblyLoader(resolve(root, 'vendor/include'))
const recipe = buildAssemblyRecipe({
  loader: reader,
  profiles: [...profiles, { name: 'web-with-overlay', bundles: web, layers: [overlay] }],
  bundles: definitions,
  optional: OPTIONAL_BUNDLES,
})

/** The bundle's patch lists as the launcher reads them, values included. */
function raw(name: string): PatchOptions[] {
  return definitions.find(bundle => bundle.name === name)?.layers.flatMap(layer => layer.patches as PatchOptions[]) ?? []
}

function flat(rows: readonly EntryOptions[]): EntryOptions[] {
  return rows.flatMap(row => [row, ...row.group && Array.isArray(row.config) ? flat(row.config) : []])
}

/** Ids and statuses of composed rows, read from their values: an expression is unknown, a disabled group disables. */
function statuses(rows: readonly EntryOptions[], inherited = 'enabled'): { id: string; status: string }[] {
  return rows.flatMap((row) => {
    const disabled: unknown = row.disabled
    let status = inherited
    if (inherited !== 'disabled' && disabled === true) status = 'disabled'
    else if (inherited === 'enabled' && typeof disabled === 'object' && disabled !== null) status = 'unknown'
    return [{ id: row.id, status }, ...row.group && Array.isArray(row.config) ? statuses(row.config, status) : []]
  })
}

const summary = (result: AssemblyResult): { id: string | undefined; status: string }[] => {
  return result.rows.map(({ id, status }) => ({ id, status }))
}
const inspectorRow = (result: AssemblyResult) => result.rows.find(row => row.id === 'experimental-inspector')

describe('api-map assembly', () => {
  it.each(profiles)('matches the Loader for shipped profile $name', ({ name, bundles }) => {
    const warnings: string[] = []
    const expected = composeEntries(bundles.map(raw), warning => warnings.push(warning))
    const result = replayAssembly(recipe, reader, { profile: name })
    expect(summary(result)).toEqual(statuses(expected))
    expect(result.rows.map(row => row.name)).toEqual(flat(expected).map(row => row.name))
    expect(result.warnings.map(warning => warning.message)).toEqual(warnings)
  })

  it('replays an overlay after a selected optional bundle as the Loader composes it (A)', () => {
    const loader = composeEntries([...[...web, INSPECTOR].map(raw), overlay.patches as PatchOptions[]])
    const result = replayAssembly(recipe, reader, { profile: 'web', optional: [INSPECTOR], overrides: [overlay] })
    expect(flat(loader).find(row => row.id === 'experimental-inspector')?.config).toEqual({ captureFetch: true, traceSkill: false })
    expect(summary(result)).toEqual(statuses(loader))
    expect(result.rows.some(row => row.status === 'unknown')).toBe(true)
    expect(inspectorRow(result)).toMatchObject({
      status: 'enabled', insertedBy: INSPECTOR_FILE, fields: { disabled: INSPECTOR_FILE, config: overlayPath }, opaque: ['config'],
    })
    expect(result.warnings).toEqual([])
    expect(JSON.stringify([recipe, result])).not.toMatch(/__jsExpr|traceSkill|captureFetch/)
    expect(JSON.stringify(recipe)).not.toContain(root)
  })

  it('applies a profile layer after the optional bundles, unlike an overlay applied before the bundle (B)', () => {
    const warnings: string[] = []
    const layers = [...web.map(raw), overlay.patches as PatchOptions[], raw(INSPECTOR)]
    const overlayFirst = composeEntries(layers, warning => warnings.push(warning))
    expect(flat(overlayFirst).find(row => row.id === 'experimental-inspector')?.config).toEqual({ captureFetch: true })
    expect(warnings).toEqual([MISSING])
    const result = replayAssembly(recipe, reader, { profile: 'web-with-overlay', optional: [INSPECTOR] })
    expect(result.layers.at(-1)).toBe(overlayPath)
    expect(inspectorRow(result)?.fields.config).toBe(overlayPath)
    expect(result.warnings).toEqual([])
  })

  it('does not create the row an override targets when its bundle is not selected (C)', () => {
    const result = replayAssembly(recipe, reader, { profile: 'web', overrides: [overlay] })
    expect(result.rows).toEqual(replayAssembly(recipe, reader, { profile: 'web' }).rows)
    expect(result.warnings).toEqual([{ layer: overlayPath, message: MISSING }])
  })

  it('reports a patch whose name contradicts its target and rejects layers that are not logical patch lists', () => {
    const bad = { label: 'bad.patch.yml', patches: [{ id: 'experimental-inspector', name: '@deepseek-ai/dsh-wrong', config: { traceSkill: true } }] }
    const result = replayAssembly(recipe, reader, { profile: 'web', optional: [INSPECTOR], overrides: [bad] })
    expect(result.warnings).toEqual([{
      layer: 'bad.patch.yml',
      message: 'patch: name mismatch for "experimental-inspector" (expected "@deepseek-ai/dsh-experimental-inspector", got "@deepseek-ai/dsh-wrong"), skipping',
    }])
    expect(inspectorRow(result)?.fields.config).toBe(INSPECTOR_FILE)
    expect(() => replayAssembly(recipe, reader, { profile: 'web', overrides: [{ label: 'bad.patch.yml', patches: ['disabled'] }] }))
      .toThrow('bad.patch.yml: patch 1 must be a mapping')
    expect(() => replayAssembly(recipe, reader, { profile: 'web', overrides: [{ label: `${root}/x.patch.yml`, patches: [] }] })).toThrow('must be logical')
  })

  it.each(['/a/plugin.ts', './b/plugin.ts', '..\\c\\plugin.ts', 'D:\\d\\plugin.ts', 'file:///e/plugin.ts'])('rejects file plugins without echoing %s', (name) => {
    const layers = [{ label: 'local', patches: [{ insert: [{ id: 'p', name }] }] }]
    const message = /^local: patch 1 does not support file-based plugins$/u
    expect(() => buildAssemblyRecipe({ loader: reader, optional: [], bundles: [], profiles: [{ name: 'test', bundles: [], layers }] })).toThrow(message)
    expect(() => replayAssembly(recipe, reader, { profile: 'web', overrides: [{ label: 'local', patches: [{ id: 'p', name }] }] })).toThrow(message)
  })

  it('retains group children but treats ordinary array configuration as one opaque value', () => {
    const config = [{ id: 'private-id', name: 'private-name', disabled: true, config: { __jsExpr: 'private-data' } }]
    const patches = [{ insert: [{ id: 'g', name: 'group', group: true, config: [{ id: 'child', name: 'plugin', config }] },
      { id: 'p', name: 'ordinary', config }] }, { id: 'child', disabled: true }, { id: 'p', group: false, config }]
    const layers = [{ label: 'base', patches }]
    const saved = buildAssemblyRecipe({ loader: reader, optional: [], bundles: [], profiles: [{ name: 'test', bundles: [], layers }] })
    const result = replayAssembly(saved, reader, { profile: 'test' })
    expect(JSON.stringify([saved, result])).not.toMatch(/private-|__jsExpr/)
    expect(summary(result)).toEqual(statuses(composeEntries([patches])))
    expect(result.rows[1]).toMatchObject({ id: 'child', groups: ['g'], opaque: ['config'], status: 'disabled' })
    expect(result.rows[2]).toMatchObject({ id: 'p', status: 'enabled', opaque: ['config'] })
  })

  it('does not guess whether an array override replaces a group or a plugin configuration', () => {
    const overrides = [{ label: 'settings', patches: [{ id: 'unknown', config: [{ id: 'private-id' }] }] }]
    expect(() => replayAssembly(recipe, reader, { profile: 'web', overrides })).toThrow(/^settings: patch 1 requires an explicit group flag for array overrides$/u)
  })

  it('composes any optional bundles in selection order and only bundles the recipe lists as optional', () => {
    const badge = '@deepseek-ai/dsh-experimental-badge-skill-bundle'
    const terminal = '@deepseek-ai/dsh-experimental-terminal-bundle'
    const forward = replayAssembly(recipe, reader, { profile: 'web', optional: [badge, terminal, badge] })
    const backward = replayAssembly(recipe, reader, { profile: 'web', optional: [terminal, badge] })
    expect(forward.bundles).toEqual([...web, badge, terminal])
    expect(summary(forward)).not.toEqual(summary(backward))
    expect(summary(forward).map(row => row.id).sort()).toEqual(summary(backward).map(row => row.id).sort())
    const warnings: string[] = []
    const every = composeEntries([...web, ...OPTIONAL_BUNDLES].map(raw), warning => warnings.push(warning))
    const all = replayAssembly(recipe, reader, { profile: 'web', optional: OPTIONAL_BUNDLES })
    expect(summary(all)).toEqual(statuses(every))
    expect(all.warnings.map(warning => warning.message)).toEqual(warnings)
    expect(() => replayAssembly(recipe, reader, { profile: 'web', optional: ['@deepseek-ai/dsh-cua-mcp'] })).toThrow('not a selectable optional bundle')
  })

  it('rejects a recipe read for other Loader rules', () => {
    const other: AssemblyRecipe = { ...recipe, loader: { ...recipe.loader, fingerprint: 'sha256:other' } }
    expect(() => replayAssembly(other, reader, { profile: 'web' })).toThrow('this replay supports only')
  })
})
