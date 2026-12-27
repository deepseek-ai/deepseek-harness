import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const load = createRequire(import.meta.url)
const { createCoverageMap } = load('istanbul-lib-coverage') as { createCoverageMap: (records: object) => object }
const { createContext } = load('istanbul-lib-report') as { createContext: (options: { coverageMap: object }) => object }
const LocationsReport = load('../coverage-uncovered-locations.cjs') as new (options: { projectRoot: string; thresholds: object }) => {
  execute(context: object): void
}

interface ResultDocument {
  totals: { statements: object }
  files: Array<{ path: string }>
  violations: Array<{ path: string; metric: string }>
  uncovered: { locations: object[]; truncated: boolean }
}

const THRESHOLDS = { perFile: true, statements: 100, branches: 100, functions: 100, lines: 100 }
const span = (line: number, column: number, end = column + 5): object => ({ start: { line, column }, end: { line, column: end } })

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-coverage-locations-'))
  // In GitHub Actions the results directory must resolve inside RUNNER_TEMP.
  vi.stubEnv('RUNNER_TEMP', root)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

/** Coverage of one file whose statement `n` starts on line `n + 1` and ran `hits[n]` times. */
function file(name: string, hits: readonly number[], extra: object = {}): object {
  const path = join(root, name)
  return {
    path,
    statementMap: Object.fromEntries(hits.map((_, index) => [index, span(index + 1, 2)])),
    s: Object.fromEntries(hits.entries()),
    fnMap: {}, f: {}, branchMap: {}, b: {}, ...extra,
  }
}

function report(results: string, files: readonly object[]): { printed: string[]; warnings: string[]; documents: ResultDocument[] } {
  vi.stubEnv('DSH_CI_RESULTS_DIR', results)
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const records = Object.fromEntries(files.map(record => [(record as { path: string }).path, record]))
  new LocationsReport({ projectRoot: root, thresholds: THRESHOLDS }).execute(createContext({ coverageMap: createCoverageMap(records) }))
  let names: string[] = []
  try {
    names = readdirSync(results)
  } catch (_absent) {
    // No document was written.
  }
  return {
    printed: log.mock.calls.map(([line]) => String(line)),
    warnings: warn.mock.calls.map(([line]) => String(line)),
    documents: names.map(name => JSON.parse(readFileSync(join(results, name), 'utf8')) as ResultDocument),
  }
}

describe('coverage result document', () => {
  it('records merged totals and only the files, violations, and locations with gaps', () => {
    const gaps = file('src/gaps.ts', [1, 0], {
      fnMap: { 0: { name: 'neverCalled', decl: span(4, 9), loc: span(4, 9) } }, f: { 0: 0 },
      branchMap: { 0: { type: 'cond-expr', loc: span(5, 0), locations: [span(5, 4), span(5, 12)] } }, b: { 0: [3, 0] },
    })
    const { documents, printed } = report(join(root, 'results'), [file('src/full.ts', [1, 1]), gaps])

    expect(documents).toEqual([expect.objectContaining({ kind: 'coverage', outcome: 'failed', thresholds: THRESHOLDS })])
    const [document] = documents
    expect(document?.totals.statements).toMatchObject({ total: 4, covered: 3, pct: 75 })
    expect(document?.files.map(({ path }) => path)).toEqual(['src/gaps.ts'])
    expect(document?.violations.map(({ path, metric }) => `${path} ${metric}`))
      .toEqual(['src/gaps.ts lines', 'src/gaps.ts branches', 'src/gaps.ts functions', 'src/gaps.ts statements'])
    expect(document?.uncovered).toEqual({
      locations: [
        { path: 'src/gaps.ts', line: 2, column: 3, kind: 'statement' },
        { path: 'src/gaps.ts', line: 4, column: 10, kind: 'function', name: 'neverCalled' },
        { path: 'src/gaps.ts', line: 5, column: 13, kind: 'branch', arm: 2 },
      ],
      truncated: false,
    })
    expect(printed.filter(line => line.startsWith('src/'))).toHaveLength(3)
  })

  it('passes with full coverage and bounds the location list without changing the totals', () => {
    const passed = report(join(root, 'passed'), [file('src/full.ts', [1])])
    expect(passed.documents).toEqual([expect.objectContaining({ outcome: 'passed', files: [], violations: [], uncovered: { locations: [], truncated: false } })])

    const { documents: [document] } = report(join(root, 'many'), [file('src/none.ts', Array.from({ length: 1001 }, () => 0))])
    expect(document?.totals.statements).toMatchObject({ total: 1001, covered: 0 })
    expect([document?.uncovered.locations.length, document?.uncovered.truncated]).toEqual([1000, true])
  })

  it('prints the same locations when the document cannot be written or recording is off', () => {
    writeFileSync(join(root, 'blocker'), '')
    const blocked = report(join(root, 'blocker', 'results'), [file('src/none.ts', [0])])
    expect(blocked.printed).toContain('src/none.ts:1:3 uncovered statement (to 1:8)')
    expect(blocked.warnings).toEqual([expect.stringContaining('ci-results: a coverage document was not written')])

    vi.restoreAllMocks()
    const off = report('', [file('src/none.ts', [0])])
    expect(off.printed).toEqual(blocked.printed)
    expect(off.warnings).toEqual([])
  })
})
