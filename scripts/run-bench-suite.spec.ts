import { describe, expect, it } from 'vitest'
import { PLATFORMS } from '../benchmarks/transcript-restyle-browser/baseline.ts'
import { BENCH_PHASES } from './bench-phase.ts'
import { BENCH_PHASE_SELECTIONS, RESTYLE_BENCH_FILE, SERIAL_BENCH_FILES } from './run-bench-suite.ts'

describe('benchmark phases', () => {
  it('check every transcript restyle layout exactly once, in phases that run its file', () => {
    const checked = BENCH_PHASES.flatMap(phase => BENCH_PHASE_SELECTIONS[phase].restylePlatforms)
    expect([...checked].sort()).toEqual([...PLATFORMS].sort())
    for (const phase of BENCH_PHASES) {
      const { args, restylePlatforms } = BENCH_PHASE_SELECTIONS[phase]
      // Without a layout, the file would read an empty selection as all of them.
      expect(args.includes(RESTYLE_BENCH_FILE), phase).toBe(restylePlatforms.length > 0)
    }
  })

  it('keep the serial files out of the parallel phase and run them one at a time', () => {
    const { first, desktop, last } = BENCH_PHASE_SELECTIONS
    for (const file of SERIAL_BENCH_FILES) {
      expect(first.args).toContain(`--exclude=${file}`)
      expect(last.args).toContain(file)
    }
    for (const { args } of [desktop, last]) expect(args).toEqual(expect.arrayContaining(['--no-file-parallelism', '--maxWorkers=1']))
  })
})
