import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createInventoryRepo, gitFixture, removeInventoryRepos, writeFixture } from './baseline-inventory.fixture.ts'
import { countInventory } from './baseline-inventory.ts'
import { findUntypedErrors, scanUntypedErrors, verifyTypedErrors } from './verify-typed-errors.ts'

const baselinePath = 'scripts/typed-errors.baseline.json'
const packageSource = 'packages/group/example/src/index.ts'
const appSource = 'apps/example/src/index.js'
const plain = "throw new Error('Unknown tool')\n"

function fixture(): string {
  const root = createInventoryRepo(baselinePath, 'export {}\n')
  writeFixture(root, packageSource, 'export {}\n')
  writeFixture(root, appSource, 'export {}\n')
  return root
}

afterEach(removeInventoryRepos)

describe('direct built-in error uses', () => {
  it.each([
    plain,
    "return Promise.reject(Error('Unavailable'))",
    "const failure = new (Error)('Unavailable')",
    "new globalThis.RangeError('Out of range')",
    "new (globalThis)['TypeError']('Unknown type')",
    "class Coded extends Error { readonly code = 'INVALID_ARGS' }",
    'const Coded = class extends globalThis.Error { constructor(readonly code: string) { super() } }',
    "const Coded = class extends Error('Invalid factory') {}",
  ])('finds %s', (source) => {
    expect(findUntypedErrors(packageSource, source)).toHaveLength(1)
  })

  it.each([
    "throw new ToolArgsError('Unknown tool')",
    "class ArgsError extends HarnessError { readonly code = 'INVALID_ARGS' }",
    "class Mock implements Error { name = 'Mock'; message = 'Unavailable' }",
    'interface WireFailure extends Error { code: number }',
    'throw error',
    'new DOMException("Cancelled", "AbortError")',
    'new vendor.Error()',
    'const makeError = Error; throw new makeError()',
    'const literal = "new Error(\'Unavailable\')"; // new Error()',
  ])('accepts %s', (source) => {
    expect(findUntypedErrors(packageSource, source)).toEqual([])
  })

  it('accepts an exception only at the annotated construction or base class', () => {
    const source = `
throw /* Validation ran first. */ /* plain-error: The switch is exhaustive. */ new Error('Unexpected action')
class WireError extends /* plain-error: JSON-RPC exposes the numeric wire code. */ Error {}
${plain}`
    expect(findUntypedErrors('packages\\group\\example\\src\\index.ts', source))
      .toMatchObject([{ file: packageSource, line: 4 }])
  })

  it.each([
    'throw /* plain-error:   */ new Error()',
    '// plain-error: The validated switch is exhaustive.\nthrow new Error()',
    'const unrelated = 0; /* plain-error: An earlier invariant. */\n\nnew Error()',
    'throw new Error("/* plain-error: Not a comment. */")',
  ])('rejects an exception that is empty or not at the error site: %s', (source) => {
    expect(findUntypedErrors(packageSource, source)).toHaveLength(1)
  })
})

describe('typed error enforcement', () => {
  it('includes tracked and new product sources and excludes non-product directories', () => {
    const root = fixture()
    writeFixture(root, appSource, plain)
    for (const path of ['packages/test-support/example/src/index.ts', 'packages/group/example/tests/index.ts',
      'apps/example/tests/index.js', 'scripts/input.ts', 'vendor/input.ts', 'apps/example/src/ignored/input.ts']) {
      writeFixture(root, path, plain)
    }
    writeFixture(root, '.gitignore', 'ignored/\n')
    gitFixture(root, 'add', '.')
    writeFixture(root, packageSource, 'export {}\n')
    const newSource = 'packages/group/example/src/new.tsx'
    writeFixture(root, newSource, `<View fail={() => { ${plain} }} />`)
    expect(scanUntypedErrors(root).map(error => error.file).sort()).toEqual([appSource, newSource])
    expect(() => verifyTypedErrors(root)).toThrow(`${newSource}:1`)
  })

  it('accepts formatting without allowing duplicate or changed error syntax', () => {
    const root = fixture()
    writeFixture(root, packageSource, plain)
    writeFixture(root, baselinePath, JSON.stringify(countInventory(scanUntypedErrors(root))))
    writeFixture(root, packageSource, "throw new /* formatted */ Error( 'Unknown tool' )\n")
    expect(verifyTypedErrors(root)).toBe(1)
    writeFixture(root, packageSource, plain + plain)
    expect(() => verifyTypedErrors(root, true)).toThrow(`${packageSource}:2`)
    writeFixture(root, packageSource, "throw new Error('Invalid tool arguments')\n")
    expect(() => verifyTypedErrors(root)).toThrow(`${packageSource}:1`)
  })

  it('tolerates a retired allowance during ordinary checks and prunes it on demand', () => {
    const root = fixture()
    writeFixture(root, packageSource, plain)
    const baseline = `${JSON.stringify(countInventory(scanUntypedErrors(root)), null, 2)}\n`
    writeFixture(root, baselinePath, baseline)
    writeFixture(root, packageSource, "throw new ToolArgsError('Unknown tool')\n")
    expect(verifyTypedErrors(root)).toBe(0)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)
    expect(verifyTypedErrors(root, true)).toBe(0)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe('{}\n')
  })

  it('keeps unrelated class methods out of the allowance, not the name, base, or code', () => {
    const root = fixture()
    const classSource = 'class Failure extends Error { retries() { return 1 } }'
    writeFixture(root, packageSource, classSource)
    writeFixture(root, baselinePath, JSON.stringify(countInventory(scanUntypedErrors(root))))
    writeFixture(root, packageSource, classSource.replace('return 1', 'return 2'))
    expect(verifyTypedErrors(root)).toBe(1)
    for (const changed of [
      classSource.replace('Failure', 'Other'),
      classSource.replace('extends Error', 'extends TypeError'),
      classSource.replace('retries()', "readonly code = 'FAILED'; retries()"),
      classSource.replace('retries()', "get ['code']() { return 'FAILED' }; retries()"),
      classSource.replace('retries()', 'constructor(readonly code: string) { super() }; retries()'),
    ]) {
      writeFixture(root, packageSource, changed)
      expect(() => verifyTypedErrors(root)).toThrow(`${packageSource}:1`)
    }
  })

  it.each([packageSource, appSource])('fails when %s is the only discovered product file', (source) => {
    const root = createInventoryRepo(baselinePath, 'export {}\n')
    writeFixture(root, source, 'export {}\n')
    expect(() => verifyTypedErrors(root)).toThrow(/discovery omitted package or app src/u)
  })
})
