import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { loadCordisYaml, presetDefinitions } from './cordis-yaml.ts'
import {
  expectedSdkPresetPatches,
  presetPatchFiles,
  publishedFiles,
  renderCopy,
  sdkPresetPatchDrift,
  writeSdkPresetPatches,
} from './gen-sdk-preset-patches.ts'

/** A repository with one Web preset declaration and an SDK preset bundle that lists only its own patch. */
function repository(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-sdk-preset-patches-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const web = join(root, 'packages/bundle/web-app')
  const sdk = join(root, 'packages/bundle/sdk-preset')
  mkdirSync(join(web, 'presets'), { recursive: true })
  mkdirSync(sdk, { recursive: true })
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    dsh: { bundle: { patch: ['./cordis.patch.yml', './presets/standard.patch.yml'] } },
  }))
  writeFileSync(join(web, 'presets/standard.patch.yml'), '- insert: []\n')
  writeFileSync(join(sdk, 'package.json'), `${JSON.stringify({
    name: '@deepseek-ai/dsh-sdk-preset', files: ['lib/index.js', 'cordis.patch.yml', 'src'],
    dsh: { bundle: { patch: ['./cordis.patch.yml'] } }, license: 'MIT',
  }, null, 2)}\n`)
  return root
}

describe('generated SDK preset patches', () => {
  it('keeps the shipped SDK preset bundle current with the Web declarations', () => {
    const expected = expectedSdkPresetPatches()
    expect(expected.files.size).toBeGreaterThan(0)
    expect(sdkPresetPatchDrift(expected)).toEqual([])
  })

  it('lists only the declarations under presets, in the manifest order', () => {
    expect(presetPatchFiles({ dsh: { bundle: { patch: ['./cordis.patch.yml', './presets/b.patch.yml', './presets/a.patch.yml'] } } }))
      .toEqual(['./presets/b.patch.yml', './presets/a.patch.yml'])
    expect(presetPatchFiles({ dsh: { bundle: { patch: './cordis.patch.yml' } } })).toEqual([])
  })

  it('replaces the published presets entries where they stood and keeps the other entries', () => {
    expect(publishedFiles(['lib/index.js', 'cordis.patch.yml', 'src'], ['presets/a.patch.yml']))
      .toEqual(['lib/index.js', 'cordis.patch.yml', 'presets/a.patch.yml', 'src'])
    expect(publishedFiles(['presets/old.patch.yml', 'cordis.patch.yml', 'presets/older.patch.yml', 'src'], ['presets/a.patch.yml', 'presets/b.patch.yml']))
      .toEqual(['presets/a.patch.yml', 'presets/b.patch.yml', 'cordis.patch.yml', 'src'])
  })

  it('names the source above a generated declaration', () => {
    expect(renderCopy('./presets/standard.patch.yml', '- insert: []\n')).toBe([
      '# Generated from packages/bundle/web-app/presets/standard.patch.yml by `pnpm run gen-sdk-preset-patches`; edit that file.',
      '- insert: []',
      '',
    ].join('\n'))
  })

  it('omits only the Web selection rule and preserves child configuration and Loader expressions', () => {
    const copy = renderCopy('./presets/minimal.patch.yml', `
- insert:
    - name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: minimal
        availability: hidden
        plugins:
          - name: example
            disabled: !!js process.platform === 'win32'
            config: { availability: hidden }
`)
    expect(presetDefinitions(loadCordisYaml(copy))).toEqual([{
      id: 'minimal',
      plugins: [{ name: 'example', disabled: { __jsExpr: "process.platform === 'win32'" }, config: { availability: 'hidden' } }],
    }])
  })

  it('reports a missing copy, a changed copy, a leftover file and a stale list, and writes all four away', () => {
    const root = repository()
    const expected = expectedSdkPresetPatches(root)
    expect(sdkPresetPatchDrift(expected, root)).toEqual([
      'packages/bundle/sdk-preset/presets/standard.patch.yml is missing',
      'packages/bundle/sdk-preset/package.json lists a stale dsh.bundle.patch',
      'packages/bundle/sdk-preset/package.json publishes stale presets files',
    ])

    writeSdkPresetPatches(expected, root)
    expect(sdkPresetPatchDrift(expected, root)).toEqual([])
    const manifest = readFileSync(join(root, 'packages/bundle/sdk-preset/package.json'), 'utf8')
    expect(JSON.parse(manifest)).toEqual({
      name: '@deepseek-ai/dsh-sdk-preset',
      files: ['lib/index.js', 'cordis.patch.yml', 'presets/standard.patch.yml', 'src'],
      dsh: { bundle: { patch: ['./cordis.patch.yml', './presets/standard.patch.yml'] } },
      license: 'MIT',
    })
    expect(manifest.endsWith('}\n')).toBe(true)

    const presets = join(root, 'packages/bundle/sdk-preset/presets')
    writeFileSync(join(presets, 'standard.patch.yml'), '- insert: []\n')
    writeFileSync(join(presets, 'retired.patch.yml'), '- insert: []\n')
    expect(sdkPresetPatchDrift(expected, root)).toEqual([
      'packages/bundle/sdk-preset/presets/standard.patch.yml differs from its source',
      'packages/bundle/sdk-preset/presets/retired.patch.yml has no source',
    ])
    writeSdkPresetPatches(expected, root)
    expect(sdkPresetPatchDrift(expected, root)).toEqual([])
  })

  it('refuses a Web bundle that lists no preset declaration', () => {
    const root = repository()
    writeFileSync(join(root, 'packages/bundle/web-app/package.json'), JSON.stringify({ dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    expect(() => expectedSdkPresetPatches(root)).toThrow('lists no file under ./presets/')
  })
})
