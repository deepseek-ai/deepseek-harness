/** Vitest reporter that records every case of one run as a CI result document. */
import type { Reporter, SerializedError, TestCase, TestModule, TestRunEndReason } from 'vitest/node'
import { openResults, repositoryFile, resultsDirectory } from './results.mjs'

function caseRecord(file: string | null, test: TestCase): object {
  const diagnostic = test.diagnostic()
  return {
    file,
    name: test.fullName,
    line: test.location?.line ?? null,
    column: test.location?.column ?? null,
    status: test.result().state,
    durationMs: diagnostic?.duration ?? null,
    retryCount: diagnostic?.retryCount ?? null,
    measurements: test.meta().measurements,
  }
}

function moduleRecords(module: TestModule): object[] {
  const file = repositoryFile(module.moduleId)
  // Code outside any case, such as a file that cannot load or a suite hook, fails without a failed case.
  const failures = [
    ...module.errors().length === 0 ? [] : [{ name: '(file)', location: undefined }],
    ...[...module.children.allSuites()].filter(suite => suite.errors().length > 0)
      .map(suite => ({ name: `${suite.fullName} > (suite)`, location: suite.location })),
  ].map(({ name, location }) => ({
    file, name, line: location?.line ?? null, column: location?.column ?? null, status: 'failed', durationMs: null, retryCount: null,
  }))
  return [...[...module.children.allTests()].map(test => caseRecord(file, test)), ...failures]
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

  public onTestRunEnd(modules: readonly TestModule[], errors: readonly SerializedError[], reason: TestRunEndReason): void {
    this.write?.(() => ({
      // Vitest reports `passed` for a run whose only failures are unhandled errors.
      outcome: errors.length > 0 && reason === 'passed' ? 'failed' : reason,
      unhandledErrors: errors.length,
      tests: modules.flatMap(moduleRecords),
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
