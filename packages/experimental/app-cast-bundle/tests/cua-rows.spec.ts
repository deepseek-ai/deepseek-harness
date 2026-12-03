/** The bundle inserts the CUA rows under the CUA bundle's ids, so either bundle alone composes the same CUA plugins. */
import { readFile } from 'node:fs/promises'
import { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { expect, it } from 'vitest'

async function insertedRows(url: URL) {
  const patches = parseEntryYaml(await readFile(url, 'utf8')) as PatchOptions[]
  return patches.flatMap(patch => patch.insert ?? [])
}

it('defines every CUA row exactly as the CUA bundle does', async () => {
  const own = await insertedRows(new URL('../cordis.patch.yml', import.meta.url))
  const cua = new Map((await insertedRows(new URL('../../cua-bundle/cordis.patch.yml', import.meta.url))).map(row => [row.id, row]))
  const shared = own.filter(row => row.id !== undefined && cua.has(row.id))
  expect(shared.map(row => row.id)).toEqual(['cua-provider-registry', 'cua-macos', 'cua-windows', 'ui-cua'])
  // Loading both bundles leaves one entry per id; identical rows keep that entry independent of bundle order.
  for (const row of shared) expect(row).toEqual(cua.get(row.id))
})
