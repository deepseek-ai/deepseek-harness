/**
 * Benchmark suite phases, kept free of build-tool imports so gate selection can
 * validate a phase without loading the TypeScript compiler.
 */

/** The phases in the order one machine runs them: `first` clears the report and `last` renders it. */
export const BENCH_PHASES = ['first', 'desktop', 'last'] as const

/**
 * One phase of the suite: `first` runs the corpus cases, `last` the serial files of `run-bench-suite.ts` with the Web
 * layout of the transcript restyle check, and `desktop` that check in the macOS and Windows layouts.
 */
export type BenchPhase = typeof BENCH_PHASES[number]

/** Which part of the report a phase invocation owns; `all` clears and renders on its own. */
export type BenchReportPhase = BenchPhase | 'all'

/**
 * Parse a benchmark phase name.
 * @param raw - the requested phase.
 * @returns the phase.
 * @throws If the value is not one of {@link BENCH_PHASES}.
 */
export function parseBenchPhase(raw: string | undefined): BenchPhase {
  const phase = BENCH_PHASES.find(known => known === raw)
  if (phase === undefined) throw new Error(`benchmark phase must be "first", "desktop", or "last", got ${JSON.stringify(raw)}.`)
  return phase
}
