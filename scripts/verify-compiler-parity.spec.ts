import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { removeFixtureSafely } from './test-fixture-cleanup.ts'
import { PARITY_STEPS, compareCompilers, compareResults, outputDigests, parseParityArguments } from './verify-compiler-parity.ts'
import type { CompilerResult, ParityItem, ParityStep, StepOutcome } from './verify-compiler-parity.ts'

const passed: StepOutcome = { status: 0, stdout: '', stderr: '' }
const names = ['left', 'right'] as const

function result(steps: Partial<Record<ParityStep, StepOutcome>> = {}, files: Record<string, string> = {}): CompilerResult {
  return {
    steps: { 'host packages': passed, 'client packages': passed, 'host aggregate': passed, 'client aggregate': passed, ...steps },
    files: new Map(Object.entries(files)),
  }
}

/** Counts of agreeing items and the difference lines, by item name. */
function summary(items: readonly ParityItem[]): Record<string, [same: number, different: readonly string[]]> {
  return Object.fromEntries(items.map(({ item, same, different }) => [item, [same, different]]))
}

describe('comparison arguments', () => {
  it('takes any two implementations and requires identical output bytes by default', () => {
    expect(parseParityArguments(['typescript7', 'tsrs'])).toEqual({ compilers: ['typescript7', 'tsrs'], outputs: 'bytes' })
    expect(parseParityArguments(['tsrs', 'typescript6', '--outputs', 'names'])).toEqual({ compilers: ['tsrs', 'typescript6'], outputs: 'names' })
    expect(parseParityArguments(['--outputs=bytes', 'typescript6', 'typescript7']).compilers).toEqual(['typescript6', 'typescript7'])
  })

  it.each([[[]], [['tsrs']], [['tsrs', 'tsrs']], [['tsrs', 'typescript']], [['typescript6', 'typescript7', 'tsrs']], [['constructor', 'tsrs']]])(
    'rejects %j',
    (args) => { expect(() => parseParityArguments(args)).toThrow('expected two different implementations of typescript6, typescript7,') },
  )

  it('rejects an unknown output scope', () => {
    expect(() => parseParityArguments(['typescript7', 'tsrs', '--outputs', 'maps'])).toThrow('--outputs must be bytes or names, got "maps"')
  })
})

describe('compiler result comparison', () => {
  it('counts identical reports and output files as the same', () => {
    const failed: StepOutcome = { status: 2, stdout: 'src/a.ts(1,1): error TS2322: mismatch\n', stderr: '' }
    const files = { 'a/lib/index.js': 'aa', 'a/lib/index.d.ts': 'bb' }
    const items = compareResults(names, result({ 'host aggregate': failed }, files), result({ 'host aggregate': failed }, files), 'bytes')
    expect(summary(items)).toEqual({
      'step results': [PARITY_STEPS.length, []],
      'step diagnostics': [PARITY_STEPS.length, []],
      'output file names': [2, []],
      'output file bytes': [2, []],
    })
    expect(items.every(item => item.required)).toBe(true)
  })

  it('accepts different non-zero exit codes, which the implementations number differently', () => {
    const diagnostics = 'src/a.ts(1,1): error TS2322: mismatch\n'
    const items = compareResults(
      names,
      result({ 'host aggregate': { status: 1, stdout: diagnostics, stderr: '' } }),
      result({ 'host aggregate': { status: 2, stdout: diagnostics, stderr: '' } }),
      'bytes',
    )
    expect(summary(items)['step results']).toEqual([PARITY_STEPS.length, []])
  })

  it('reports one implementation passing where the other fails', () => {
    const items = compareResults(names, result(), result({ 'client packages': { ...passed, status: 2 } }), 'bytes')
    expect(summary(items)['step results']).toEqual([PARITY_STEPS.length - 1, ['client packages: left exited with 0, right with 2']])
  })

  it('reports different diagnostics and names the first differing line', () => {
    const left = { status: 2, stdout: 'a.ts(1,1): error TS1: one\nb.ts(2,2): error TS2: two\n', stderr: '' }
    const right = { status: 2, stdout: 'a.ts(1,1): error TS1: one\nb.ts(2,9): error TS2: two\n', stderr: '' }
    const items = compareResults(names, result({ 'host packages': left }), result({ 'host packages': right, 'client aggregate': { ...passed, stderr: 'warning\n' } }), 'bytes')
    expect(summary(items)['step diagnostics']).toEqual([PARITY_STEPS.length - 2, [
      'host packages: stdout line 2: left "b.ts(2,2): error TS2: two", right "b.ts(2,9): error TS2: two"',
      'client aggregate: stderr line 1: left "", right "warning"',
    ]])
  })

  it('reports a missing diagnostic at the end of a report', () => {
    const one = 'a.ts(1,1): error TS1: one'
    const items = compareResults(
      names,
      result({ 'host packages': { status: 2, stdout: `${one}\nb.ts(2,2): error TS2: two`, stderr: '' } }),
      result({ 'host packages': { status: 2, stdout: one, stderr: '' } }),
      'bytes',
    )
    expect(summary(items)['step diagnostics']?.[1]).toEqual(['host packages: stdout line 2: left "b.ts(2,2): error TS2: two", right ""'])
  })

  it('reports files that only one implementation wrote and files whose bytes differ', () => {
    const left = result({}, { 'a/lib/same.js': 'aa', 'a/lib/changed.d.ts': 'bb', 'a/lib/left-only.js.map': 'cc' })
    const right = result({}, { 'a/lib/same.js': 'aa', 'a/lib/changed.d.ts': 'xx', 'a/lib/right-only.js': 'dd' })
    expect(summary(compareResults(names, left, right, 'bytes'))).toMatchObject({
      'output file names': [2, ['a/lib/left-only.js.map: written by left only', 'a/lib/right-only.js: written by right only']],
      'output file bytes': [1, ['a/lib/changed.d.ts']],
    })
  })

  it('requires identical bytes only in the bytes scope', () => {
    const [left, right] = [result({}, { 'a/lib/index.js': 'aa' }), result({}, { 'a/lib/index.js': 'bb' })]
    const required = (outputs: 'bytes' | 'names') => compareResults(names, left, right, outputs).map(item => [item.item, item.required])
    expect(required('bytes')).toEqual([['step results', true], ['step diagnostics', true], ['output file names', true], ['output file bytes', true]])
    expect(required('names')).toEqual([['step results', true], ['step diagnostics', true], ['output file names', true], ['output file bytes', false]])
    expect(summary(compareResults(names, left, right, 'names'))['output file bytes']).toEqual([0, ['a/lib/index.js']])
  })
})

/** Two aggregates over one leaf project, as the repository's two compiler faces. */
function fixture(): { root: string; clean: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-compiler-parity-'))
  onTestFinished(() => { removeFixtureSafely(root) })
  const options = { target: 'ES2024', module: 'NodeNext', strict: true, composite: true, types: [] }
  mkdirSync(join(root, 'leaf/src'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - leaf\n  - absent/*\n')
  writeFileSync(join(root, 'leaf/src/index.ts'), 'export const value: number = 42\nexport type Pair = [left: string, right: number]\n')
  writeFileSync(join(root, 'leaf/tsconfig.json'), JSON.stringify({
    compilerOptions: { ...options, rootDir: 'src', outDir: 'lib/types', declaration: true, declarationMap: true, sourceMap: true },
    include: ['src'],
  }))
  writeFileSync(join(root, 'aggregate.ts'), 'import { value } from "./leaf/src/index.js"\nexport const aggregate: number = value\n')
  for (const face of ['host', 'client']) {
    writeFileSync(join(root, `tsconfig.${face}.json`), JSON.stringify({
      compilerOptions: { ...options, noEmit: true },
      include: ['aggregate.ts'],
      references: [{ path: './leaf' }],
    }))
  }
  return {
    root,
    clean() {
      rmSync(join(root, 'leaf/lib'), { recursive: true, force: true })
      for (const file of globSync('**/*.tsbuildinfo', { cwd: root })) rmSync(join(root, file))
    },
  }
}

describe('output digests', () => {
  it('digests the build output of workspace packages except tsbuildinfo files', () => {
    const { root } = fixture()
    for (const file of [
      'leaf/lib/types/index.js', 'leaf/lib/types/index.d.ts', 'leaf/lib/tsconfig.tsbuildinfo',
      'leaf/node_modules/dependency/lib/index.js', 'tmp/tool/lib/library.so', 'lib/outside-a-package.js',
    ]) {
      mkdirSync(join(root, file, '..'), { recursive: true })
      writeFileSync(join(root, file), file)
    }
    const digests = outputDigests(root)
    expect([...digests.keys()]).toEqual(['leaf/lib/types/index.d.ts', 'leaf/lib/types/index.js'])
    expect(digests.get('leaf/lib/types/index.js')).toMatch(/^[0-9a-f]{64}$/)
    expect(digests.get('leaf/lib/types/index.js')).not.toBe(digests.get('leaf/lib/types/index.d.ts'))
  })

  it('fails when there is nothing to compare', () => {
    const { root } = fixture()
    expect(() => outputDigests(root)).toThrow('the build left no output file to compare')
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'overrides: {}\n')
    expect(() => outputDigests(root)).toThrow('pnpm-workspace.yaml lists no packages')
  })
})

describe('compiler comparison over a project', () => {
  const invalidAggregate = 'import { value } from "./leaf/src/index.js"\nexport const aggregate: string = value\n'

  it('finds the two TypeScript 7 implementations identical, including diagnostics', () => {
    const { root, clean } = fixture()
    writeFileSync(join(root, 'aggregate.ts'), invalidAggregate)
    const items = compareCompilers(root, { compilers: ['typescript7', 'tsrs'], outputs: 'bytes' }, clean)
    expect(summary(items)).toEqual({
      'step results': [4, []],
      'step diagnostics': [4, []],
      'output file names': [4, []],
      'output file bytes': [4, []],
    })
  }, 120_000)

  it.each(['typescript7', 'tsrs'] as const)('finds the same results and file names from typescript6 and %s, and counts the differing bytes', (compiler) => {
    const { root, clean } = fixture()
    const items = compareCompilers(root, { compilers: ['typescript6', compiler], outputs: 'names' }, clean)
    expect(items.filter(item => item.required && item.different.length > 0)).toEqual([])
    const bytes = items.find(item => item.item === 'output file bytes')
    // TypeScript 6 writes `sourceRoot` into both maps; the declaration and the JavaScript are identical here.
    expect(bytes).toMatchObject({ same: 2, different: ['leaf/lib/types/index.d.ts.map', 'leaf/lib/types/index.js.map'], required: false })
  }, 120_000)

  it('reports results, diagnostics, and bytes that differ between the two builds', () => {
    const { root, clean } = fixture()
    let builds = 0
    // The second build compiles different sources: its result must not pass as equal.
    const items = compareCompilers(root, { compilers: ['typescript7', 'tsrs'], outputs: 'bytes' }, () => {
      clean()
      if (++builds === 2) {
        writeFileSync(join(root, 'leaf/src/index.ts'), 'export const value: number = 43\n')
        writeFileSync(join(root, 'aggregate.ts'), invalidAggregate)
      }
    })
    expect(summary(items)).toMatchObject({
      'step results': [2, ['host aggregate: typescript7 exited with 0, tsrs with 2', 'client aggregate: typescript7 exited with 0, tsrs with 2']],
      'step diagnostics': [2, [
        expect.stringContaining('host aggregate: stdout line 1: typescript7 "", tsrs "aggregate.ts(2,14): error TS2322'),
        expect.stringContaining('client aggregate: stdout line 1: typescript7 "", tsrs "aggregate.ts(2,14): error TS2322'),
      ]],
      'output file names': [4, []],
    })
    expect(summary(items)['output file bytes']?.[1]).toEqual(expect.arrayContaining(['leaf/lib/types/index.d.ts', 'leaf/lib/types/index.js']))
  }, 120_000)
})
