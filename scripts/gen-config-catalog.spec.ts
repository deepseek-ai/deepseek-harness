/** Shared schema aliases must retain the catalog's declared-field checks. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectConfigCatalog, render, type CatalogEntry } from './gen-config-catalog.ts'
import { computeTranslationPairingRecord, translationPairPaths } from './translation-pairing-record.ts'
import { generatedRegions } from './translation-pairing.ts'

const roots: string[] = []
const sharedSchema = `
import Schema from '@deepseek-ai/schemastery'
export interface LaunchConfig {
  /** Browser ownership mode. */
  mode: 'launch'
  /** Hide the launched browser. */
  headless: boolean
}
export interface AttachConfig {
  /** Browser ownership mode. */
  mode: 'attach'
  /** Existing browser address. */
  endpoint: string
}
export type BrowserConfig = LaunchConfig | AttachConfig
export const Shared = Schema.union([
  Schema.object({ mode: Schema.const('launch'), headless: Schema.boolean() }),
  Schema.object({ mode: Schema.const('attach'), endpoint: Schema.string() }),
])
`

function fixture(schema = sharedSchema) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-config-catalog-'))
  roots.push(root)
  const write = (path: string, value: string): void => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, value)
  }
  write('tsconfig.json', JSON.stringify({ compilerOptions: {
    baseUrl: '.', module: 'ESNext', moduleResolution: 'Bundler',
    paths: { '@test/runtime/config': ['./packages/test/runtime/src/config.ts'] },
  }, include: ['packages/**/*.ts'] }))
  write('packages/test/runtime/package.json', JSON.stringify({
    name: '@test/runtime', exports: { './config': { types: './lib/types/config.d.ts', default: './lib/config.js' } },
  }))
  write('packages/test/runtime/src/index.ts', "export { Shared } from './config.ts'\n")
  write('packages/test/runtime/src/config.ts', schema)
  write('packages/test/provider/package.json', JSON.stringify({ name: '@test/provider' }))
  write('packages/test/provider/src/index.ts', `
import { Shared as SharedConfig, type BrowserConfig } from '@test/runtime/config'
export type Config = BrowserConfig
export const Config = SharedConfig
export function apply(ctx: unknown, config: Config): void {}
`)
  return { root, write }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('shared config schema catalog', () => {
  it.each([false, true])('checks imported object fields and spread overrides (invalid=%s)', (invalid) => {
    const { root, write } = fixture(`
import Schema from '@deepseek-ai/schemastery'
export interface BrowserConfig {
  /** Shared switch. */
  enabled: boolean
  /** Provider-owned nested fields. */
  nested: { /** Current nested setting. */ current: string }
}
export const Fields = { enabled: Schema.boolean(), nested: Schema.object({ retired: Schema.string() }) ${invalid ? ', hidden: Schema.string()' : ''} }
export const Shared = Schema.object(Fields)
`)
    write('packages/test/provider/src/index.ts', `
import Schema from '@deepseek-ai/schemastery'
import { Fields, type BrowserConfig } from '@test/runtime/config'
export type Config = BrowserConfig
export const Config = Schema.object({ ...Fields, nested: Schema.object({ current: Schema.string() }) })
export function apply(ctx: unknown, config: Config): void {}
`)
    if (invalid) expect(() => collectConfigCatalog(root)).toThrow("schema validates key 'hidden'")
    else expect(new Set(collectConfigCatalog(root).find(entry => entry.pkg === '@test/provider')?.schemaKeys))
      .toEqual(new Set(['enabled', 'nested', 'nested.current']))
  })

  it('classifies a package by its hand-written src/index.js Host entry', () => {
    const { root, write } = fixture()
    write('packages/test/library/package.json', JSON.stringify({
      name: '@test/library', exports: { '.': { types: './lib/types/client/index.d.ts', default: './lib/index.js' } },
    }))
    write('packages/test/library/src/client/index.ts', 'export const value = 1\n')
    write('packages/test/library/src/index.js', 'export function apply() {}\n')

    const entry = collectConfigCatalog(root).find(candidate => candidate.pkg === '@test/library')
    expect(entry).toMatchObject({ entry: 'packages/test/library/src/index.js', kind: 'no-config' })
  })

  it('rejects a package whose ./src/index.js resolves to no source module', () => {
    const { root, write } = fixture()
    write('packages/test/empty/package.json', JSON.stringify({ name: '@test/empty' }))

    expect(() => collectConfigCatalog(root)).toThrow('@test/empty: entry packages/test/empty/src/index.js has no source module.')
  })

  it('rejects recursive field spreads and dynamic object factories', () => {
    const { root, write } = fixture()
    const source = (fields: string) => `
import Schema from '@deepseek-ai/schemastery'
export interface Config { /** Visible field. */ enabled: boolean }
${fields}
export function apply(ctx: unknown, config: Config): void {}
`
    write('packages/test/provider/src/index.ts', source('const Fields = { ...Fields }; export const Config = Schema.object(Fields)'))
    expect(() => collectConfigCatalog(root)).toThrow('cyclic schema object alias')
    write('packages/test/provider/src/index.ts', source('const fields = () => ({}); export const Config = Schema.object({ ...fields() })'))
    expect(() => collectConfigCatalog(root)).toThrow('object literal or const alias')
  })

  it('collects every branch through a renamed named import from a public source subpath', () => {
    const { root } = fixture()
    const provider = collectConfigCatalog(root).find(entry => entry.pkg === '@test/provider')
    expect(new Set(provider?.schemaKeys)).toEqual(new Set(['mode', 'headless', 'endpoint']))
    expect(provider?.configTypeName).toBe('Config')
    expect(provider?.pastes?.[0]?.text).toBe('export type Config = BrowserConfig')
  })

  it.each([false, true])('checks package-local schema imports and undeclared fields (invalid=%s)', (invalid) => {
    const { root, write } = fixture()
    write('packages/test/provider/src/config.ts', invalid
      ? sharedSchema.replace('headless: Schema.boolean()', 'headless: Schema.boolean(), hidden: Schema.string()')
      : sharedSchema)
    write('packages/test/provider/src/index.ts', `
import { Shared, type BrowserConfig } from './config.ts'
export type Config = BrowserConfig
export const Config = Shared
export function apply(ctx: unknown, config: Config): void {}
`)
    if (invalid) expect(() => collectConfigCatalog(root)).toThrow("schema validates key 'hidden'")
    else expect(new Set(collectConfigCatalog(root).find(entry => entry.pkg === '@test/provider')?.schemaKeys))
      .toEqual(new Set(['mode', 'headless', 'endpoint']))
  })

  it.each([false, true])('checks fields spread from an imported object schema (undeclared field: %s)', (invalid) => {
    const { root, write } = fixture(`
import Schema from '@deepseek-ai/schemastery'
export interface SharedOptions {
  /** Maximum result count. */
  limit: number
}
export const Shared = Schema.object({ limit: Schema.number(), ${invalid ? 'hidden: Schema.string(),' : ''} })
`)
    write('packages/test/provider/src/index.ts', `
import Schema from '@deepseek-ai/schemastery'
import { Shared as SharedConfig, type SharedOptions } from '@test/runtime/config'
export interface Config extends SharedOptions {
  /** Signature selected for a source build. */
  sourceSigning: string
}
export const Config = Schema.object({ ...SharedConfig.dict, sourceSigning: Schema.string() })
export function apply(ctx: unknown, config: Config): void {}
`)
    if (invalid) expect(() => collectConfigCatalog(root)).toThrow("schema validates key 'hidden'")
    else expect(new Set(collectConfigCatalog(root).find(entry => entry.pkg === '@test/provider')?.schemaKeys))
      .toEqual(new Set(['limit', 'sourceSigning']))
  })

  it.each(['SharedConfig.dict', 'unknownFields'])('rejects a spread without an object schema: %s', (spread) => {
    const { root, write } = fixture()
    write('packages/test/provider/src/index.ts', `
import Schema from '@deepseek-ai/schemastery'
import { Shared as SharedConfig, type BrowserConfig } from '@test/runtime/config'
export type Config = BrowserConfig
export const Config = Schema.object({ ...${spread} })
export function apply(ctx: unknown, config: Config): void {}
`)
    expect(() => collectConfigCatalog(root)).toThrow('object schema')
  })

  it('rejects a recursive object-schema dict spread', () => {
    const { root } = fixture(`
import Schema from '@deepseek-ai/schemastery'
export interface BrowserConfig { mode: string }
export const Shared = Schema.object({ ...Shared.dict, mode: Schema.string() })
`)
    expect(() => collectConfigCatalog(root)).toThrow('cyclic schema alias')
  })

  it('rejects a schema field absent from the shared config type', () => {
    const { root } = fixture(sharedSchema.replace('headless: Schema.boolean()', 'headless: Schema.boolean(), hidden: Schema.string()'))
    expect(() => collectConfigCatalog(root)).toThrow("schema validates key 'hidden' but config type 'Config' declares no such member")
  })

  it('follows a local const alias without treating a completed branch as a cycle', () => {
    const { root } = fixture(sharedSchema.replace('export const Shared = Schema.union', 'export const Shared = Base\nconst Base = Schema.union'))
    const provider = collectConfigCatalog(root).find(entry => entry.pkg === '@test/provider')
    expect(new Set(provider?.schemaKeys)).toEqual(new Set(['mode', 'headless', 'endpoint']))
  })

  it.each([false, true])('checks a class Config imported from a sibling module (invalid field: %s)', (invalid) => {
    const { root, write } = fixture()
    write('packages/test/provider/src/config.ts', `
import Schema from '@deepseek-ai/schemastery'
export interface Config {
  /** Maximum result count. */
  limit: number
}
export const Config = Schema.object({ ${invalid ? 'hidden' : 'limit'}: Schema.number() })
`)
    write('packages/test/provider/src/index.ts', `
import { Config } from './config.ts'
export default class Provider {
  static Config = Config
  constructor(ctx: unknown, config: Config) {}
}
`)
    if (invalid) {
      expect(() => collectConfigCatalog(root)).toThrow("schema validates key 'hidden' but config type 'Config' declares no such member")
    } else {
      const provider = collectConfigCatalog(root).find(entry => entry.pkg === '@test/provider')
      expect(provider?.schemaKeys).toEqual(['limit'])
    }
  })

  it('rejects type-only imports used as runtime schemas', () => {
    const { root, write } = fixture()
    write('packages/test/provider/src/index.ts', `
import type { Shared as SharedConfig, BrowserConfig } from '@test/runtime/config'
export type Config = BrowserConfig
export const Config = SharedConfig
export function apply(ctx: unknown, config: Config): void {}
`)
    expect(() => collectConfigCatalog(root)).toThrow("schema alias 'SharedConfig' must name a const or named value import")
  })

  it('rejects a private subpath even when TypeScript can resolve its source', () => {
    const { root, write } = fixture()
    write('packages/test/runtime/package.json', JSON.stringify({ name: '@test/runtime', exports: {} }))
    expect(() => collectConfigCatalog(root)).toThrow("does not explicitly export './config'")
  })

  it('rejects a missing source mapping', () => {
    const { root, write } = fixture()
    write('tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@test/runtime/config': ['./missing.ts'] } } }))
    expect(() => collectConfigCatalog(root)).toThrow('has no workspace source mapping')
  })

  it('rejects a source mapping into another package', () => {
    const { root, write } = fixture()
    write('tsconfig.json', JSON.stringify({ compilerOptions: {
      baseUrl: '.', paths: { '@test/runtime/config': ['./packages/test/provider/src/index.ts'] },
    } }))
    expect(() => collectConfigCatalog(root)).toThrow('must resolve inside packages/test/runtime/src')
  })

  it('rejects a schema value that the imported module does not export', () => {
    const { root } = fixture(sharedSchema.replace('export const Shared', 'const Shared'))
    expect(() => collectConfigCatalog(root)).toThrow("has no exported const 'Shared'")
  })

  it('rejects recursive const aliases', () => {
    const { root } = fixture(`${sharedSchema.slice(0, sharedSchema.indexOf('export const Shared'))}
export const Shared = Loop
const Loop = Shared
`)
    expect(() => collectConfigCatalog(root)).toThrow('cyclic schema alias')
  })

  it('rejects a dynamic schema factory instead of dropping its keys', () => {
    const { root } = fixture(`${sharedSchema.slice(0, sharedSchema.indexOf('export const Shared'))}
export const Shared = makeSchema()
`)
    expect(() => collectConfigCatalog(root)).toThrow('not a statically walkable schemastery call')
  })

  it('rejects an unresolved alias within a schema union', () => {
    const { root } = fixture(`${sharedSchema.slice(0, sharedSchema.indexOf('export const Shared'))}
export const Shared = Schema.union([MissingSchema])
`)
    expect(() => collectConfigCatalog(root)).toThrow("schema alias 'MissingSchema' must name a const or named value import")
  })
})

describe('config catalog rendering', () => {
  const entries = (inject: string[]): CatalogEntry[] => [
    {
      pkg: '@deepseek-ai/dsh-demo',
      dir: 'packages/demo/demo',
      entry: 'packages/demo/demo/src/index.ts',
      kind: 'config',
      inject,
      pastes: [{ text: 'export interface DemoConfig {}', source: 'packages/demo/demo/src/index.ts:3' }],
    },
    { pkg: '@deepseek-ai/dsh-plain', dir: 'packages/demo/plain', entry: 'packages/demo/plain/src/index.ts', kind: 'no-config', inject },
  ]
  const paths = translationPairPaths('docs/config-catalog.md')
  const record = (inject: string[]) => computeTranslationPairingRecord(
    paths,
    render(entries(inject), 'en'),
    render(entries(inject), 'zh'),
    { repoRoot: process.cwd(), isTranslationPairSource: () => false },
  )

  it('keeps package data in generated regions shared by both languages', () => {
    const en = generatedRegions(render(entries(['jobs']), 'en')).map(region => region.text)
    expect(en.map(region => region.split('\n')[0])).toEqual([
      '<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-demo -->',
      '<!-- BEGIN GENERATED config-catalog:no-config -->',
      '<!-- BEGIN GENERATED config-catalog:seam -->',
      '<!-- BEGIN GENERATED config-catalog:library -->',
    ])
    expect(generatedRegions(render(entries(['jobs']), 'zh')).map(region => region.text)).toEqual(en)
    expect(en[0]).toContain('- `inject`: `jobs`')
    expect(en[0]).toContain('- `source`: [`packages/demo/demo/src/index.ts`](../packages/demo/demo/src/index.ts)')
    expect(en[0]).not.toContain('index.ts:3')
  })

  it('leaves the consistency record unchanged when only package data changes', () => {
    expect(record(['jobs', 'typert'])).toEqual(record(['jobs']))
    expect([...record(['jobs']).keys()].some(key => key.includes('dsh-demo'))).toBe(false)
  })
})
