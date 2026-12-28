import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAggregate, type Gate } from '../run-gates.ts'

const root = resolve(import.meta.dirname, '../..')
const fixtures = 'scripts/ci-results/fixtures'
/** One child runner takes a few seconds; a hung child must not hold the worker. */
const CHILD_TIMEOUT_MS = 60_000

interface Case {
  file: string | null
  name: string
  line: number | null
  status: string
  retryCount: number | null
  firstFailure?: unknown
  measurements?: unknown
  attempts?: unknown[]
}
interface Document { kind: string; outcome: string; tests?: Case[]; counts?: unknown; [field: string]: unknown }

let temporary = ''
let results = ''
beforeEach(() => {
  temporary = mkdtempSync(join(tmpdir(), 'dsh-ci-results-'))
  results = join(temporary, 'results')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(temporary, { recursive: true, force: true })
})

function run(args: readonly string[], env: Readonly<Record<string, string>> = {}): { status: number | null; stderr: string } {
  const inherited = Object.fromEntries(Object.entries(process.env)
    // The parent worker's Vitest state is not the child's, and the Actions reporter would annotate the parent job.
    .filter(([name]) => !name.startsWith('VITEST') && !name.startsWith('NODE_TEST') && name !== 'GITHUB_ACTIONS'))
  const child = spawnSync(process.execPath, args, {
    cwd: root, env: { ...inherited, DSH_CI_RESULTS_DIR: results, ...env }, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
  })
  if (child.error !== undefined) throw child.error
  expect(child.signal, 'the child ended through a signal').toBeNull()
  return child
}

/** Run fixtures through a configuration that adds the reporter as the root configurations do. */
function runVitest(names: readonly string[], env?: Readonly<Record<string, string>>): { status: number | null; stderr: string } {
  const config = join(temporary, 'vitest.config.ts')
  const path = (file: string): string => JSON.stringify(resolve(root, file).replaceAll('\\', '/'))
  writeFileSync(join(temporary, 'package.json'), '{ "type": "module" }\n')
  writeFileSync(config, [
    `import { ciResultsReporters } from ${path('scripts/ci-results/vitest-reporter.ts')}`,
    `export default { root: ${path('.')}, test: { ...ciResultsReporters('fixture'), setupFiles: [${path('scripts/test-proxy-environment.ts')}],`,
    `  include: ${JSON.stringify(names.map(name => `${fixtures}/${name}.fixture.ts`))} } }`,
  ].join('\n'))
  return run([resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config], env)
}

function documents(): Document[] {
  if (!existsSync(results)) return []
  return readdirSync(results).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(join(results, name), 'utf8')) as Document)
}

function brief(document: Document | undefined): string[] {
  return (document?.tests ?? []).map(test => `${test.status} ${test.file?.slice(fixtures.length + 1) ?? '-'}:${test.line ?? '-'} ${test.name}`)
}

describe('CI case retries', () => {
  it.each(['true', 'false'])('preserves explicit budgets in both spec projects with CI=%s', { timeout: CHILD_TIMEOUT_MS }, (ci) => {
    const config = join(temporary, 'vitest.config.ts')
    const path = (file: string): string => JSON.stringify(resolve(root, file).replaceAll('\\', '/'))
    writeFileSync(join(temporary, 'package.json'), '{ "type": "module" }\n')
    writeFileSync(config, [
      `import base from ${path('vitest.config.ts')}`,
      `export default { ...base, root: ${path('.')}, test: { ...base.test, projects: base.test.projects.map(p => ({ ...p,`,
      `  test: { ...p.test, include: ['${fixtures}/unit-retry.fixture.ts'] } })) } }`,
    ].join('\n'))
    expect(run([resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config], { CI: ci }).status).toBe(1)
    const cases = documents()[0]?.tests ?? []
    const negatives = cases.filter(test => test.name === 'expects failure only on the first call')
    expect(negatives.map(test => test.status)).toEqual(['passed', 'passed'])
    for (const test of negatives) expect(test.firstFailure).toBeUndefined()
    const budget = ci === 'true' ? 1 : 0
    for (const [name, status, retries] of [
      ['recovers', budget ? 'passed' : 'failed', budget],
      ['fails twice', 'failed', budget],
      ['opts out', 'failed', 0],
      ['skips initially', 'skipped', null],
      ['fails then skips', 'failed', budget],
      ['fails then skips with a cleanup error', 'failed', budget],
      ['uses two explicit retries', 'passed', 2],
    ] as const) {
      const selected = cases.filter(test => test.name === name)
      expect(selected).toHaveLength(2)
      for (const test of selected) {
        expect(test.retryCount).toBe(retries)
        expect(test.status).toBe(status)
        if (retries) {
          expect(test.firstFailure).toMatchObject({ errorType: 'AssertionError', assertion: 'toBe' })
        } else {
          expect(test.firstFailure).toBeUndefined()
        }
      }
    }
  })

  it.each([
    'recover', 'permanent', 'skip', 'setup', 'opt-out', 'retry-setup', 'retry-cleanup', 'suite-cleanup',
    'new-failure', 'missing-step', 'expected', 'explicit',
  ])('replays the failed web file in its project and shard (%s)', { timeout: CHILD_TIMEOUT_MS }, (scenario) => {
    const file = `${fixtures}/web-retry.e2e.ts`
    const mixed = scenario === 'expected' || scenario === 'explicit'
    const files = [file, `${fixtures}/${mixed ? 'web-no-replay.e2e' : 'unloadable.fixture'}.ts`]
    const config = join(temporary, 'vitest.config.ts')
    const sequencer = resolve(root, 'scripts/web-snapshot-sequencer.ts').replaceAll('\\', '/')
    writeFileSync(join(temporary, 'package.json'), '{ "type": "module" }\n')
    writeFileSync(config, [
      `import sequencer from ${JSON.stringify(sequencer)}`,
      'export default { test: { sequence: { sequencer }, projects: [{ extends: true, test: { name: "web",',
      `  include: ${JSON.stringify(files)} } }] } }`,
    ].join('\n'))
    const args = ['--import', 'tsx/esm', 'scripts/run-web-vitest.ts', '--config', config, '--project=web']
    const child = run(mixed ? args : [...args, '--shard=1/2'], {
      RETRY_FIXTURE_DIR: temporary, RETRY_CASE: scenario, CI: 'true', DSH_WEB_SNAPSHOT_SHARD_SHARES: '0.54,0.46',
    })
    const passed = scenario === 'recover'
    expect(child.status, child.stderr).toBe(passed ? 0 : 1)
    const workers = readFileSync(join(temporary, 'workers'), 'utf8').trim().split('\n')
    expect(workers).toHaveLength(scenario === 'setup' || scenario === 'opt-out' ? 1 : 2)
    expect(new Set(workers).size).toBe(workers.length)
    const [report, ...rest] = documents()
    expect(rest).toEqual([])
    expect(report?.outcome).toBe(passed ? 'passed' : 'failed')
    if (mixed) {
      expect(readFileSync(join(temporary, 'excluded'), 'utf8')).toBe('attempt\n')
      expect(report?.tests).toContainEqual(expect.objectContaining({ name: 'independent failure', status: 'failed', retryCount: 0 }))
    }
    const rows = report?.tests?.filter(test => test.file === file) ?? []
    if (scenario === 'setup' || scenario === 'retry-setup' || scenario === 'retry-cleanup') {
      expect(rows.pop()).toMatchObject({ name: '(file)', status: 'failed', retryCount: null })
    }
    if (scenario === 'setup') return
    if (scenario === 'suite-cleanup') {
      expect(rows.pop()).toMatchObject({ name: 'shared page > (suite)', status: 'failed', retryCount: null })
    }
    const retried = !['opt-out', 'skip', 'retry-setup', 'missing-step'].includes(scenario)
    expect(rows.map(test => [test.status, test.retryCount])).toEqual([
      [scenario === 'new-failure' ? 'failed' : 'passed', 0],
      [retried && scenario !== 'permanent' ? 'passed' : 'failed', retried ? 1 : 0],
      ['skipped', null],
    ])
    if (retried) {
      expect(rows[1]).toMatchObject({
        line: 28, firstFailure: { errorType: 'AssertionError', assertion: 'toEqual', file, line: 32 },
      })
    }
  })
})

describe('Vitest reporter', () => {
  it('records every case, a retry, a measurement, and a file that cannot load', { timeout: CHILD_TIMEOUT_MS }, () => {
    expect(runVitest(['cases', 'unloadable']).status).toBe(1)

    const [document, ...rest] = documents()
    expect(rest).toEqual([])
    expect(document).toMatchObject({ kind: 'vitest', scope: 'fixture', outcome: 'failed', unhandledErrors: 0 })
    expect(brief(document).sort()).toEqual([
      'failed cases.fixture.ts:7 suite > fails',
      'failed unloadable.fixture.ts:- (file)',
      'passed cases.fixture.ts:10 suite > measures',
      'passed cases.fixture.ts:6 suite > passes',
      'passed cases.fixture.ts:8 suite > recovers',
      'skipped cases.fixture.ts:9 suite > skipped',
    ])
    expect(document?.tests?.find(test => test.name === 'suite > recovers')).toMatchObject({
      retryCount: 1,
      firstFailure: { errorType: 'AssertionError', assertion: 'toBe', file: `${fixtures}/cases.fixture.ts`, line: 8, column: 55 },
    })
    expect(document?.tests?.filter(test => 'firstFailure' in test)).toHaveLength(1)
    expect(document?.tests?.find(test => test.name === 'suite > measures')?.measurements).toMatchObject([{ metric: 'openMs', ms: 900, budgetMs: 550 }])
  })

  it('packs the first failure of each retried case, including identical names', { timeout: 2 * CHILD_TIMEOUT_MS }, () => {
    expect(runVitest(['retries']).status).toBe(1)
    expect(run(['scripts/ci-results/pack.mjs'], { GITHUB_OUTPUT: join(temporary, 'output') }).status).toBe(0)
    const text = readFileSync(join(results, 'packed/ci-results.json'), 'utf8')
    const packed = JSON.parse(text) as { documents: Document[] }
    expect(JSON.stringify(packed.documents)).not.toContain('private')
    const cases = packed.documents[0]?.tests ?? []
    const file = `${fixtures}/retries.fixture.ts`
    expect(cases.map(({ name, status, retryCount, firstFailure }) => [name, status, retryCount, firstFailure])).toEqual([
      ['same name', 'passed', 2, { errorType: 'TypeError', file, line: 6, column: 28 }],
      ['same name', 'failed', 2, { errorType: 'AssertionError', assertion: 'toEqual', file, line: 7, column: 32 }],
      ['unrecognized error', 'failed', 1, { errorType: 'Other' }],
      ['expected failure', 'passed', null, undefined],
      ['unexpected pass', 'failed', null, undefined],
      ['no retry needed', 'passed', 0, undefined],
      ['test timeout', 'failed', 1, { errorType: 'TimeoutError', assertion: 'testTimeout', file, line: 26, column: 1 }],
      ['setup > hook timeout', 'failed', 1, { errorType: 'TimeoutError', assertion: 'hookTimeout', file, line: 28, column: 3 }],
      ['different matcher', 'failed', 1, { errorType: 'AssertionError', file, line: 33, column: 13 }],
      ['invalid position', 'failed', 1, { errorType: 'Error' }],
    ])
  })

  it('records a failed suite hook, which fails no case', { timeout: CHILD_TIMEOUT_MS }, () => {
    expect(runVitest(['hooks']).status).toBe(1)
    expect(brief(documents()[0])).toEqual([
      'passed hooks.fixture.ts:5 outer > cleanup fails > passes',
      'skipped hooks.fixture.ts:10 outer > setup fails > never runs',
      'failed hooks.fixture.ts:4 outer > cleanup fails > (suite)',
      'failed hooks.fixture.ts:8 outer > setup fails > (suite)',
    ])
  })

  it('keeps the exit code when documents cannot be written, and writes none when recording is off', { timeout: 2 * CHILD_TIMEOUT_MS }, () => {
    writeFileSync(join(temporary, 'file'), '')
    const blocked = runVitest(['clean'], { DSH_CI_RESULTS_DIR: join(temporary, 'file', 'results') })
    expect(blocked.status).toBe(0)
    expect(blocked.stderr).toContain('ci-results: a vitest document was not written')

    expect(runVitest(['clean'], { DSH_CI_RESULTS_DIR: '', RUNNER_TEMP: temporary }).status).toBe(0)
    expect(documents()).toEqual([])
  })
})

describe('node --test reporter', () => {
  const fixture = `${fixtures}/cases.fixture.mjs`

  it('records cases with their suites and lines, and counts a failing todo as skipped', () => {
    expect(run(['scripts/ci-results/node-test.mjs', fixture]).status).toBe(1)

    const [document] = documents()
    expect(document).toMatchObject({ kind: 'node-test', outcome: 'failed' })
    expect(brief(document)).toEqual([
      'passed cases.fixture.mjs:3 passes',
      'failed cases.fixture.mjs:4 fails',
      'skipped cases.fixture.mjs:5 todo',
      'skipped cases.fixture.mjs:6 skipped',
      'passed cases.fixture.mjs:8 suite > passes',
      'failed cases.fixture.mjs:9 suite > fails',
      'passed cases.fixture.mjs:12 parent whose own code fails > child',
      'failed cases.fixture.mjs:11 parent whose own code fails',
    ])
  })

  it('keeps the suite names of each file when two files run in parallel', () => {
    expect(run(['scripts/ci-results/node-test.mjs', `${fixtures}/parallel-a.fixture.mjs`, `${fixtures}/parallel-b.fixture.mjs`]).status).toBe(0)

    const [document] = documents()
    expect(brief(document).sort()).toEqual([
      'passed parallel-a.fixture.mjs:4 a suite > a first',
      'passed parallel-a.fixture.mjs:5 a suite > a second',
      'passed parallel-a.fixture.mjs:7 a top',
      'passed parallel-b.fixture.mjs:4 b suite > b first',
      'passed parallel-b.fixture.mjs:6 b top',
    ])
  })

  it('runs the same tests when recording is off or documents cannot be written', () => {
    expect(run(['scripts/ci-results/node-test.mjs', fixture], { DSH_CI_RESULTS_DIR: '' }).status).toBe(1)
    expect(documents()).toEqual([])

    writeFileSync(join(temporary, 'file'), '')
    const passing = ['scripts/ci-results/node-test.mjs', '--test-name-pattern=^passes$', fixture]
    expect(run(passing, { DSH_CI_RESULTS_DIR: join(temporary, 'file', 'results') }).status).toBe(0)
  })
})

describe('gate results', () => {
  const gate = (id: string, code: string, options: Partial<Gate> = {}): Gate =>
    ({ id, label: id, displayCommand: id, command: process.execPath, args: ['-e', code], ...options })
  const run = (gates: Gate[], workers = 4): Promise<number> => runAggregate('fixture', gates, { workers, source: 'the test' })
  const touch = (name: string): string => `require("fs").writeFileSync(${JSON.stringify(join(temporary, name))}, "")`
  beforeEach(() => {
    vi.stubEnv('DSH_CI_RESULTS_DIR', results)
    // In GitHub Actions the directory must resolve inside RUNNER_TEMP, which the runner sets to its own temp.
    vi.stubEnv('RUNNER_TEMP', temporary)
    // The CI job running this suite sets both for its own gates.
    vi.stubEnv('DSH_GATE_FAIL_FAST', '')
    vi.stubEnv('DSH_GATE_CONCURRENCY', '')
  })

  it('records each gate as a case with its attempts, including a recovery, a skip, and streamed output', async () => {
    const marker = JSON.stringify(join(temporary, 'marker'))
    await expect(run([
      gate('streams', 'console.log("one\\ntwo")', { streamOutput: true }),
      gate('fails', 'process.exit(3)'),
      gate('blocked', '', { needs: ['fails'] }),
      gate('recovers', `if (!require("fs").existsSync(${marker})) { ${touch('marker')}; process.exit(1) }`, { retries: 1, retryDelayMs: 0 }),
    ])).resolves.toBe(1)

    const [document, ...rest] = documents()
    expect(rest).toEqual([])
    expect(document).toMatchObject({ kind: 'gate', scope: 'fixture', outcome: 'failed' })
    const cases = new Map(document?.tests?.map(test => [test.name, test]))
    expect([...cases.keys()].sort()).toEqual(['blocked', 'fails', 'recovers', 'streams'])
    expect(cases.get('streams')).toMatchObject({
      file: null, line: null, status: 'passed', retryCount: 0, attempts: [{ status: 'passed', exitCode: 0, output: { stdout: { bytes: 8, lines: 2 } } }],
    })
    expect(cases.get('fails')).toMatchObject({ status: 'failed', attempts: [{ status: 'failed', exitCode: 3, signalCode: null, aborted: false }] })
    expect(cases.get('blocked')).toMatchObject({ status: 'skipped', retryCount: 0, attempts: [] })
    expect(cases.get('recovers')).toMatchObject({ status: 'passed', retryCount: 1, attempts: [{ status: 'failed', exitCode: 1 }, { status: 'passed', exitCode: 0 }] })
  })

  it('does not count an aborted gate as passed', async () => {
    vi.stubEnv('DSH_GATE_FAIL_FAST', '1')
    const started = JSON.stringify(join(temporary, 'started'))
    await expect(run([
      // It would exit 0 by itself, so only the abort explains any other record.
      gate('aborted', `${touch('started')}; setTimeout(() => {}, ${CHILD_TIMEOUT_MS})`),
      gate('fails', `const wait = () => require("fs").existsSync(${started}) ? process.exit(1) : setTimeout(wait, 5); wait()`),
    ])).resolves.toBe(1)
    expect(documents()[0]?.tests?.find(test => test.name === 'aborted')).toMatchObject({ status: 'skipped', attempts: [{ aborted: true }] })
  })

  it('leaves the settled gates in a started document while a later gate runs', async () => {
    // The second gate reads the document that a killed run would leave behind.
    const copy = `const fs = require("fs"), dir = ${JSON.stringify(results)}; fs.copyFileSync(dir + "/" + fs.readdirSync(dir).find(name => name.endsWith(".json")), ${JSON.stringify(join(temporary, 'snapshot'))})`
    await expect(run([gate('first', ''), gate('second', copy, { needs: ['first'] })], 1)).resolves.toBe(0)
    const snapshot = JSON.parse(readFileSync(join(temporary, 'snapshot'), 'utf8')) as Document
    expect([snapshot.outcome, snapshot.tests?.map(test => `${test.name} ${test.status}`)]).toEqual(['started', ['first passed']])
    expect(documents()[0]).toMatchObject({ outcome: 'passed' })
  })

  it('keeps the exit codes when documents cannot be written', async () => {
    writeFileSync(join(temporary, 'file'), '')
    vi.stubEnv('DSH_CI_RESULTS_DIR', join(temporary, 'file', 'results'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await expect(run([gate('passes', '')])).resolves.toBe(0)
      await expect(run([gate('fails', 'process.exit(1)')])).resolves.toBe(1)
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('packed upload', () => {
  function pack(
    written: readonly Document[],
    files: Readonly<Record<string, string>> = {},
    env: Readonly<Record<string, string>> = {},
  ): Document[] | undefined {
    mkdirSync(results, { recursive: true })
    for (const [index, document] of written.entries()) writeFileSync(join(results, `${index}.json`), JSON.stringify(document))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(results, name), text)
    const output = join(temporary, 'output')
    writeFileSync(output, '')
    expect(run(['scripts/ci-results/pack.mjs'], { GITHUB_OUTPUT: output, GITHUB_JOB: 'job', GITHUB_RUN_ATTEMPT: '2', DSH_CI_RESULTS_JOB_INDEX: '3', ...env }).status).toBe(0)
    const file = /^file=(.+)$/m.exec(readFileSync(output, 'utf8'))?.[1]
    if (file === undefined) return undefined
    const packed = JSON.parse(readFileSync(file, 'utf8')) as { documents: Document[] }
    expect(packed).toMatchObject({ schemaVersion: 1, job: 'job', runAttempt: 2, jobIndex: 3 })
    return packed.documents
  }
  const test = (name: string, fields: Partial<Case> = {}): Case => ({ file: 'a.ts', name, line: 1, status: 'passed', retryCount: 0, ...fields })

  it('uploads nothing without documents', () => {
    expect(pack([])).toBeUndefined()
  })

  it.each(['vitest', 'pytest', 'node-test', 'gate'])('keeps every case and the counts of a clean %s run', (kind) => {
    expect(pack([{ kind, outcome: 'passed', tests: [test('a'), test('b', { status: 'skipped' })] }]))
      .toEqual([{ kind, outcome: 'passed', counts: { passed: 1, failed: 0, skipped: 1 }, tests: [test('a'), test('b', { status: 'skipped' })] }])
  })

  it('keeps a run with a failure or a retry unchanged in substance, and every other document', () => {
    const kept: Document[] = [
      { kind: 'vitest', outcome: 'failed', tests: [test('a', { status: 'failed' }), test('b')] },
      { kind: 'vitest', outcome: 'passed', tests: [test('a', { retryCount: 1 }), test('b')] },
      { kind: 'vitest', outcome: 'passed', tests: [test('a', { measurements: [{ ms: 1 }] })] },
      { kind: 'vitest', outcome: 'started' },
      { kind: 'coverage', outcome: 'passed' },
      { kind: 'gate', outcome: 'started', tests: [test('lint')] },
      { kind: 'gate', outcome: 'passed', tests: [test('allowed to fail', { status: 'failed' })] },
    ]
    expect(pack(kept)).toMatchObject(kept)
  })

  it('skips a document that cannot be parsed and keeps the others', () => {
    const output = join(temporary, 'output')
    const packed = pack([{ kind: 'vitest', outcome: 'passed', tests: [test('a')] }], { 'broken.json': '{"kind": "vitest", "tests": [' })
    expect(packed).toEqual([{ kind: 'vitest', outcome: 'passed', counts: { passed: 1, failed: 0, skipped: 0 }, tests: [test('a')] }])
    expect(existsSync(output)).toBe(true)
    // Only invalid documents means no artifact at all.
    rmSync(results, { recursive: true })
    expect(pack([], { 'broken.json': '{' })).toBeUndefined()
  })

  it('ignores a symbolic link among the input documents', () => {
    const outside = join(temporary, 'outside.json')
    writeFileSync(outside, JSON.stringify({ kind: 'vitest', outcome: 'failed', tests: [test('outside', { status: 'failed' })] }))
    // The link is written into the results directory after the pack helper's files, so it is not an input.
    mkdirSync(results, { recursive: true })
    symlinkSync(outside, join(results, 'link.json'))
    writeFileSync(join(results, '0.json'), JSON.stringify({ kind: 'vitest', outcome: 'passed', tests: [test('a')] }))
    const output = join(temporary, 'output')
    writeFileSync(output, '')
    expect(run(['scripts/ci-results/pack.mjs'], { GITHUB_OUTPUT: output, GITHUB_JOB: 'job', GITHUB_RUN_ATTEMPT: '2', DSH_CI_RESULTS_JOB_INDEX: '3' }).status).toBe(0)
    const file = /^file=(.+)$/m.exec(readFileSync(output, 'utf8'))?.[1] ?? ''
    const packed = JSON.parse(readFileSync(file, 'utf8')) as { documents: Document[] }
    expect(packed.documents.flatMap(document => document.tests?.map(test => test.name) ?? [])).toEqual(['a'])
  })

  it('refuses a linked packed directory and leaves the link target untouched', () => {
    const target = join(temporary, 'target')
    mkdirSync(target)
    mkdirSync(results, { recursive: true })
    writeFileSync(join(results, '0.json'), JSON.stringify({ kind: 'vitest', outcome: 'passed', tests: [test('a')] }))
    symlinkSync(target, join(results, 'packed'), process.platform === 'win32' ? 'junction' : 'dir')
    const output = join(temporary, 'output')
    writeFileSync(output, '')
    expect(run(['scripts/ci-results/pack.mjs'], { GITHUB_OUTPUT: output, GITHUB_JOB: 'job', GITHUB_RUN_ATTEMPT: '2', DSH_CI_RESULTS_JOB_INDEX: '3' }).status).toBe(0)
    expect(readFileSync(output, 'utf8')).toBe('')
    expect(readdirSync(target)).toEqual([])
  })

  it('in GitHub Actions requires the results directory to resolve inside RUNNER_TEMP', () => {
    const inside = join(temporary, 'runner', 'ci-results')
    mkdirSync(inside, { recursive: true })
    writeFileSync(join(inside, '0.json'), JSON.stringify({ kind: 'vitest', outcome: 'passed', tests: [test('a')] }))
    const output = join(temporary, 'output')
    const packWith = (directory: string): string => {
      writeFileSync(output, '')
      expect(run(['scripts/ci-results/pack.mjs'], {
        GITHUB_OUTPUT: output, GITHUB_JOB: 'job', GITHUB_RUN_ATTEMPT: '2', DSH_CI_RESULTS_JOB_INDEX: '3',
        GITHUB_ACTIONS: 'true', RUNNER_TEMP: join(temporary, 'runner'), DSH_CI_RESULTS_DIR: directory,
      }).status).toBe(0)
      return readFileSync(output, 'utf8')
    }
    expect(packWith('ci-results')).toContain('file=')
    expect(packWith(join(temporary, 'outside'))).toBe('')
    expect(packWith('../outside')).toBe('')
    expect(packWith('a/../ci-results')).toContain('file=')
  })

  it('removes host paths and control characters from names and keeps other text with slashes', () => {
    const names = [`cwd ${root}/a`, `home ${homedir()}/b`, '\x1B[31mred\x1B[0m\x07 text', 'GET /api/v1/sessions', '/model']
    const [document] = pack([{ kind: 'vitest', outcome: 'failed', tests: names.map(name => test(name, { status: 'failed' })) }]) ?? []
    expect(document?.tests?.map(({ name }) => name)).toEqual(['cwd [path]/a', 'home [path]/b', 'red text', 'GET /api/v1/sessions', '/model'])
  })
})
