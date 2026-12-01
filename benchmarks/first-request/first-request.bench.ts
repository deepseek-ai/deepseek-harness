/** Budget for the extra latency of the first new conversation after DSH starts, through the shipped sdk profile. */

import { mkdtemp, rm } from 'node:fs/promises'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runBuiltBenchmarkWorker } from '../support/built-worker.ts'
import { ciTimeBudget } from '../support/calibration.ts'
import { recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import { CONVERSATIONS, WORKER_DEADLINE_MS } from './first-request.constants.ts'
import type { FirstRequestReport } from './first-request.worker.ts'

/** Fresh DSH processes; the median of their samples decides the verdict. */
const ATTEMPTS = 5
/** The worker closes DSH at its own deadline; this later limit kills a worker whose close does not finish. */
const WORKER_TIMEOUT_MS = WORKER_DEADLINE_MS + 30_000
/**
 * Chosen first-conversation excess threshold on the arm64 reference machine, not a measured expectation: about three
 * times the medians measured with the skill catalog entry composed from the connectors' records, and under half the
 * lower median measured with it composed from the full plugin listing ({@link REFERENCE_MEDIANS_MS}).
 */
const EXPECTED_FIRST_EXCESS_MS = 100
const FIRST_EXCESS_BUDGET_MS = ciTimeBudget(EXPECTED_FIRST_EXCESS_MS)
/** Estimated storage wait: the DSH child appends Session records and reads profile files; its CPU time is not measured. */
const IO_SHARE = 0.15
const WORKERS = join(import.meta.dirname, '..', '.dsh-build', 'first-request')
const CASE: BenchmarkCase = {
  id: 'first-request/first-conversation',
  measures: `Prompt to first model request of the first new conversation after start, minus the median of the next ${String(CONVERSATIONS - 1)}, through the shipped sdk profile with an empty home.`,
  affects: 'The first new conversation after starting DSH, which also composes the skill catalog for the first time.',
}

/** One process sample: the first conversation's latency, the later ones' median, and the first one's excess over it. */
interface Sample {
  readonly firstMs: number
  readonly laterMs: number
  readonly excessMs: number
}

function median(values: readonly number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number
}

function sampleOf(report: FirstRequestReport): Sample {
  const [firstMs, ...later] = report.promptToRequestMs
  if (firstMs === undefined || later.length !== CONVERSATIONS - 1) throw new Error('first-request worker reported ' + JSON.stringify(report))
  const laterMs = median(later)
  return { firstMs, laterMs, excessMs: firstMs - laterMs }
}

/**
 * Excess medians of two five-process runs on the reference machine, an Apple M5 Pro with 15 cores under a load average
 * of 22–25: with the entry composed from the connectors' records, and with the full listing reintroduced in built plugin
 * recommendations.
 */
const REFERENCE_MEDIANS_MS = {
  connectors: [
    [42.893310546875, 32.825927734375, 29.8701171875, 65.94970703125, -49.7275390625],
    [51.04296875, -4.6796875, 44.610595703125, 28.5078125, 12.6025390625],
  ].map(median),
  fullListing: [
    [2_002.413330078125, 3_884.23486328125, 2_377.474853515625, 2_388.134033203125, 4_114.653076171875],
    [773.936767578125, 505.40771484375, 608.712158203125, 351.908447265625, 442.142822265625],
  ].map(median),
}

describe('first-conversation threshold on the reference machine', () => {
  it('lies above the medians with the fix and under half the lower median with the full listing', () => {
    expect(REFERENCE_MEDIANS_MS).toEqual({ connectors: [32.825927734375, 28.5078125], fullListing: [2_388.134033203125, 505.40771484375] })
    expect(Math.max(...REFERENCE_MEDIANS_MS.connectors) * 3).toBeLessThanOrEqual(EXPECTED_FIRST_EXCESS_MS)
    expect(EXPECTED_FIRST_EXCESS_MS * 2).toBeLessThan(Math.min(...REFERENCE_MEDIANS_MS.fullListing))
    expect(FIRST_EXCESS_BUDGET_MS).toBe(250)
  })
})

describe('first new conversation after start', () => {
  let scratch: string | undefined

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'dsh-first-request-bench-'))
  })
  afterAll(async () => {
    if (scratch !== undefined) await rm(scratch, { recursive: true, force: true })
  })

  it('reaches the model about as soon as a later new conversation', async () => {
    const samples: Sample[] = []
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      // Each attempt's root stays inside the scratch directory, which afterAll removes, so a removal failure is
      // reported apart from a worker failure instead of replacing it.
      const outcome = await runBuiltBenchmarkWorker<FirstRequestReport>({
        worker: join(WORKERS, 'first-request.worker.js'), args: [join(scratch as string, 'attempt-' + String(attempt))],
        timeoutMs: WORKER_TIMEOUT_MS,
      })
      if (outcome.timedOut || outcome.signal !== null || outcome.exitCode !== 0 || outcome.report === undefined) {
        throw new Error('first-request worker failed: ' + JSON.stringify(outcome))
      }
      samples.push(sampleOf(outcome.report))
    }
    const excessMs = median(samples.map(sample => sample.excessMs))
    console.log(JSON.stringify({
      benchmark: CASE.id, conversations: CONVERSATIONS,
      runtime: {
        cpuModels: [...new Set(cpus().map(cpu => cpu.model))], availableParallelism: availableParallelism(),
        platform: process.platform, arch: process.arch, node: process.version, v8: process.versions.v8,
      },
      samples, medianMs: { first: median(samples.map(sample => sample.firstMs)), later: median(samples.map(sample => sample.laterMs)), excess: excessMs },
      budgetMs: FIRST_EXCESS_BUDGET_MS,
    }))
    recordTimings(CASE, { excessMs: { ms: excessMs, ioShare: IO_SHARE } }, { excessMs: FIRST_EXCESS_BUDGET_MS })
    expect(excessMs).toBeLessThanOrEqual(FIRST_EXCESS_BUDGET_MS)
  })
})
