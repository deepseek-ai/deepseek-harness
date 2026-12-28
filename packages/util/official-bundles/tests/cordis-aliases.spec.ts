/** The aliased Cordis package pairs and the lookups over them. */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CORDIS_PACKAGE_ALIASES, aliasCordisRequest, cordisPackageAlias, sameCordisPackage } from '../src/index.ts'

const VENDOR = join(import.meta.dirname, '..', '..', '..', '..', 'vendor')

describe('Cordis package aliases', () => {
  it('pairs each published name with a vendored package, excluding the Loader', () => {
    const vendored = new Set(readdirSync(VENDOR, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name !== 'im')
      .map(entry => (JSON.parse(readFileSync(join(VENDOR, entry.name, 'package.json'), 'utf8')) as { name: string }).name))
    expect([...CORDIS_PACKAGE_ALIASES.values()].every(name => vendored.has(name))).toBe(true)
    expect([...vendored].filter(name => ![...CORDIS_PACKAGE_ALIASES.values()].includes(name)))
      .toEqual(['@deepseek-ai/cordis-plugin-loader'])
    expect(new Set(CORDIS_PACKAGE_ALIASES.values()).size).toBe(CORDIS_PACKAGE_ALIASES.size)
  })

  it.each([
    ['cordis', '@deepseek-ai/cordis'],
    ['@cordisjs/include', '@deepseek-ai/cordis-plugin-include'],
    ['@cordisjs/fetch-file', '@deepseek-ai/cordis-fetch-file'],
  ])('maps %s and %s to each other', (upstream, published) => {
    expect(cordisPackageAlias(upstream)).toBe(published)
    expect(cordisPackageAlias(published)).toBe(upstream)
    expect(sameCordisPackage(upstream, published)).toBe(true)
    expect(sameCordisPackage(published, upstream)).toBe(true)
  })

  it('leaves names without a pair alone', () => {
    for (const name of ['@cordisjs/loader', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/cordis-plugin-im-core', 'zod']) {
      expect(cordisPackageAlias(name), name).toBeUndefined()
      expect(aliasCordisRequest(name), name).toBeUndefined()
    }
    expect(sameCordisPackage('zod', 'zod')).toBe(true)
    expect(sameCordisPackage('cordis', '@deepseek-ai/cordis-plugin-include')).toBe(false)
  })

  it.each([
    ['cordis', '@deepseek-ai/cordis'],
    ['cordis/src/index.ts', '@deepseek-ai/cordis/src/index.ts'],
    ['@deepseek-ai/cordis-plugin-include/src/index.ts', '@cordisjs/include/src/index.ts'],
    ['@cordisjs/timer', '@deepseek-ai/cordis-plugin-timer'],
  ])('renames the package of %s and keeps its subpath', (request, aliased) => {
    expect(aliasCordisRequest(request)).toBe(aliased)
    expect(aliasCordisRequest(aliased)).toBe(request)
  })

  it.each(['cordisx', '@cordisjs', './cordis', '@deepseek-ai/cordis-plugin'])('ignores %s', (request) => {
    expect(aliasCordisRequest(request)).toBeUndefined()
  })
})
