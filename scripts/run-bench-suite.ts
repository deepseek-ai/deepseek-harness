/** Run the benchmark suite in the phases its measurements tolerate, re-running a failed phase once. */
import { resolve } from 'node:path'
import { PLATFORM_SELECTION, type Platform } from '../benchmarks/transcript-restyle-browser/baseline.ts'
import { BENCH_PHASES, type BenchPhase, type BenchReportPhase } from './bench-phase.ts'
import { runPnpmCommand } from './compile-referenced-projects.ts'

/** Takes about two thirds of the serial time when it checks every layout, so the phases divide its layouts. */
export const RESTYLE_BENCH_FILE = 'benchmarks/transcript-restyle-browser/transcript-restyle.bench.ts'

/**
 * Cases whose wall-clock endpoints cannot absorb a sibling: they drive a
 * browser page, compare animation frames or paced streams, or spawn fresh
 * children and budget their startup. Corpus cases tolerate a sibling.
 */
export const SERIAL_BENCH_FILES = [
  'benchmarks/long-session-browser/long-session.bench.ts',
  'benchmarks/rightbar-drag-browser/rightbar-drag.bench.ts',
  'benchmarks/tool-history-browser/tool-history.bench.ts',
  // Both check work, not time. They need this phase's browser, and eight pages at a time would slow a sibling.
  'benchmarks/transcript-restyle-browser/measurement.bench.ts',
  RESTYLE_BENCH_FILE,
  'benchmarks/user-text/user-text.bench.client.ts',
  // Decode minima budget 10 ms and 30 ms; a sibling's sustained CPU load
  // slows every sample, which a minimum cannot absorb.
  'benchmarks/historical-image/historical-image.bench.client.ts',
  'benchmarks/conversation-fold/conversation-fold.bench.client.ts',
  'benchmarks/active-stream-reconnect/reconnect.bench.client.ts',
  // Fresh-child reopen case: its endpoints budget 63 ms and 120 ms, and a
  // sibling process pushed them to 76 ms and 131 ms.
  'benchmarks/session-open/session-open.bench.ts',
  // Request-history budgets 297 ms against a 212 ms healthy median; a sibling
  // pushed it to 342 ms.
  'benchmarks/agent-continuation/agent-continuation.bench.ts',
  // Budgets the first conversation's latency over later ones in one process; a
  // sibling's CPU load lands on single conversations and moves that difference.
  'benchmarks/first-request/first-request.bench.ts',
  // Built-CLI launch case: it budgets the startup difference between two homes.
  'benchmarks/web-startup/web-startup.bench.ts',
] as const

const CONFIG = ['--config', 'vitest.bench.config.ts'] as const
const ONE_FILE_AT_A_TIME = ['--no-file-parallelism', '--maxWorkers=1'] as const

/** Whole-phase attempts: a failed measurement re-runs every file of its phase once. */
const PHASE_ATTEMPTS = 2

/** What one phase runs. */
export interface BenchPhaseSelection {
  /** Vitest arguments after `vitest run`. */
  readonly args: readonly string[]
  /** Layouts that {@link RESTYLE_BENCH_FILE} checks in this phase. */
  readonly restylePlatforms: readonly Platform[]
}

/** The files and layouts of each phase. */
export const BENCH_PHASE_SELECTIONS: Readonly<Record<BenchPhase, BenchPhaseSelection>> = {
  first: { args: [...CONFIG, ...SERIAL_BENCH_FILES.map(file => `--exclude=${file}`)], restylePlatforms: [] },
  desktop: { args: [...CONFIG, ...ONE_FILE_AT_A_TIME, RESTYLE_BENCH_FILE], restylePlatforms: ['darwin', 'win32'] },
  last: { args: [...CONFIG, ...ONE_FILE_AT_A_TIME, ...SERIAL_BENCH_FILES], restylePlatforms: ['web'] },
}

/**
 * Run one phase of the suite.
 * @param root - Repository root containing the Vitest configuration.
 * @param phase - `first` runs the CPU cases two at a time; `desktop` and `last`
 *   run the browser cases one at a time.
 * @param reportPhase - report ownership: by default `first` clears the report and
 *   `last` renders it; `all` lets a phase that runs alone on its runner do both.
 * @throws If the phase fails on both attempts.
 */
export function runBenchPhase(root: string, phase: BenchPhase, reportPhase: BenchReportPhase = phase): void {
  const { args, restylePlatforms } = BENCH_PHASE_SELECTIONS[phase]
  const env = { ...process.env, DSH_BENCH_REPORT_PHASE: reportPhase, [PLATFORM_SELECTION]: restylePlatforms.join(',') }
  runPhaseWithRetries(phase, () => { runPnpmCommand(root, ['exec', 'vitest', 'run', ...args], env) })
}

/**
 * Repeat one phase while it fails, giving a budget measured on a slow shared
 * runner a second full measurement.
 * @param phase - the phase being run, named in the retry notice.
 * @param runOnce - one full invocation of the phase.
 * @throws The last attempt's error.
 */
export function runPhaseWithRetries(phase: BenchPhase, runOnce: () => void): void {
  for (let attempt = 1; ; attempt++) {
    try {
      runOnce()
      return
    } catch (error: unknown) {
      if (attempt >= PHASE_ATTEMPTS) throw error
      console.warn(`run-bench-suite: ${phase} phase failed; re-running the whole phase (attempt 2 of ${PHASE_ATTEMPTS})`)
    }
  }
}

/**
 * Run every phase, so a failed one still reports every later case.
 * @param root - Repository root containing the Vitest configuration.
 * @returns the process exit code: 1 when any phase failed.
 */
export function runBenchSuite(root: string): number {
  let failed = false
  for (const phase of BENCH_PHASES) {
    try {
      runBenchPhase(root, phase)
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      failed = true
    }
  }
  return failed ? 1 : 0
}

if (import.meta.main) process.exitCode = runBenchSuite(resolve(import.meta.dirname, '..'))
