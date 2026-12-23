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
/**
 * Directory reads of one cold listing: the persistence root, each project directory, and each Session directory once.
 * Every Session has its own directory, and every project directory holds at least one Session.
 */
const LIST_READDIR_LIMIT = 1 + PROJECTS + SESSIONS
/** One `realpath` per distinct Session cwd while the first startup groups history; every project directory is a distinct cwd. */
const BOOTSTRAP_REALPATH_LIMIT = PROJECTS
const CASE = {
  id: `session-corpus/workspace-startup-${String(SESSIONS)}`,
  measures: `Cold sessionPersistence.list() and Workspace registry startup over ${SESSIONS.toLocaleString('en-US')} header-only Sessions in ${PROJECTS} project directories.`,
  affects: 'Starting DSH Web: the Session and Workspace controllers wait for the Workspace registry.',
} as const

let root: string
let seeded: SeedReport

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
  seeded = await run<SeedReport>('seed')
  expect(seeded).toMatchObject({ sessions: SESSIONS, projects: PROJECTS, workspaces: PROJECTS })
}, WORKER_TIMEOUT_MS + 30_000)

afterAll(async () => {
  // The shared launcher resolves only after child close, including timeout kills.
  if (root !== undefined) await rm(root, { recursive: true, force: true })
})

// One fresh process per endpoint: the gate asserts deterministic call counts, and the timings carry no budget.
it('lists the corpus with one directory read per directory, groups it with one realpath per cwd, and restarts without resolving a cwd', async () => {
  const list = await run<ListReport>('list')
  const boot = await run<BootReport>('boot')
  console.log(JSON.stringify({ benchmark: CASE.id, bootstrap: seeded.calls, list, boot, limits: { LIST_READDIR_LIMIT, BOOTSTRAP_REALPATH_LIMIT },
    environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, parallelism: availableParallelism() } }))
  recordTimings(CASE, {
    coldListMs: { ms: list.listMs, cpuMs: list.listCpuMs },
    registryStartupMs: { ms: boot.bootMs, cpuMs: boot.bootCpuMs },
  })
  recordPeakMemory(CASE, { registryStartupPeakRssMb: boot.peakRssMb })

  // Workload sanity: every Session is listed, and missing project directories keep their accounted Sessions.
  expect(list.sessions).toBe(SESSIONS)
  expect(boot).toMatchObject({ workspaces: PROJECTS, members: SESSIONS })
  expect(list.calls.readdir).toBeLessThanOrEqual(LIST_READDIR_LIMIT)
  expect(boot.calls.readdir).toBeLessThanOrEqual(LIST_READDIR_LIMIT)
  expect(seeded.calls.realpath).toBeLessThanOrEqual(BOOTSTRAP_REALPATH_LIMIT)
  // Sequential resolution leaves the first startup waiting on one filesystem round trip per cwd.
  expect(seeded.calls.maxRealpathInFlight).toBeGreaterThan(1)
  // Membership is by Session id, so an initialized registry reads no Session directory.
  expect(boot.calls.realpath).toBe(0)
}, 2 * WORKER_TIMEOUT_MS)
