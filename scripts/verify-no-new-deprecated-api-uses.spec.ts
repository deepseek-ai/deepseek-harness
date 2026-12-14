import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createInventoryRepo, removeInventoryRepos, writeFixture } from './baseline-inventory.fixture.ts'
import {
  apiFingerprint,
  countDeprecatedApiUses,
  scanDeprecatedApiUses,
  verifyDeprecatedApiUses,
} from './verify-no-new-deprecated-api-uses.ts'

const baselinePath = 'scripts/no-new-deprecated-api-uses.baseline.json'

const compilerConfig = `${JSON.stringify({
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  },
  include: ['packages/**/*.ts', 'apps/**/*.ts', 'scripts/**/*.ts', 'website/**/*.ts'],
}, null, 2)}\n`

const apiSource = `export interface Legacy {
  /**
   * @deprecated Use current.
   */
  old(): void
}

export interface Other {
  old(): void
}

export function inspect(legacy: Legacy, other: Other): void {
  legacy.old()
  legacy?.old()
  legacy['old']()
  const { old } = legacy
  old()
  other.old()
  // legacy.old()
  const text = 'legacy.old()'
  void text
}

/**
 * @deprecated Use current.
 */
export function oldCall(): void {}
`

afterEach(removeInventoryRepos)

function fixture(source = apiSource): string {
  const root = createInventoryRepo(baselinePath, 'export {}\n')
  writeFixture(root, 'tsconfig.host.json', compilerConfig)
  writeFixture(root, 'tsconfig.client.json', compilerConfig)
  writeFixture(root, 'packages/example/src/api.ts', source)
  return root
}

function recordBaseline(root: string): string {
  const text = `${JSON.stringify(countDeprecatedApiUses(scanDeprecatedApiUses(root)), null, 2)}\n`
  writeFixture(root, baselinePath, text)
  return text
}

describe('deprecated API reference scan', () => {
  it('resolves direct, optional, element, binding, and aliased uses without counting declarations', () => {
    const root = fixture()
    writeFixture(root, 'packages/example/src/use.ts', `import { oldCall as renamed } from './api'
export function run(): void {
  renamed()
}
`)
    const uses = scanDeprecatedApiUses(root)
    const legacy = uses.filter(use => use.api === 'packages/example/src/api.ts#Legacy.old')
    expect(legacy).toHaveLength(4)
    expect(legacy.map(use => use.line)).toEqual([13, 14, 15, 16])
    expect(legacy.every(use => use.fingerprint === apiFingerprint('packages/example/src/api.ts#Legacy.old'))).toBe(true)
    expect(uses.filter(use => use.api === 'packages/example/src/api.ts#oldCall')).toEqual([
      expect.objectContaining({ file: 'packages/example/src/use.ts', line: 3 }),
    ])
    expect(uses.some(use => use.file === 'packages/example/src/api.ts' && use.api.endsWith('.old') && use.line < 13)).toBe(false)
  })

  it('finds deprecated type references but skips test files', () => {
    const root = fixture(`/**
 * @deprecated Use New.
 */
export type Old = string
export type New = string
`)
    writeFixture(root, 'packages/example/tests/use.spec.ts', `import type { Old as Legacy, New } from '../src/api'
export const old: Legacy = ''
export const current: New = ''
`)
    expect(scanDeprecatedApiUses(root)).toEqual([])
  })

  it('finds deprecated variable references and contextual property assignments', () => {
    const root = fixture(`/**
 * @deprecated Use CURRENT.
 */
export const OLD = 1
export const current = OLD
export interface Options {
  /**
   * @deprecated Use next.
   */
  old: number
}
export const options: Options = { old: OLD }
`)
    expect(scanDeprecatedApiUses(root).map(use => use.api)).toEqual([
      'packages/example/src/api.ts#OLD',
      'packages/example/src/api.ts#OLD',
      'packages/example/src/api.ts#Options.old',
    ])
  })

  it('finds optional element accesses on nullable receivers', () => {
    const root = fixture()
    writeFixture(root, 'packages/example/src/use.ts', `import type { Legacy } from './api'
export function run(legacy: Legacy | undefined): void {
  legacy?.['old']()
}
`)
    expect(scanDeprecatedApiUses(root).filter(use => use.file === 'packages/example/src/use.ts'))
      .toEqual([
        expect.objectContaining({
          line: 3,
          api: 'packages/example/src/api.ts#Legacy.old',
        }),
      ])
  })

  it('finds shorthand values, contextual members, and indexed access types', () => {
    const root = fixture(`/**
 * @deprecated Use CURRENT.
 */
export const OLD = 1
export interface Options {
  /**
   * @deprecated Use next.
   */
  old: number
}
export interface Legacy {
  /**
   * @deprecated Use current.
   */
  old(): void
}
`)
    writeFixture(root, 'packages/example/src/use.ts', `import { OLD, type Legacy, type Options } from './api'
const old = 1
export const shorthand = { OLD }
export const shorthandOptions: Options = { old }
export const assignedOptions: Options = { 'old': OLD }
export const accessorOptions: Options = { get old() { return 1 } }
export const legacyObject: Legacy = { old() {} }
export type OldMethod = Legacy['old']
export type OldProperty = Options['old']
`)
    const uses = scanDeprecatedApiUses(root).filter(use => use.file === 'packages/example/src/use.ts')
    expect(uses.filter(use => use.api.endsWith('#OLD'))).toHaveLength(2)
    expect(uses.filter(use => use.api.endsWith('#Options.old'))).toHaveLength(4)
    expect(uses.filter(use => use.api.endsWith('#Legacy.old'))).toHaveLength(2)
  })

  it('rejects production source outside both compiler faces', () => {
    const root = fixture()
    const hostOnly = compilerConfig.replace('packages/**/*.ts', 'packages/example/src/api.ts')
    writeFixture(root, 'tsconfig.host.json', hostOnly)
    writeFixture(root, 'tsconfig.client.json', hostOnly)
    writeFixture(root, 'packages/example/src/uncovered.ts', 'export {}\n')
    expect(() => scanDeprecatedApiUses(root))
      .toThrow(/production source is outside both compiler faces: packages\/example\/src\/uncovered\.ts/u)
  })
})

describe('deprecated API reference inventory', () => {
  it('accepts recorded references after formatting and rejects an added reference', () => {
    const root = fixture()
    const baseline = recordBaseline(root)
    const path = join(root, 'packages/example/src/api.ts')
    const original = readFileSync(path, 'utf8')
    expect(verifyDeprecatedApiUses(root)).toBe(4)

    writeFixture(root, 'packages/example/src/api.ts', original.replace('legacy.old()', 'legacy\n    .old()'))
    expect(verifyDeprecatedApiUses(root)).toBe(4)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)

    writeFixture(root, 'packages/example/src/api.ts', original.replace('other.old()', 'other.old()\n  legacy.old()'))
    expect(() => verifyDeprecatedApiUses(root)).toThrow(/new references to deprecated/u)
    expect(() => verifyDeprecatedApiUses(root)).toThrow('packages/example/src/api.ts')
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)
  })

  it('tolerates retired references during ordinary checks and prunes them on demand', () => {
    const root = fixture()
    const baseline = recordBaseline(root)
    const path = join(root, 'packages/example/src/api.ts')
    const original = readFileSync(path, 'utf8')
    writeFixture(root, 'packages/example/src/api.ts', original.replace('  legacy.old()\n', ''))
    expect(verifyDeprecatedApiUses(root)).toBe(3)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)
    expect(verifyDeprecatedApiUses(root, true)).toBe(3)
    expect(verifyDeprecatedApiUses(root)).toBe(3)
    expect(JSON.parse(readFileSync(join(root, baselinePath), 'utf8'))).toEqual(
      countDeprecatedApiUses(scanDeprecatedApiUses(root)),
    )
  })

  it('rejects a malformed baseline without rewriting it', () => {
    const root = fixture()
    const malformed = '{"packages/example/src/api.ts":{"invalid":1}}'
    writeFixture(root, baselinePath, malformed)
    expect(() => verifyDeprecatedApiUses(root, true)).toThrow()
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(malformed)
  })
})
