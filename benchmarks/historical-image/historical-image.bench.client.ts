/** Required time budget for decoding a stored Conversation image in the Client Session. */

import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runBuiltBenchmarkWorker } from '../support/built-worker.ts'
import { ciTimeBudget } from '../support/calibration.ts'
import { recordPeakMemory, recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import type { HistoricalImageReport } from './historical-image.worker.client.ts'

const MIB = 1024 * 1024
/**
 * Fresh Sessions and payload strings after warm-up. The budget uses their minimum: a slower decoder
 * slows every sample, while scheduler delay on a shared runner slows only some.
 */
const SAMPLES = 9
const WORKER_TIMEOUT_MS = 120_000
const WORKER = join(import.meta.dirname, '..', '.dsh-build', 'historical-image', 'historical-image.worker.js')

/**
 * Reference-machine minimum milliseconds of the `atob` decoder, which runtimes without
 * `Uint8Array.fromBase64` use (Node 24 in CI); `fromBase64` is faster. Mapping every `atob`
 * character through `Uint8Array.from` measured minima of 44–178 ms for 1 MiB and 347–683 ms for 4 MiB.
 */
const WORKLOADS = [
  { mib: 1, expectedMs: 4 },
  { mib: 4, expectedMs: 12 },
] as const

function benchmarkCase(mib: number): BenchmarkCase {
  return {
    id: `historical-image/${String(mib)}mib`,
    measures: `Client Session readAttachment of one ${String(mib)} MiB image from base64 text to bytes; minimum of ${String(SAMPLES)} fresh Sessions after warm-up.`,
    affects: 'Opening a Session whose history holds a large image in the Web GUI.',
  }
}

it.each(WORKLOADS)('decodes a $mib MiB historical image within its budget', async ({ mib, expectedMs }) => {
  const bytes = mib * MIB
  const run = await runBuiltBenchmarkWorker<HistoricalImageReport>({
    worker: WORKER, args: [String(bytes), String(SAMPLES)], timeoutMs: WORKER_TIMEOUT_MS,
  })
  expect(run.timedOut, run.stderr).toBe(false)
  expect(run.signal, run.stderr).toBeNull()
  expect(run.exitCode, run.stderr).toBe(0)
  const report = run.report
  if (report === undefined) throw new Error('historical-image worker omitted its report')
  expect(report.decodedBytes).toBe(bytes)
  expect(report.samples).toHaveLength(SAMPLES)
  const sorted = report.samples.toSorted((a, b) => a.ms - b.ms)
  const min = sorted[0]!
  const budgetMs = ciTimeBudget(expectedMs)
  const benchmark = benchmarkCase(mib)
  console.log(JSON.stringify({
    benchmark: benchmark.id, decoder: report.decoder, samples: report.samples,
    minMs: min.ms, medianMs: sorted[Math.floor(SAMPLES / 2)]!.ms, budgetMs, maxRssMb: report.maxRssMb,
  }))
  recordTimings(benchmark, { minMs: { ms: min.ms, cpuMs: min.cpuMs } }, { minMs: budgetMs })
  recordPeakMemory(benchmark, { peakRssMb: report.maxRssMb })
  expect(min.ms).toBeLessThanOrEqual(budgetMs)
})
