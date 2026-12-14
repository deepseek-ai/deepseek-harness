import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createInventoryRepo, gitFixture as git, removeInventoryRepos, writeFixture as write } from './baseline-inventory.fixture.ts'
import {
  countNestedConditionals,
  findNestedConditionals,
  scanNestedConditionals,
  verifyNoNestedConditionals,
} from './verify-no-nested-ternary.ts'

const baselinePath = 'scripts/no-nested-ternary.baseline.json'
const sourcePath = 'packages/example/src/index.ts'
const nested = 'const label = first ? "a" : second ? "b" : "c"\n'

afterEach(removeInventoryRepos)

function fixture(): string {
  return createInventoryRepo(baselinePath, 'export {}\n')
}

function recordBaseline(root: string): string {
  const text = `${JSON.stringify(countNestedConditionals(scanNestedConditionals(root)), null, 2)}\n`
  write(root, baselinePath, text)
  return text
}

describe('nested conditional syntax', () => {
  it.each([
    ['false branch', 'const v = a ? b : c ? d : e', 1],
    ['true branch', 'const v = a ? b ? c : d : e', 1],
    ['parenthesized true branch', 'const v = a ? (b ? c : d) : e', 1],
    ['condition', 'const v = (a ? b : c) ? d : e', 1],
    ['call argument', 'const v = a ? pick(b ? c : d) : e', 1],
    ['object literal value', 'const v = a ? { k: b ? c : d } : e', 1],
    ['object literal property of a class body', 'const v = a ? { w: b ? c : d } : e', 1],
    ['array element', 'const v = a ? [b ? c : d] : e', 1],
    ['spread element', 'const v = a ? [...(b ? c : d)] : e', 1],
    ['template substitution', 'const v = a ? `x${b ? c : d}` : e', 1],
    ['assignment value', 'a ? (target.value = b ? c : d) : other()', 1],
    ['arrow expression body', 'const f = () => a ? b ? c : d : e', 1],
    ['class field', 'class C { readonly v = a ? b ? c : d : e }', 1],
    ['as expression', 'const v = a ? (b ? c : d) as string : e', 1],
    ['return statement', 'function f() { return a ? b : c ? d : e }', 1],
    ['computed property key', 'const v = { [a ? b : c ? d : e]: 1 }', 1],
    ['decorator argument', '@dec(a ? b : c ? d : e)\nclass C {}', 1],
    ['computed member name', "const v = a ? { [b ? 'x' : 'y']() {} } : null", 1],
    ['parameter default', 'const v = a ? (x = b ? c : d) => x : e', 1],
    ['class heritage clause', 'const v = a ? class extends (b ? C : D) {} : null', 1],
    ['optional chain in test', 'const v = a?.b ? c : d ? e : f', 1],
    ['static block', 'class C { static { const v = a ? b ? c : d : e } }', 1],
    ['nested statements', 'if (x) { const v = a ? b ? c : d : e }', 1],
    ['two conditionals in one chain', 'const v = a ? b ? c ? d : e : f : g', 2],
  ])('finds %s', (_name, text, count) => {
    expect(findNestedConditionals('input.ts', text)).toHaveLength(count)
  })

  it('finds conditionals in TSX expressions without reading JSX text', () => {
    expect(findNestedConditionals('input.tsx', '<View label={a ? b : c ? d : e} />')).toHaveLength(1)
    expect(findNestedConditionals('input.tsx', '<View>a ? b : c ? d : e</View>')).toEqual([])
    expect(findNestedConditionals('input.tsx', 'const el = a ? <View label={b ? c : d} /> : null')).toHaveLength(1)
  })

  it.each([
    'const v = a ? b : c',
    'const v = a === b ? c : d',
    'const v = a ? b : c\nconst w = d ? e : f',
    'const v = a ? f(b, c) : g(d, e)',
    'const v = a ? list.map(item => item ? 1 : 0) : []',
    'const v = a ? list.filter(function (item) { return item ? 1 : 0 }) : []',
    'const v = a ? class { method() { return b ? c : d } } : null',
    'const v = a ? class { v = b ? c : d } : null',
    'const v = a ? class { static { const w = b ? c : d } } : null',
    'const v = a ? { method() { return b ? c : d } } : null',
    '// a ? b : c ? d : e\nconst text = "a ? b : c ? d : e"',
    'const v = a ? b : c // d ? e : f',
    'export type T<X> = X extends string ? 1 : 2',
    'export type U<X> = X extends string ? (X extends \`a\${string}\` ? 1 : 2) : 3',
  ])('accepts a conditional without nesting: %s', (text) => {
    expect(findNestedConditionals('input.ts', text)).toEqual([])
  })

  it('reports the normalized path and the line of the outer condition', () => {
    const findings = findNestedConditionals('packages\\example\\index.ts', '\n\nconst v = a\n  ? b\n  : c ? d : e')
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ file: 'packages/example/index.ts', line: 3 })
    expect(findings[0]?.fingerprint).toMatch(/^[a-f0-9]{64}$/u)
  })

  it.each([
    ['whitespace and comments', 'const v = a ? b : c ? d : e', 'const v = a\n  ? /* then */ b\n  : c\n    ? d : e'],
    ['renamed values', 'const v = a ? b : c ? d : e', 'const label = flag ? first : second ? third : last'],
    ['reworded literals', "const v = 'a' ? 'b' : 'c' ? 'd' : 'e'", "const v = 'yes' ? 'alpha' : 'no' ? 'beta' : 'gamma'"],
    ['quote style', "const v = 'a' ? 'b' : 'c' ? 'd' : 'e'", 'const v = "a" ? "b" : "c" ? "d" : "e"'],
  ])('keeps the fingerprint through %s', (_name, original, text) => {
    expect(findNestedConditionals('input.ts', text).map(finding => finding.fingerprint))
      .toEqual(findNestedConditionals('input.ts', original).map(finding => finding.fingerprint))
  })

  it.each([
    ['nesting depth', 'const v = a ? b : c ? d : e ? f : g'],
    ['nesting side', 'const v = a ? b ? c : d : e'],
    ['operand structure', 'const v = a ? f(b) : c ? d : e'],
  ])('changes the fingerprint with a different %s', (_name, text) => {
    const original = 'const v = a ? b : c ? d : e'
    expect(findNestedConditionals('input.ts', text).map(finding => finding.fingerprint))
      .not.toEqual(findNestedConditionals('input.ts', original).map(finding => finding.fingerprint))
  })
})

describe('nested conditional inventory', () => {
  it('accepts recorded conditionals after formatting without rewriting the baseline', () => {
    const root = fixture()
    write(root, sourcePath, nested)
    const baseline = recordBaseline(root)
    write(root, sourcePath, 'const label = first\n  ? "a"\n  : /* else */ second ? "b" : "c"\n')
    expect(verifyNoNestedConditionals(root)).toBe(1)
    expect(verifyNoNestedConditionals(root, true)).toBe(1)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)
  })

  it.each([
    ['renamed values', 'const label = flag ? "a" : other ? "b" : "c"\n'],
    ['reworded literals', 'const label = first ? "alpha" : second ? "beta" : "gamma"\n'],
  ])('accepts a recorded expression after %s without rewriting the baseline', (_name, text) => {
    const root = fixture()
    write(root, sourcePath, nested)
    const baseline = recordBaseline(root)
    write(root, sourcePath, text)
    expect(verifyNoNestedConditionals(root)).toBe(1)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)
  })

  it.each([
    ['additional nested conditional', `${nested}const other = x ? y ? 1 : 2 : 3\n`],
    ['duplicate conditional', `${nested}${nested}`],
    ['deeper nesting', 'const label = first ? "a" : second ? "b" : third ? "c" : "d"\n'],
  ])('rejects an %s without changing the baseline', (_name, text) => {
    const root = fixture()
    write(root, sourcePath, nested)
    const baseline = recordBaseline(root)
    write(root, sourcePath, text)
    expect(() => verifyNoNestedConditionals(root)).toThrow(/nested conditional expressions are forbidden/u)
    expect(() => verifyNoNestedConditionals(root, true)).toThrow(/nested conditional expressions are forbidden/u)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)
  })

  it('permits a recorded count and rejects one more of the same shape', () => {
    const root = fixture()
    const twice = `${nested}const other = x ? y : z ? w : v\n`
    write(root, sourcePath, twice)
    recordBaseline(root)
    expect(verifyNoNestedConditionals(root)).toBe(2)
    write(root, sourcePath, `${twice}const third = p ? q : r ? s : t\n`)
    expect(() => verifyNoNestedConditionals(root)).toThrow(/nested conditional expressions are forbidden/u)
  })

  it('rejects a first violation when the inventory is empty', () => {
    const root = fixture()
    write(root, sourcePath, nested)
    expect(() => verifyNoNestedConditionals(root)).toThrow(`${sourcePath}:1`)
  })

  it('tolerates retired counts during ordinary checks and prunes them on demand', () => {
    const root = fixture()
    write(root, sourcePath, `${nested}const other = x ? y ? 1 : 2 : 3\n`)
    write(root, 'apps/retired.ts', 'const retired = a ? b ? c : d : e\n')
    const baseline = recordBaseline(root)
    write(root, sourcePath, nested)
    unlinkSync(join(root, 'apps/retired.ts'))
    expect(verifyNoNestedConditionals(root)).toBe(1)
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(baseline)
    expect(verifyNoNestedConditionals(root, true)).toBe(1)
    expect(JSON.parse(readFileSync(join(root, baselinePath), 'utf8')))
      .toEqual(countNestedConditionals(findNestedConditionals(sourcePath, nested)))
    expect(verifyNoNestedConditionals(root)).toBe(1)
  })

  it.each([
    ['not an object', '[]'],
    ['invalid JSON', '{'],
    ['excluded path', '{"vendor/input.ts":{"HASH":1}}'],
    ['invalid fingerprint', '{"input.ts":{"invalid":1}}'],
    ['zero count', '{"input.ts":{"HASH":0}}'],
  ])('rejects a malformed baseline: %s', (_name, text) => {
    const root = fixture()
    const contents = text.replaceAll('HASH', 'a'.repeat(64))
    write(root, baselinePath, contents)
    expect(() => verifyNoNestedConditionals(root, true)).toThrow()
    expect(readFileSync(join(root, baselinePath), 'utf8')).toBe(contents)
  })
})

describe('nested conditional source discovery', () => {
  it('checks tracked source across areas, extensions, tests and root configuration', () => {
    const root = fixture()
    const files = [
      'packages/example/src/input.ts',
      'apps/example/input.tsx',
      'scripts/input.mts',
      'website/input.cts',
      'packages/example/tests/input.js',
      'scripts/input.mjs',
      'config.ts',
    ]
    for (const file of files) write(root, file, nested)
    git(root, 'add', '.')
    expect(scanNestedConditionals(root).map(finding => finding.file)).toEqual(files.toSorted())
    expect(() => verifyNoNestedConditionals(root)).toThrow(/nested conditional expressions are forbidden/u)
  })

  it('includes untracked source while excluding ignored files, vendor and archives', () => {
    const root = fixture()
    write(root, '.gitignore', 'ignored/\n')
    for (const file of ['ignored/input.ts', 'vendor/input.ts', '.agents/notes/archived/input.ts', 'docs/input.md']) {
      write(root, file, nested)
    }
    git(root, 'add', '.')
    write(root, 'scripts/new.ts', nested)
    expect(scanNestedConditionals(root).map(finding => finding.file)).toEqual(['scripts/new.ts'])
    expect(() => verifyNoNestedConditionals(root)).toThrow('scripts/new.ts:1')
  })
})
