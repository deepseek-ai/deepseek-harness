/**
 * Vitest reporter that records every case of one run as a CI result document.
 * Retried cases can include the first observed error category, matcher and mapped source location.
 * The case's own line and column still identify its declaration. Never copy messages or stacks.
 */
import { isAbsolute } from 'node:path'
import type { Reporter, SerializedError, TestCase, TestModule, TestRunEndReason } from 'vitest/node'
import { openResults, repositoryFile, resultsDirectory } from './results.mjs'

const errorTypes = new Set(['AssertionError', 'TimeoutError', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'Error'])
const matcher = /^(toBe|toEqual|toStrictEqual|toMatch|toMatchObject|toContain|toHaveLength|toThrow|assert)(?=\s*\()/

function coordinate(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 2_147_483_647
}

/** Only a module Vite loaded can supply a file name. Never read a path taken from a thrown error. */
function sourceLocation(test: TestCase, error: SerializedError): object | undefined {
  const frame = error.stacks?.[0]
  if (!frame || typeof frame.file !== 'string' || !isAbsolute(frame.file) || !coordinate(frame.line)) return
  const source = test.project.vite.moduleGraph.getModuleById(frame.file)
  if (!source || source.file !== frame.file) return
  const file = repositoryFile(source.file)
  if (!file || file.length > 192 || !/^[\w@.+/-]+\.[cm]?[jt]sx?$/.test(file) || file.split('/').includes('node_modules')) return
  const column = coordinate(frame.column) ? frame.column : undefined
  let assertion: string | undefined
  if (error.name === 'AssertionError' && column !== undefined) {
    // Vitest reports the matcher column, but its operator can be shared by different matchers.
    const map = source.ssrTransformResult?.map ?? source.transformResult?.map
    if (map && 'sourcesContent' in map && map.sourcesContent.length === 1) {
      const line = map.sourcesContent[0]?.split('\n', frame.line)[frame.line - 1]
      assertion = line?.slice(column - 1).match(matcher)?.[1]
    }
  }
  return { file, line: frame.line, column, assertion }
}

function firstFailure(test: TestCase, error: SerializedError): object {
  const location = sourceLocation(test, error)
  // Vitest emits an ordinary Error for both timeout paths.
  if (error.name === 'Error' && typeof error.message === 'string') {
    if (/^Test timed out in \d+ms\.\nIf this is a long-running test,/.test(error.message)) {
      return { ...location, errorType: 'TimeoutError', assertion: 'testTimeout' }
    }
    if (/^Hook timed out in \d+ms\.\nIf this is a long-running hook,/.test(error.message)) {
      return { ...location, errorType: 'TimeoutError', assertion: 'hookTimeout' }
    }
  }
  return { ...location, errorType: error.name && errorTypes.has(error.name) ? error.name : 'Other' }
}

function caseRecord(file: string | null, test: TestCase, retry?: TestCase): object {
  const diagnostic = test.diagnostic()
  const result = test.result()
  // Vitest appends errors across retries, including recoveries. it.fails replaces or clears them.
  // Replayed prerequisites contribute time but only an original failure counts as a retry.
  const observedRetries = retry && result.state === 'failed' ? 1 : diagnostic?.retryCount ?? null
  const retryCount = test.options.fails ? null : observedRetries
  const first = retryCount ? result.errors?.[0] : undefined
  return {
    file,
    name: test.fullName,
    line: test.location?.line ?? null,
    column: test.location?.column ?? null,
    status: retry?.result().state ?? result.state,
    durationMs: diagnostic ? diagnostic.duration + (retry?.diagnostic()?.duration ?? 0) : null,
    retryCount,
    firstFailure: first ? firstFailure(test, first) : undefined,
    measurements: test.meta().measurements,
  }
}

interface WebReplay {
  readonly cases: ReadonlyMap<string, TestCase>
  readonly modules: readonly TestModule[]
}

function moduleRecords(module: TestModule, replay?: WebReplay, second = false): object[] {
  const file = repositoryFile(module.moduleId)
  // Code outside any case, such as a file that cannot load or a suite hook, fails without a failed case.
  const failures = [
    ...module.errors().length === 0 ? [] : [{ name: '(file)', location: undefined }],
    ...[...module.children.allSuites()].filter(suite => suite.errors().length > 0)
      .map(suite => ({ name: `${suite.fullName} > (suite)`, location: suite.location })),
  ].map(({ name, location }) => ({
    file, name, line: location?.line ?? null, column: location?.column ?? null, status: 'failed', durationMs: null, retryCount: null,
  }))
  // File and suite errors belong to the attempt that produced them. If collection
  // changed, preserve any new failures alongside the original unmet expectations.
  const cases = second
    ? [...module.children.allTests('failed')].filter(test => !replay?.cases.has(test.id))
    : [...module.children.allTests()]
  return [...cases.map(test => caseRecord(file, test, replay?.cases.get(test.id))), ...failures]
}

/** Records one Vitest process. `scope` names the suite that a root configuration owns. */
export default class CiVitestReporter implements Reporter {
  private readonly scope: string
  private write: ReturnType<typeof openResults>

  /** Vitest passes no scope when a command selects this file with `--reporter`; only coverage runs do that. */
  public constructor(options: { readonly scope?: string } = {}) {
    this.scope = options.scope ?? 'coverage'
  }

  public onInit(): void {
    this.write = openResults('vitest', { scope: this.scope })
  }

  public onTestRunEnd(
    modules: readonly TestModule[], errors: readonly SerializedError[], reason: TestRunEndReason,
    replay?: WebReplay,
  ): void {
    this.write?.(() => ({
      // Vitest reports `passed` for a run whose only failures are unhandled errors.
      outcome: errors.length > 0 && reason === 'passed' ? 'failed' : reason,
      unhandledErrors: errors.length,
      tests: [
        ...modules.flatMap(module => moduleRecords(module, replay)),
        ...replay?.modules.flatMap(module => moduleRecords(module, replay, true)) ?? [],
      ],
    }))
  }
}

/**
 * Test options that add the reporter to a root configuration beside Vitest's default reporters.
 * @param scope - suite name recorded in the document.
 * @returns options to spread into `test`, empty while recording is off.
 */
export function ciResultsReporters(scope: string): { includeTaskLocation?: true; reporters?: Array<string | Reporter> } {
  if (resultsDirectory() === undefined) return {}
  const annotations = process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : []
  return { includeTaskLocation: true, reporters: ['default', ...annotations, new CiVitestReporter({ scope })] }
}

/**
 * Command-line form of {@link ciResultsReporters} for a run whose `--reporter` flags replace the configured ones.
 * @returns Vitest arguments, empty while recording is off.
 */
export function ciResultsReporterArgs(): string[] {
  return resultsDirectory() === undefined ? [] : ['--includeTaskLocation', '--reporter=./scripts/ci-results/vitest-reporter.ts']
}
