/** Required budget for the time a large projection cache adds to `dsh --profile web` startup. */

import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { runBuiltBenchmarkWorker } from '../support/built-worker.ts'
import { PERFORMANCE_BUDGET_HEADROOM } from '../support/calibration.ts'
import { recordPeakMemory, recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import { MEASURED_RECORDS } from './projection-cache-shape.ts'
import type { LaunchReport, SeedReport, WebStartupReport } from './web-startup.worker.ts'

const WORKER = join(import.meta.dirname, '..', '.dsh-build', 'web-startup', 'web-startup.worker.js')
/** Launches per home; the budget applies to the difference of the two medians. */
const SAMPLES = 5
const WORKER_TIMEOUT_MS = 180_000
/**
 * Startup time the records add on the Blacksmith 4-vCPU CI runner, each a difference of medians: the lowest of three
 * runs with deep checkpoint validation and indented documents (`before`), and the highest of two runs with the
 * row-only validation and compact documents that replaced them (`after`).
 */
const RECORDED_CI_MS = { before: 2_255, after: 1_181 } as const
/** CI expectation, rounded above the recorded value after the fix, before variance headroom. */
const EXPECTED_CI_MS = 1_300
const BUDGET_MS = Math.ceil(EXPECTED_CI_MS * PERFORMANCE_BUDGET_HEADROOM)
/**
 * The launched process reads documents that seeding has just written, so they come from the page cache; reading and
 * parsing them is CPU work.
 */
const IO_SHARE = 0.05

const CASE: BenchmarkCase = {
  id: 'web-startup/projection-cache',
  measures: `Built dsh --profile web launch until it prints its URL, with an empty home and with ${MEASURED_RECORDS.toLocaleString('en-US')} `
    + 'projection-cache records of the measured size distribution.',
  affects: 'Starting the Web GUI, desktop app, or headless run for a user with thousands of Sessions.',
}

function median(values: readonly number[]): number {
  return [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] as number
}

async function run<Report extends WebStartupReport>(args: readonly string[]): Promise<Report> {
  const outcome = await runBuiltBenchmarkWorker<Report>({ worker: WORKER, args, timeoutMs: WORKER_TIMEOUT_MS })
  if (outcome.report === undefined) {
    throw new Error(`web-startup worker ${args[1] ?? ''} failed: exit=${String(outcome.exitCode)}, signal=${String(outcome.signal)}, `
      + `timedOut=${String(outcome.timedOut)}\n${outcome.stderr.trim().split('\n').slice(-20).join('\n')}`)
  }
  return outcome.report
}

it('accepts the recorded CI value after the fix and rejects the one before it', () => {
  expect(RECORDED_CI_MS.after).toBeLessThanOrEqual(EXPECTED_CI_MS)
  expect(RECORDED_CI_MS.after).toBeLessThanOrEqual(BUDGET_MS)
  expect(RECORDED_CI_MS.before).toBeGreaterThan(BUDGET_MS)
})

let scratch = ''
let seeded: SeedReport | undefined
const homes = { empty: '', cache: '' }

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'dsh-web-startup-bench-'))
  homes.empty = join(scratch, 'empty')
  homes.cache = join(scratch, 'cache')
  await Promise.all([mkdir(homes.empty), mkdir(homes.cache)])
  seeded = await run<SeedReport>([homes.cache, 'seed', String(MEASURED_RECORDS)])
  // The first launch of a fresh home writes its initial settings; neither home measures that.
  for (const home of [homes.empty, homes.cache]) await run<LaunchReport>([home, 'launch'])
}, 3 * WORKER_TIMEOUT_MS)

afterAll(async () => {
  // Every worker has exited: the launcher resolves only after child close, including timeout kills.
  if (scratch !== '') await rm(scratch, { recursive: true, force: true })
})

it(`limits the startup time ${MEASURED_RECORDS.toLocaleString('en-US')} projection-cache records add`, async () => {
  if (seeded === undefined) throw new Error('the projection cache was not seeded')
  const samples: Record<keyof typeof homes, number[]> = { empty: [], cache: [] }
  const peakRssMb: Record<keyof typeof homes, (number | null)[]> = { empty: [], cache: [] }
  const modelRequests: number[] = []
  // Alternate the homes so load drift on the runner affects both medians alike.
  for (let sample = 0; sample < SAMPLES; sample++) {
    for (const home of ['empty', 'cache'] as const) {
      const report = await run<LaunchReport>([homes[home], 'launch'])
      samples[home].push(Math.round(report.readyMs))
      peakRssMb[home].push(report.peakRssMb)
      modelRequests.push(report.modelRequests)
    }
  }
  const medians = { emptyReadyMs: median(samples.empty), cacheReadyMs: median(samples.cache) }
  const projectionCacheMs = medians.cacheReadyMs - medians.emptyReadyMs
  console.log(JSON.stringify({
    benchmark: CASE.id, seeded, samples, peakRssMb, medians, projectionCacheMs, budgetMs: BUDGET_MS,
    environment: { cpu: cpus()[0]?.model, availableParallelism: availableParallelism(), platform: `${process.platform}-${process.arch}`, node: process.version },
  }))
  recordTimings(CASE, {
    emptyReadyMs: { ms: medians.emptyReadyMs, ioShare: IO_SHARE },
    cacheReadyMs: { ms: medians.cacheReadyMs, ioShare: IO_SHARE },
    projectionCacheMs: { ms: projectionCacheMs, ioShare: IO_SHARE },
  }, { projectionCacheMs: BUDGET_MS })
  const peaks = { empty: peakRssMb.empty.filter(peak => peak !== null), cache: peakRssMb.cache.filter(peak => peak !== null) }
  if (peaks.empty.length > 0 && peaks.cache.length > 0) {
    recordPeakMemory(CASE, { emptyPeakRssMb: Math.max(...peaks.empty), cachePeakRssMb: Math.max(...peaks.cache) })
  }
  // A record that fails validation is moved aside at open; the launches would then time an emptier cache.
  const documents = await readdir(seeded.directory)
  expect(documents.filter(name => name.endsWith('.json'))).toHaveLength(MEASURED_RECORDS)
  expect(documents.filter(name => !name.endsWith('.json'))).toEqual([])
  expect(seeded.records).toBe(MEASURED_RECORDS)
  expect(modelRequests.every(count => count === 0)).toBe(true)
  expect(projectionCacheMs).toBeLessThanOrEqual(BUDGET_MS)
}, 2 * SAMPLES * WORKER_TIMEOUT_MS)
