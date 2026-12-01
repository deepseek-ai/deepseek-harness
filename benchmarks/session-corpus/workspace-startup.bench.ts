/** Workspace registry startup over a 5,300-Session corpus: filesystem work-count gates and reported timings. */

import { mkdtemp, rm } from 'node:fs/promises'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { runBuiltBenchmarkWorker } from '../support/built-worker.ts'
import { recordPeakMemory, recordTimings } from '../support/scaling-report.ts'
import { PROJECTS, SESSIONS } from './workspace-corpus.ts'
import type { BootReport, ListReport, SeedReport, WorkspaceStartupReport } from './workspace-startup.worker.ts'

const WORKER = join(import.meta.dirname, '..', '.dsh-build', 'session-corpus', 'workspace-startup.worker.js')
const WORKER_TIMEOUT_MS = 120_000
/** Fresh processes per endpoint; medians are reported. */
const ATTEMPTS = 3
/**
 * Directory reads of one cold listing: the persistence root, each project directory, and each Session directory once.
 * Every Session has its own directory, and every project directory holds at least one Session.
 */
const LIST_READDIR_LIMIT = 1 + PROJECTS + SESSIONS
/** One `realpath` per distinct Session cwd; every project directory is a distinct cwd. */
const BOOT_REALPATH_LIMIT = PROJECTS
const CASE = {
  id: `session-corpus/workspace-startup-${String(SESSIONS)}`,
  measures: `Cold sessionPersistence.list() and Workspace registry startup over ${SESSIONS.toLocaleString('en-US')} header-only Sessions in ${PROJECTS} project directories.`,
  affects: 'Starting DSH Web: the Session and Workspace controllers wait for the Workspace registry.',
} as const

let root: string

function median(values: readonly number[]): number {
  return [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] as number
}

async function run<Report extends WorkspaceStartupReport>(mode: Report['mode']): Promise<Report> {
  const outcome = await runBuiltBenchmarkWorker<Report>({ worker: WORKER, args: [root, mode], timeoutMs: WORKER_TIMEOUT_MS })
  if (outcome.timedOut || outcome.signal !== null || outcome.exitCode !== 0 || outcome.report === undefined) {
    throw new Error(`workspace-startup ${mode} failed: exit=${String(outcome.exitCode)}, signal=${String(outcome.signal)}, `
      + `timedOut=${String(outcome.timedOut)}\n${outcome.stderr.trim().split('\n').slice(-20).join('\n')}`)
  }
  return outcome.report
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-workspace-startup-bench-'))
  const seeded = await run<SeedReport>('seed')
  expect(seeded).toMatchObject({ sessions: SESSIONS, projects: PROJECTS, workspaces: PROJECTS })
}, WORKER_TIMEOUT_MS + 30_000)

afterAll(async () => {
  // The shared launcher resolves only after child close, including timeout kills.
  if (root !== undefined) await rm(root, { recursive: true, force: true })
})

it('lists and indexes the corpus with one directory read per directory and one realpath per cwd', async () => {
  const lists: ListReport[] = []
  const boots: BootReport[] = []
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    lists.push(await run<ListReport>('list'))
    boots.push(await run<BootReport>('boot'))
  }
  const medians = {
    listMs: median(lists.map(report => report.listMs)),
    listCpuMs: median(lists.map(report => report.listCpuMs)),
    bootMs: median(boots.map(report => report.bootMs)),
    bootCpuMs: median(boots.map(report => report.bootCpuMs)),
    peakRssMb: median(boots.map(report => report.peakRssMb)),
  }
  console.log(JSON.stringify({ benchmark: CASE.id, lists, boots, medians, limits: { LIST_READDIR_LIMIT, BOOT_REALPATH_LIMIT },
    environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, parallelism: availableParallelism() } }))
  recordTimings(CASE, {
    coldListMs: { ms: medians.listMs, cpuMs: medians.listCpuMs },
    registryStartupMs: { ms: medians.bootMs, cpuMs: medians.bootCpuMs },
  })
  recordPeakMemory(CASE, { registryStartupPeakRssMb: medians.peakRssMb })

  for (const report of lists) {
    expect(report.sessions).toBe(SESSIONS)
    expect(report.calls.readdir).toBeLessThanOrEqual(LIST_READDIR_LIMIT)
  }
  for (const report of boots) {
    // Missing project directories keep their accounted Sessions.
    expect(report).toMatchObject({ workspaces: PROJECTS, members: SESSIONS })
    expect(report.calls.readdir).toBeLessThanOrEqual(LIST_READDIR_LIMIT)
    expect(report.calls.realpath).toBeLessThanOrEqual(BOOT_REALPATH_LIMIT)
    // Sequential resolution leaves startup waiting on one filesystem round trip per cwd.
    expect(report.calls.maxRealpathInFlight).toBeGreaterThan(1)
  }
}, 2 * ATTEMPTS * WORKER_TIMEOUT_MS)
