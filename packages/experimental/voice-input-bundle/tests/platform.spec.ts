import { readFileSync } from 'node:fs'
import { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { expect, it } from 'vitest'

const patch = parseEntryYaml(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as PatchOptions[]

it.each([
  ['win32', 'arm64', false], ['win32', 'x64', true], ['darwin', 'arm64', true], ['linux', 'arm64', true],
] as const)('selects available providers on %s/%s', (platform, arch, local) => {
  const rows = patch.flatMap(change => change.insert ?? [])
  const active = rows.filter(row => !interpolate({ process: { platform, arch } }, row.disabled)).map(row => row.id)
  expect(active).toEqual([
    'speech-to-text', ...(local ? ['speech-to-text-sensevoice'] : []), 'speech-to-text-deepseek',
    'api-speech-to-text', 'ui-voice-input',
  ])
})
